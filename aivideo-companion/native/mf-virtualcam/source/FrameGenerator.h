#pragma once
#include "FrameMailbox.h"
#include <vector>

class FrameGenerator {
    UINT _width = 0;
    UINT _height = 0;
    ULONGLONG _frame = 0;
    MFTIME _prevTime = 0;
    UINT _fps = 0;
    wil::com_ptr_nothrow<IWICBitmap> _bitmap;
    wil::com_ptr_nothrow<ID2D1RenderTarget> _renderTarget;
    wil::com_ptr_nothrow<IMFDXGIDeviceManager> _dxgiManager;
    wil::com_ptr_nothrow<ID3D11Texture2D> _texture;
    HANDLE _deviceHandle = nullptr;
    wil::com_ptr_nothrow<IMFTransform> _converter;
    FrameMailbox _mailbox;
    std::vector<uint8_t> _rgba;
    uint32_t _srcW = 0;
    uint32_t _srcH = 0;
    uint64_t _seq = 0;

    HRESULT CreateRenderTargetResources(UINT width, UINT height);
    void EnsureFallback(UINT width, UINT height);

public:
    FrameGenerator() { _prevTime = MFGetSystemTime(); _rgba.resize(ITVCAM_MAX_FRAME_BYTES); }
    ~FrameGenerator() {
        if (_dxgiManager && _deviceHandle) { _dxgiManager->CloseDeviceHandle(_deviceHandle); }
    }
    HRESULT SetD3DManager(IUnknown* manager, UINT width, UINT height);
    const bool HasD3DManager() const { return _texture != nullptr; }
    HRESULT EnsureRenderTarget(UINT width, UINT height);
    HRESULT Generate(IMFSample* sample, REFGUID format, IMFSample** outSample);
};
