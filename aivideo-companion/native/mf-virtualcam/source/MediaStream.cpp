#include "pch.h"
#include "Tools.h"
#include "EnumNames.h"
#include "MFTools.h"
#include "FrameGenerator.h"
#include "MediaStream.h"

HRESULT MediaStream::Initialize(IMFMediaSource* source, int index) {
    RETURN_HR_IF_NULL(E_POINTER, source);
    _source = source; _index = index;
    RETURN_IF_FAILED(SetGUID(MF_DEVICESTREAM_STREAM_CATEGORY, PINNAME_VIDEO_CAPTURE));
    RETURN_IF_FAILED(SetUINT32(MF_DEVICESTREAM_STREAM_ID, index));
    RETURN_IF_FAILED(SetUINT32(MF_DEVICESTREAM_FRAMESERVER_SHARED, 1));
    RETURN_IF_FAILED(SetUINT32(MF_DEVICESTREAM_ATTRIBUTE_FRAMESOURCE_TYPES, MFFrameSourceTypes::MFFrameSourceTypes_Color));
    RETURN_IF_FAILED(MFCreateEventQueue(&_queue));

    auto types = wil::make_unique_cotaskmem_array<wil::com_ptr_nothrow<IMFMediaType>>(2);
    // Advertise common resolutions; FrameGenerator scales/letterboxes from feeder.
    // Keep 1280x720 default first.
    const UINT W = 1280; const UINT H = 720; const UINT FPS = 30;

    wil::com_ptr_nothrow<IMFMediaType> rgbType;
    RETURN_IF_FAILED(MFCreateMediaType(&rgbType));
    rgbType->SetGUID(MF_MT_MAJOR_TYPE, MFMediaType_Video);
    rgbType->SetGUID(MF_MT_SUBTYPE, MFVideoFormat_RGB32);
    MFSetAttributeSize(rgbType.get(), MF_MT_FRAME_SIZE, W, H);
    rgbType->SetUINT32(MF_MT_DEFAULT_STRIDE, W * 4);
    rgbType->SetUINT32(MF_MT_INTERLACE_MODE, MFVideoInterlace_Progressive);
    rgbType->SetUINT32(MF_MT_ALL_SAMPLES_INDEPENDENT, TRUE);
    MFSetAttributeRatio(rgbType.get(), MF_MT_FRAME_RATE, FPS, 1);
    rgbType->SetUINT32(MF_MT_AVG_BITRATE, (uint32_t)(W * H * 4 * 8 * FPS));
    MFSetAttributeRatio(rgbType.get(), MF_MT_PIXEL_ASPECT_RATIO, 1, 1);
    types[0] = rgbType.detach();

    wil::com_ptr_nothrow<IMFMediaType> nv12Type;
    RETURN_IF_FAILED(MFCreateMediaType(&nv12Type));
    nv12Type->SetGUID(MF_MT_MAJOR_TYPE, MFMediaType_Video);
    nv12Type->SetGUID(MF_MT_SUBTYPE, MFVideoFormat_NV12);
    nv12Type->SetUINT32(MF_MT_INTERLACE_MODE, MFVideoInterlace_Progressive);
    nv12Type->SetUINT32(MF_MT_ALL_SAMPLES_INDEPENDENT, TRUE);
    MFSetAttributeSize(nv12Type.get(), MF_MT_FRAME_SIZE, W, H);
    nv12Type->SetUINT32(MF_MT_DEFAULT_STRIDE, W);
    MFSetAttributeRatio(nv12Type.get(), MF_MT_FRAME_RATE, FPS, 1);
    nv12Type->SetUINT32(MF_MT_AVG_BITRATE, (uint32_t)(W * H * 12 / 8 * 8 * FPS));
    MFSetAttributeRatio(nv12Type.get(), MF_MT_PIXEL_ASPECT_RATIO, 1, 1);
    types[1] = nv12Type.detach();

    RETURN_IF_FAILED_MSG(MFCreateStreamDescriptor(_index, (DWORD)types.size(), types.get(), &_descriptor), "MFCreateStreamDescriptor failed");
    wil::com_ptr_nothrow<IMFMediaTypeHandler> handler;
    RETURN_IF_FAILED(_descriptor->GetMediaTypeHandler(&handler));
    RETURN_IF_FAILED(handler->SetCurrentMediaType(types[0]));
    return S_OK;
}

HRESULT MediaStream::Start(IMFMediaType* type) {
    RETURN_HR_IF(MF_E_SHUTDOWN, !_queue || !_allocator);
    if (type) {
        RETURN_IF_FAILED(type->GetGUID(MF_MT_SUBTYPE, &_format));
        UINT32 w=1280,h=720; MFGetAttributeSize(type, MF_MT_FRAME_SIZE, &w, &h);
        WINTRACE(L"InspireTech MediaStream::Start %ux%u fmt:%s", w, h, GUID_ToStringW(_format).c_str());
        RETURN_IF_FAILED(_generator.EnsureRenderTarget(w, h));
    } else {
        RETURN_IF_FAILED(_generator.EnsureRenderTarget(1280, 720));
    }
    RETURN_IF_FAILED(_allocator->InitializeSampleAllocator(10, type));
    RETURN_IF_FAILED(_queue->QueueEventParamVar(MEStreamStarted, GUID_NULL, S_OK, nullptr));
    _state = MF_STREAM_STATE_RUNNING;
    return S_OK;
}

HRESULT MediaStream::Stop() {
    RETURN_HR_IF(MF_E_SHUTDOWN, !_queue || !_allocator);
    RETURN_IF_FAILED(_allocator->UninitializeSampleAllocator());
    RETURN_IF_FAILED(_queue->QueueEventParamVar(MEStreamStopped, GUID_NULL, S_OK, nullptr));
    _state = MF_STREAM_STATE_STOPPED;
    return S_OK;
}

MFSampleAllocatorUsage MediaStream::GetAllocatorUsage() { return MFSampleAllocatorUsage_UsesProvidedAllocator; }
HRESULT MediaStream::SetAllocator(IUnknown* allocator) { RETURN_HR_IF_NULL(E_POINTER, allocator); _allocator.reset(); RETURN_HR(allocator->QueryInterface(&_allocator)); }
HRESULT MediaStream::SetD3DManager(IUnknown* manager) { RETURN_HR_IF_NULL(E_POINTER, manager); RETURN_IF_FAILED(_allocator->SetDirectXManager(manager)); RETURN_IF_FAILED(_generator.SetD3DManager(manager, 1280, 720)); return S_OK; }
void MediaStream::Shutdown() { if (_queue) { LOG_IF_FAILED_MSG(_queue->Shutdown(), "Queue shutdown failed"); _queue.reset(); } _descriptor.reset(); _source.reset(); _attributes.reset(); }

// IMFMediaEventGenerator
STDMETHODIMP MediaStream::BeginGetEvent(IMFAsyncCallback* pCallback, IUnknown* punkState) { winrt::slim_lock_guard lock(_lock); RETURN_HR_IF(MF_E_SHUTDOWN, !_queue); return _queue->BeginGetEvent(pCallback, punkState); }
STDMETHODIMP MediaStream::EndGetEvent(IMFAsyncResult* pResult, IMFMediaEvent** ppEvent) { RETURN_HR_IF_NULL(E_POINTER, ppEvent); *ppEvent = nullptr; winrt::slim_lock_guard lock(_lock); RETURN_HR_IF(MF_E_SHUTDOWN, !_queue); return _queue->EndGetEvent(pResult, ppEvent); }
STDMETHODIMP MediaStream::GetEvent(DWORD dwFlags, IMFMediaEvent** ppEvent) { RETURN_HR_IF_NULL(E_POINTER, ppEvent); *ppEvent = nullptr; winrt::slim_lock_guard lock(_lock); RETURN_HR_IF(MF_E_SHUTDOWN, !_queue); return _queue->GetEvent(dwFlags, ppEvent); }
STDMETHODIMP MediaStream::QueueEvent(MediaEventType met, REFGUID guidExtendedType, HRESULT hrStatus, const PROPVARIANT* pvValue) { winrt::slim_lock_guard lock(_lock); RETURN_HR_IF(MF_E_SHUTDOWN, !_queue); return _queue->QueueEventParamVar(met, guidExtendedType, hrStatus, pvValue); }

// IMFMediaStream
STDMETHODIMP MediaStream::GetMediaSource(IMFMediaSource** ppMediaSource) { RETURN_HR_IF_NULL(E_POINTER, ppMediaSource); *ppMediaSource = nullptr; RETURN_HR_IF(MF_E_SHUTDOWN, !_source); return _source.copy_to(ppMediaSource); }
STDMETHODIMP MediaStream::GetStreamDescriptor(IMFStreamDescriptor** ppStreamDescriptor) { RETURN_HR_IF_NULL(E_POINTER, ppStreamDescriptor); *ppStreamDescriptor = nullptr; winrt::slim_lock_guard lock(_lock); RETURN_HR_IF(MF_E_SHUTDOWN, !_descriptor); return _descriptor.copy_to(ppStreamDescriptor); }
STDMETHODIMP MediaStream::RequestSample(IUnknown* pToken) {
    winrt::slim_lock_guard lock(_lock);
    RETURN_HR_IF(MF_E_SHUTDOWN, !_allocator || !_queue);
    wil::com_ptr_nothrow<IMFSample> sample;
    RETURN_IF_FAILED(_allocator->AllocateSample(&sample));
    RETURN_IF_FAILED(sample->SetSampleTime(MFGetSystemTime()));
    RETURN_IF_FAILED(sample->SetSampleDuration(333333));
    wil::com_ptr_nothrow<IMFSample> outSample;
    RETURN_IF_FAILED(_generator.Generate(sample.get(), _format, &outSample));
    if (pToken) { RETURN_IF_FAILED(outSample->SetUnknown(MFSampleExtension_Token, pToken)); }
    RETURN_IF_FAILED(_queue->QueueEventParamUnk(MEMediaSample, GUID_NULL, S_OK, outSample.get()));
    return S_OK;
}

// IMFMediaStream2
STDMETHODIMP MediaStream::SetStreamState(MF_STREAM_STATE value) { if (_state == value) return S_OK; switch (value) { case MF_STREAM_STATE_PAUSED: if (_state != MF_STREAM_STATE_RUNNING) RETURN_HR(MF_E_INVALID_STATE_TRANSITION); _state = value; break; case MF_STREAM_STATE_RUNNING: RETURN_IF_FAILED(Start(nullptr)); break; case MF_STREAM_STATE_STOPPED: RETURN_IF_FAILED(Stop()); break; default: RETURN_HR(MF_E_INVALID_STATE_TRANSITION); } return S_OK; }
STDMETHODIMP MediaStream::GetStreamState(_Out_ MF_STREAM_STATE* value) { RETURN_HR_IF_NULL(E_POINTER, value); *value = _state; return S_OK; }

// IKsControl
STDMETHODIMP_(NTSTATUS) MediaStream::KsProperty(PKSPROPERTY /*Property*/, ULONG /*PropertyLength*/, LPVOID /*PropertyData*/, ULONG /*DataLength*/, ULONG* /*BytesReturned*/) { WINTRACE(L"MediaStream::KsProperty"); return HRESULT_FROM_WIN32(ERROR_SET_NOT_FOUND); }
STDMETHODIMP_(NTSTATUS) MediaStream::KsMethod(PKSMETHOD /*Method*/, ULONG /*MethodLength*/, LPVOID /*MethodData*/, ULONG /*DataLength*/, ULONG* /*BytesReturned*/) { WINTRACE(L"MediaStream::KsMethod"); return HRESULT_FROM_WIN32(ERROR_SET_NOT_FOUND); }
STDMETHODIMP_(NTSTATUS) MediaStream::KsEvent(PKSEVENT /*Event*/, ULONG /*EventLength*/, LPVOID /*EventData*/, ULONG /*DataLength*/, ULONG* /*BytesReturned*/) { WINTRACE(L"MediaStream::KsEvent"); return HRESULT_FROM_WIN32(ERROR_SET_NOT_FOUND); }
