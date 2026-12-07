#include "pch.h"
#include "Undocumented.h"
#include "Tools.h"
#include "EnumNames.h"
#include "MFTools.h"
#include "FrameGenerator.h"
#include "MediaStream.h"
#include "MediaSource.h"

HRESULT MediaSource::Initialize(IMFAttributes* attributes) {
    if (attributes) { RETURN_IF_FAILED(attributes->CopyAllItems(this)); }
    auto streams = wil::make_unique_cotaskmem_array<wil::com_ptr_nothrow<IMFStreamDescriptor>>(_streams.size());
    for (uint32_t i = 0; i < streams.size(); i++) {
        wil::com_ptr_nothrow<IMFStreamDescriptor> desc;
        RETURN_IF_FAILED(_streams[i]->GetStreamDescriptor(&desc));
        streams[i] = desc.detach();
    }
    RETURN_IF_FAILED(MFCreatePresentationDescriptor((DWORD)streams.size(), streams.get(), &_descriptor));
    RETURN_IF_FAILED(MFCreateEventQueue(&_queue));
    return S_OK;
}

int MediaSource::GetStreamIndexById(DWORD id) {
    for (uint32_t i = 0; i < _streams.size(); i++) {
        wil::com_ptr_nothrow<IMFStreamDescriptor> desc;
        if (FAILED(_streams[i]->GetStreamDescriptor(&desc))) return -1;
        DWORD sid = 0; if (FAILED(desc->GetStreamIdentifier(&sid))) return -1;
        if (sid == id) return i;
    }
    return -1;
}

// IMFMediaEventGenerator
STDMETHODIMP MediaSource::BeginGetEvent(IMFAsyncCallback* pCallback, IUnknown* punkState) { winrt::slim_lock_guard lock(_lock); RETURN_HR_IF(MF_E_SHUTDOWN, !_queue); return _queue->BeginGetEvent(pCallback, punkState); }
STDMETHODIMP MediaSource::EndGetEvent(IMFAsyncResult* pResult, IMFMediaEvent** ppEvent) { RETURN_HR_IF_NULL(E_POINTER, ppEvent); *ppEvent = nullptr; winrt::slim_lock_guard lock(_lock); RETURN_HR_IF(MF_E_SHUTDOWN, !_queue); return _queue->EndGetEvent(pResult, ppEvent); }
STDMETHODIMP MediaSource::GetEvent(DWORD dwFlags, IMFMediaEvent** ppEvent) { RETURN_HR_IF_NULL(E_POINTER, ppEvent); *ppEvent = nullptr; winrt::slim_lock_guard lock(_lock); RETURN_HR_IF(MF_E_SHUTDOWN, !_queue); return _queue->GetEvent(dwFlags, ppEvent); }
STDMETHODIMP MediaSource::QueueEvent(MediaEventType met, REFGUID guidExtendedType, HRESULT hrStatus, const PROPVARIANT* pvValue) { winrt::slim_lock_guard lock(_lock); RETURN_HR_IF(MF_E_SHUTDOWN, !_queue); return _queue->QueueEventParamVar(met, guidExtendedType, hrStatus, pvValue); }

// IMFMediaSource
STDMETHODIMP MediaSource::CreatePresentationDescriptor(IMFPresentationDescriptor** ppPresentationDescriptor) { RETURN_HR_IF_NULL(E_POINTER, ppPresentationDescriptor); *ppPresentationDescriptor = nullptr; winrt::slim_lock_guard lock(_lock); RETURN_HR_IF(MF_E_SHUTDOWN, !_descriptor); return _descriptor->Clone(ppPresentationDescriptor); }
STDMETHODIMP MediaSource::GetCharacteristics(DWORD* pdwCharacteristics) { RETURN_HR_IF_NULL(E_POINTER, pdwCharacteristics); *pdwCharacteristics = MFMEDIASOURCE_IS_LIVE; return S_OK; }
STDMETHODIMP MediaSource::Pause() { return MF_E_INVALID_STATE_TRANSITION; }
STDMETHODIMP MediaSource::Shutdown() { winrt::slim_lock_guard lock(_lock); RETURN_HR_IF(MF_E_SHUTDOWN, !_queue); LOG_IF_FAILED_MSG(_queue->Shutdown(), "Queue shutdown failed"); _queue.reset(); for (uint32_t i = 0; i < _streams.size(); i++) { _streams[i]->Shutdown(); } _descriptor.reset(); _attributes.reset(); return S_OK; }
STDMETHODIMP MediaSource::Start(IMFPresentationDescriptor* pPresentationDescriptor, const GUID* pguidTimeFormat, const PROPVARIANT* pvarStartPosition) {
    RETURN_HR_IF_NULL(E_POINTER, pPresentationDescriptor); RETURN_HR_IF_NULL(E_POINTER, pvarStartPosition);
    RETURN_HR_IF_MSG(E_INVALIDARG, pguidTimeFormat && *pguidTimeFormat != GUID_NULL, "Unsupported guid time format");
    winrt::slim_lock_guard lock(_lock);
    RETURN_HR_IF(MF_E_SHUTDOWN, !_queue || !_descriptor);
    DWORD count; RETURN_IF_FAILED(pPresentationDescriptor->GetStreamDescriptorCount(&count));
    RETURN_HR_IF_MSG(E_INVALIDARG, count != (DWORD)_streams.size(), "Invalid number of descriptor streams");
    wil::unique_prop_variant time; RETURN_IF_FAILED(InitPropVariantFromInt64(MFGetSystemTime(), &time));
    for (DWORD i = 0; i < count; i++) {
        wil::com_ptr_nothrow<IMFStreamDescriptor> desc; BOOL selected = FALSE;
        RETURN_IF_FAILED(pPresentationDescriptor->GetStreamDescriptorByIndex(i, &selected, &desc));
        DWORD id = 0; RETURN_IF_FAILED(desc->GetStreamIdentifier(&id));
        auto index = GetStreamIndexById(id); RETURN_HR_IF(E_FAIL, index < 0);
        BOOL thisSelected = FALSE; wil::com_ptr_nothrow<IMFStreamDescriptor> thisDesc;
        RETURN_IF_FAILED(_descriptor->GetStreamDescriptorByIndex(index, &thisSelected, &thisDesc));
        MF_STREAM_STATE state; RETURN_IF_FAILED(_streams[i]->GetStreamState(&state));
        if (thisSelected && state == MF_STREAM_STATE_STOPPED) thisSelected = FALSE;
        else if (!thisSelected && state != MF_STREAM_STATE_STOPPED) thisSelected = TRUE;
        if (selected != thisSelected) {
            if (selected) {
                RETURN_IF_FAILED(_descriptor->SelectStream(index));
                wil::com_ptr_nothrow<IUnknown> unk; RETURN_IF_FAILED(_streams[index].copy_to(&unk));
                RETURN_IF_FAILED(_queue->QueueEventParamUnk(MENewStream, GUID_NULL, S_OK, unk.get()));
                wil::com_ptr_nothrow<IMFMediaTypeHandler> handler; wil::com_ptr_nothrow<IMFMediaType> type;
                RETURN_IF_FAILED(desc->GetMediaTypeHandler(&handler));
                RETURN_IF_FAILED(handler->GetCurrentMediaType(&type));
                RETURN_IF_FAILED(_streams[index]->Start(type.get()));
            } else {
                RETURN_IF_FAILED(_descriptor->DeselectStream(index));
                RETURN_IF_FAILED(_streams[index]->Stop());
            }
        }
    }
    RETURN_IF_FAILED(_queue->QueueEventParamVar(MESourceStarted, GUID_NULL, S_OK, &time));
    return S_OK;
}
STDMETHODIMP MediaSource::Stop() {
    winrt::slim_lock_guard lock(_lock);
    RETURN_HR_IF(MF_E_SHUTDOWN, !_queue || !_descriptor);
    wil::unique_prop_variant time; RETURN_IF_FAILED(InitPropVariantFromInt64(MFGetSystemTime(), &time));
    for (DWORD i = 0; i < _streams.size(); i++) { RETURN_IF_FAILED(_streams[i]->Stop()); RETURN_IF_FAILED(_descriptor->DeselectStream(i)); }
    RETURN_IF_FAILED(_queue->QueueEventParamVar(MESourceStopped, GUID_NULL, S_OK, &time));
    return S_OK;
}

// IMFMediaSourceEx
STDMETHODIMP MediaSource::SetMediaType(DWORD /*dwStreamID*/, IMFMediaType* /*pMediaType*/) { return E_NOTIMPL; }
STDMETHODIMP MediaSource::GetSourceAttributes(IMFAttributes** ppAttributes) { RETURN_HR_IF_NULL(E_POINTER, ppAttributes); winrt::slim_lock_guard lock(_lock); RETURN_IF_FAILED(QueryInterface(IID_PPV_ARGS(ppAttributes))); return S_OK; }
STDMETHODIMP MediaSource::GetStreamAttributes(DWORD dwStreamIdentifier, IMFAttributes** ppAttributes) { RETURN_HR_IF_NULL(E_POINTER, ppAttributes); *ppAttributes = nullptr; winrt::slim_lock_guard lock(_lock); auto index = GetStreamIndexById(dwStreamIdentifier); RETURN_HR_IF(E_FAIL, index < 0); RETURN_HR(_streams[index].copy_to(ppAttributes)); }
STDMETHODIMP MediaSource::SetD3DManager(IUnknown* pManager) { WINTRACE(L"MediaSource::SetD3DManager %p", pManager); RETURN_HR_IF_NULL(E_POINTER, pManager); for (DWORD i = 0; i < _streams.size(); i++) { RETURN_IF_FAILED(_streams[i]->SetD3DManager(pManager)); } return S_OK; }
STDMETHODIMP MediaSource::GetService(REFGUID siid, REFIID riid, LPVOID* ppvObject) { RETURN_HR_IF_NULL(E_POINTER, ppvObject); *ppvObject = NULL; winrt::slim_lock_guard lock(_lock); RETURN_HR_IF(MF_E_SHUTDOWN, !_queue); if (siid == MF_WRAPPED_SAMPLE_SERVICENAME || siid == MF_WRAPPED_BUFFER_SERVICENAME || siid == MF_WRAPPED_COMPRESSED_BUFFER_SERVICENAME) return MF_E_UNSUPPORTED_SERVICE; if (siid == MF_MEDIASOURCE_SERVICE) return QueryInterface(riid, ppvObject); RETURN_HR(MF_E_UNSUPPORTED_SERVICE); }
STDMETHODIMP MediaSource::SetDefaultAllocator(DWORD dwOutputStreamID, IUnknown* pAllocator) { WINTRACE(L"MediaSource::SetDefaultAllocator sid:%u allocator:%p", dwOutputStreamID, pAllocator); RETURN_HR_IF_NULL(E_POINTER, pAllocator); winrt::slim_lock_guard lock(_lock); auto index = GetStreamIndexById(dwOutputStreamID); RETURN_HR_IF(E_FAIL, index < 0); RETURN_HR_IF_MSG(E_NOTIMPL, index > 0, "We only support 1 stream"); RETURN_IF_FAILED(_streams[index]->SetAllocator(pAllocator)); return S_OK; }
STDMETHODIMP MediaSource::GetAllocatorUsage(DWORD dwOutputStreamID, DWORD* pdwInputStreamID, MFSampleAllocatorUsage* peUsage) { RETURN_HR_IF_NULL(E_POINTER, pdwInputStreamID); RETURN_HR_IF_NULL(E_POINTER, peUsage); *pdwInputStreamID = 0; *peUsage = MFSampleAllocatorUsage_UsesProvidedAllocator; winrt::slim_lock_guard lock(_lock); auto index = GetStreamIndexById(dwOutputStreamID); RETURN_HR_IF(E_FAIL, index < 0); *pdwInputStreamID = dwOutputStreamID; *peUsage = _streams[index]->GetAllocatorUsage(); return S_OK; }
STDMETHODIMP_(NTSTATUS) MediaSource::KsProperty(PKSPROPERTY /*pProperty*/, ULONG /*PropertyLength*/, LPVOID /*pPropertyData*/, ULONG /*DataLength*/, ULONG* /*pBytesReturned*/) { WINTRACE(L"MediaSource::KsProperty"); return HRESULT_FROM_WIN32(ERROR_SET_NOT_FOUND); }
STDMETHODIMP_(NTSTATUS) MediaSource::KsMethod(PKSMETHOD /*pMethod*/, ULONG /*MethodLength*/, LPVOID /*pMethodData*/, ULONG /*DataLength*/, ULONG* /*pBytesReturned*/) { WINTRACE(L"MediaSource::KsMethod"); return HRESULT_FROM_WIN32(ERROR_SET_NOT_FOUND); }
STDMETHODIMP_(NTSTATUS) MediaSource::KsEvent(PKSEVENT /*pEvent*/, ULONG /*EventLength*/, LPVOID /*pEventData*/, ULONG /*DataLength*/, ULONG* /*pBytesReturned*/) { WINTRACE(L"MediaSource::KsEvent"); return HRESULT_FROM_WIN32(ERROR_SET_NOT_FOUND); }
