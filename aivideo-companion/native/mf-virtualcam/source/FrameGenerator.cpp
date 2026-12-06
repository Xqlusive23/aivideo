#include "pch.h"
#include "Tools.h"
#include "MFTools.h"
#include "FrameGenerator.h"
#include <algorithm>

static inline uint8_t clamp8(int v){ return (uint8_t)(v < 0 ? 0 : (v > 255 ? 255 : v)); }

void FrameGenerator::EnsureFallback(UINT width, UINT height) {
    // black
    std::fill(_rgba.begin(), _rgba.begin() + (size_t)width * height * 4, 0);
    // set alpha to 255
    for (UINT i = 3; i < width * height * 4; i += 4) _rgba[i] = 255;
    _srcW = width; _srcH = height;
}

HRESULT FrameGenerator::EnsureRenderTarget(UINT width, UINT height) {
    if (!HasD3DManager()) {
        wil::com_ptr_nothrow<ID2D1Factory> d2d1Factory;
        RETURN_IF_FAILED(D2D1CreateFactory(D2D1_FACTORY_TYPE_MULTI_THREADED, IID_PPV_ARGS(&d2d1Factory)));
        wil::com_ptr_nothrow<IWICImagingFactory> wicFactory;
        RETURN_IF_FAILED(CoCreateInstance(CLSID_WICImagingFactory, nullptr, CLSCTX_ALL, IID_PPV_ARGS(&wicFactory)));
        RETURN_IF_FAILED(wicFactory->CreateBitmap(width, height, GUID_WICPixelFormat32bppPBGRA, WICBitmapCacheOnDemand, &_bitmap));
        D2D1_RENDER_TARGET_PROPERTIES props{};
        props.pixelFormat.format = DXGI_FORMAT_B8G8R8A8_UNORM;
        props.pixelFormat.alphaMode = D2D1_ALPHA_MODE_PREMULTIPLIED;
        RETURN_IF_FAILED(d2d1Factory->CreateWicBitmapRenderTarget(_bitmap.get(), props, &_renderTarget));
        RETURN_IF_FAILED(CreateRenderTargetResources(width, height));
    }
    EnsureFallback(width, height);
    _prevTime = MFGetSystemTime();
    _frame = 0;
    return S_OK;
}

HRESULT FrameGenerator::SetD3DManager(IUnknown* manager, UINT width, UINT height) {
    RETURN_HR_IF_NULL(E_POINTER, manager);
    RETURN_HR_IF(E_INVALIDARG, !width || !height);
    RETURN_IF_FAILED(manager->QueryInterface(&_dxgiManager));
    RETURN_IF_FAILED(_dxgiManager->OpenDeviceHandle(&_deviceHandle));
    wil::com_ptr_nothrow<ID3D11Device> device;
    RETURN_IF_FAILED(_dxgiManager->GetVideoService(_deviceHandle, IID_PPV_ARGS(&device)));
    CD3D11_TEXTURE2D_DESC desc(DXGI_FORMAT_B8G8R8A8_UNORM, width, height, 1, 1, D3D11_BIND_SHADER_RESOURCE | D3D11_BIND_RENDER_TARGET);
    RETURN_IF_FAILED(device->CreateTexture2D(&desc, nullptr, &_texture));
    wil::com_ptr_nothrow<IDXGISurface> surface;
    RETURN_IF_FAILED(_texture.copy_to(&surface));
    wil::com_ptr_nothrow<ID2D1Factory> d2d1Factory;
    RETURN_IF_FAILED(D2D1CreateFactory(D2D1_FACTORY_TYPE_MULTI_THREADED, IID_PPV_ARGS(&d2d1Factory)));
    auto props = D2D1::RenderTargetProperties(D2D1_RENDER_TARGET_TYPE_DEFAULT, D2D1::PixelFormat(DXGI_FORMAT_UNKNOWN, D2D1_ALPHA_MODE_PREMULTIPLIED));
    RETURN_IF_FAILED(d2d1Factory->CreateDxgiSurfaceRenderTarget(surface.get(), props, &_renderTarget));
    RETURN_IF_FAILED(CreateRenderTargetResources(width, height));
    RETURN_IF_FAILED(CoCreateInstance(CLSID_VideoProcessorMFT, nullptr, CLSCTX_ALL, IID_PPV_ARGS(&_converter)));
    wil::com_ptr_nothrow<IMFAttributes> atts;
    RETURN_IF_FAILED(_converter->GetAttributes(&atts));
    wil::com_ptr_nothrow<IMFMediaType> inputType;
    RETURN_IF_FAILED(MFCreateMediaType(&inputType));
    inputType->SetGUID(MF_MT_MAJOR_TYPE, MFMediaType_Video);
    inputType->SetGUID(MF_MT_SUBTYPE, MFVideoFormat_RGB32);
    MFSetAttributeSize(inputType.get(), MF_MT_FRAME_SIZE, width, height);
    RETURN_IF_FAILED(_converter->SetInputType(0, inputType.get(), 0));
    wil::com_ptr_nothrow<IMFMediaType> outputType;
    RETURN_IF_FAILED(MFCreateMediaType(&outputType));
    outputType->SetGUID(MF_MT_MAJOR_TYPE, MFMediaType_Video);
    outputType->SetGUID(MF_MT_SUBTYPE, MFVideoFormat_NV12);
    MFSetAttributeSize(outputType.get(), MF_MT_FRAME_SIZE, width, height);
    RETURN_IF_FAILED(_converter->SetOutputType(0, outputType.get(), 0));
    RETURN_IF_FAILED(_converter->ProcessMessage(MFT_MESSAGE_SET_D3D_MANAGER, (ULONG_PTR)manager));
    return S_OK;
}

HRESULT FrameGenerator::CreateRenderTargetResources(UINT width, UINT height) {
    _width = width; _height = height;
    EnsureFallback(width, height);
    return S_OK;
}

HRESULT FrameGenerator::Generate(IMFSample* sample, REFGUID format, IMFSample** outSample) {
    RETURN_HR_IF_NULL(E_POINTER, sample);
    RETURN_HR_IF_NULL(E_POINTER, outSample);
    *outSample = nullptr;

    // pull latest frame (RGBA, top-down) from feeder
    uint32_t nw = _srcW, nh = _srcH; uint64_t nseq = _seq;
    _mailbox.CopyLatest(nw, nh, nseq, _rgba.data(), (uint32_t)_rgba.size());
    _srcW = nw; _srcH = nh; _seq = nseq;

    // write into sample buffer as RGB32 (BGRA bottom-up as MF expects for RGB32)
    wil::com_ptr_nothrow<IMFMediaBuffer> mediaBuffer;
    if (HasD3DManager()) {
        RETURN_IF_FAILED(sample->RemoveAllBuffers());
        RETURN_IF_FAILED(MFCreateDXGISurfaceBuffer(__uuidof(ID3D11Texture2D), _texture.get(), 0, 0, &mediaBuffer));
        RETURN_IF_FAILED(sample->AddBuffer(mediaBuffer.get()));
        // upload RGBA to texture via staging
        wil::com_ptr_nothrow<ID3D11Device> device;
        RETURN_IF_FAILED(_dxgiManager->GetVideoService(_deviceHandle, IID_PPV_ARGS(&device)));
        wil::com_ptr_nothrow<ID3D11DeviceContext> ctx;
        device->GetImmediateContext(&ctx);
        D3D11_TEXTURE2D_DESC desc{};
        _texture->GetDesc(&desc);
        D3D11_TEXTURE2D_DESC stagingDesc = desc;
        stagingDesc.Usage = D3D11_USAGE_STAGING;
        stagingDesc.BindFlags = 0;
        stagingDesc.CPUAccessFlags = D3D11_CPU_ACCESS_WRITE;
        stagingDesc.MiscFlags = 0;
        wil::com_ptr_nothrow<ID3D11Texture2D> staging;
        RETURN_IF_FAILED(device->CreateTexture2D(&stagingDesc, nullptr, &staging));
        D3D11_MAPPED_SUBRESOURCE map{};
        RETURN_IF_FAILED(ctx->Map(staging.get(), 0, D3D11_MAP_WRITE, 0, &map));
        // convert RGBA top-down to BGRA and scale/letterbox into dest
        for (UINT y = 0; y < _height; y++) {
            uint8_t* dstRow = ((uint8_t*)map.pData) + (size_t)y * map.RowPitch;
            UINT sy = (_srcH > 0) ? (y * _srcH / _height) : 0;
            for (UINT x = 0; x < _width; x++) {
                UINT sx = (_srcW > 0) ? (x * _srcW / _width) : 0;
                size_t si = ((size_t)sy * _srcW + sx) * 4;
                uint8_t r = _rgba[si + 0], g = _rgba[si + 1], b = _rgba[si + 2], a = _rgba[si + 3];
                dstRow[x * 4 + 0] = b; dstRow[x * 4 + 1] = g; dstRow[x * 4 + 2] = r; dstRow[x * 4 + 3] = a;
            }
        }
        ctx->Unmap(staging.get(), 0);
        ctx->CopyResource(_texture.get(), staging.get());

        if (format == MFVideoFormat_NV12) {
            RETURN_IF_FAILED(_converter->ProcessInput(0, sample, 0));
            MFT_OUTPUT_DATA_BUFFER buffer = {};
            DWORD status = 0;
            RETURN_IF_FAILED(_converter->ProcessOutput(0, 1, &buffer, &status));
            *outSample = buffer.pSample;
        } else {
            sample->AddRef();
            *outSample = sample;
        }
        _frame++;
        return S_OK;
    }

    RETURN_IF_FAILED(sample->GetBufferByIndex(0, &mediaBuffer));
    wil::com_ptr_nothrow<IMF2DBuffer2> buffer2D;
    BYTE* scanline = nullptr; LONG pitch = 0; BYTE* start = nullptr; DWORD length = 0;
    RETURN_IF_FAILED(mediaBuffer->QueryInterface(IID_PPV_ARGS(&buffer2D)));
    RETURN_IF_FAILED(buffer2D->Lock2DSize(MF2DBuffer_LockFlags_Write, &scanline, &pitch, &start, &length));

    // write BGRA bottom-up into scanline/pitch. For RGB32 MF expects bottom-up.
    for (UINT row = 0; row < _height; row++) {
        // MF RGB32 is typically bottom-up; write row 0 at bottom
        UINT dstY = (_height - 1 - row);
        uint8_t* dstRow = scanline + (size_t)dstY * pitch;
        UINT sy = (_srcH > 0) ? (row * _srcH / _height) : 0;
        for (UINT x = 0; x < _width; x++) {
            UINT sx = (_srcW > 0) ? (x * _srcW / _width) : 0;
            size_t si = ((size_t)sy * _srcW + sx) * 4;
            uint8_t r = _rgba[si + 0], g = _rgba[si + 1], b = _rgba[si + 2], a = _rgba[si + 3];
            dstRow[x * 4 + 0] = b;
            dstRow[x * 4 + 1] = g;
            dstRow[x * 4 + 2] = r;
            dstRow[x * 4 + 3] = a;
        }
    }
    // if NV12 requested in CPU path, convert (simple)
    if (format == MFVideoFormat_NV12) {
        // allocate temp RGB buffer and convert to NV12 in-place into a new sample? easier: do CPU RGB32ToNV12
        // but our buffer is locked as RGB size; easier to set only RGB32 media type. We handle by leaving RGB32 path.
        // For CPU NV12, do a simple conversion into the same buffer (NV12 is smaller than RGB32).
        // Reinterpret: build NV12 from rgba directly.
        // first build a temp packed BGRA top-down
        std::vector<uint8_t> bgra((size_t)_width * _height * 4);
        for (UINT y = 0; y < _height; y++) {
            for (UINT x = 0; x < _width; x++) {
                UINT sx = (_srcW > 0) ? (x * _srcW / _width) : 0;
                UINT sy = (_srcH > 0) ? (y * _srcH / _height) : 0;
                size_t si = ((size_t)sy * _srcW + sx) * 4;
                size_t di = ((size_t)y * _width + x) * 4;
                bgra[di+0]=_rgba[si+2]; bgra[di+1]=_rgba[si+1]; bgra[di+2]=_rgba[si+0]; bgra[di+3]=255;
            }
        }
        // NV12: Y plane then interleaved UV. pitch may differ.
        uint8_t* yPlane = scanline; // top-down
        // but we wrote bottom-up earlier; overwrite as top-down for NV12
        for (UINT y = 0; y < _height; y++) {
            uint8_t* yRow = scanline + (size_t)y * pitch;
            for (UINT x = 0; x < _width; x++) {
                uint8_t* p = &bgra[((size_t)y * _width + x) * 4];
                int Y = ((66 * p[2] + 129 * p[1] + 25 * p[0] + 128) >> 8) + 16;
                yRow[x] = clamp8(Y);
            }
        }
        uint8_t* uvPlane = scanline + (size_t)pitch * _height;
        for (UINT y = 0; y < _height; y += 2) {
            uint8_t* uvRow = uvPlane + (size_t)(y/2) * pitch;
            for (UINT x = 0; x < _width; x += 2) {
                uint8_t* p = &bgra[((size_t)y * _width + x) * 4];
                int U = ((-38 * p[2] - 74 * p[1] + 112 * p[0] + 128) >> 8) + 128;
                int V = ((112 * p[2] - 94 * p[1] - 18 * p[0] + 128) >> 8) + 128;
                uvRow[x + 0] = clamp8(U);
                uvRow[x + 1] = clamp8(V);
            }
        }
    }

    buffer2D->Unlock2D();
    sample->AddRef();
    *outSample = sample;
    _frame++;
    return S_OK;
}
