#include <windows.h>
#include <mfapi.h>
#include <mfvirtualcamera.h>
#include <mferror.h>
#include <string>
#include <iostream>

#pragma comment(lib, "mfplat.lib")
#pragma comment(lib, "mfsensorgroup.lib")
#pragma comment(lib, "ole32.lib")
#pragma comment(lib, "uuid.lib")

static GUID CLSID_VCam = { 0x3cad447d, 0xf283, 0x4af4, { 0xa3, 0xb2, 0x6f, 0x53, 0x63, 0x30, 0x9f, 0x52 } };

static std::wstring GuidString(const GUID& g) {
    wchar_t buf[64] = {};
    StringFromGUID2(g, buf, 64);
    return std::wstring(buf);
}

static void PrintHr(const char* label, HRESULT hr) {
    std::cout << label << " hr=0x" << std::hex << (unsigned)hr << std::dec << std::endl;
}

static int DoRegister() {
    IMFVirtualCamera* cam = nullptr;
    std::wstring clsid = GuidString(CLSID_VCam);
    HRESULT hr = MFCreateVirtualCamera(
        MFVirtualCameraType_SoftwareCameraSource,
        MFVirtualCameraLifetime_System,
        MFVirtualCameraAccess_CurrentUser,
        L"InspireTech Camera",
        clsid.c_str(),
        nullptr, 0,
        &cam);
    if (FAILED(hr)) { PrintHr("MFCreateVirtualCamera failed", hr); return 2; }
    hr = cam->Start(nullptr);
    if (FAILED(hr)) {
        // If already started/exists, treat as success.
        if (hr == MF_E_ALREADY_INITIALIZED || hr == HRESULT_FROM_WIN32(ERROR_ALREADY_EXISTS)) {
            cam->Shutdown(); cam->Release(); std::cout << "OK" << std::endl; return 0;
        }
        PrintHr("Start failed", hr); cam->Shutdown(); cam->Release(); return 3;
    }
    cam->Release();
    std::cout << "OK" << std::endl;
    return 0;
}

static int DoUnregister() {
    IMFVirtualCamera* cam = nullptr;
    std::wstring clsid = GuidString(CLSID_VCam);
    HRESULT hr = MFCreateVirtualCamera(
        MFVirtualCameraType_SoftwareCameraSource,
        MFVirtualCameraLifetime_System,
        MFVirtualCameraAccess_CurrentUser,
        L"InspireTech Camera",
        clsid.c_str(),
        nullptr, 0,
        &cam);
    if (FAILED(hr)) { PrintHr("MFCreateVirtualCamera(open) failed", hr); return 0; }
    hr = cam->Remove();
    if (FAILED(hr)) { PrintHr("Remove failed (may not exist)", hr); cam->Shutdown(); cam->Release(); return 0; }
    cam->Shutdown();
    cam->Release();
    std::cout << "OK" << std::endl;
    return 0;
}

int wmain(int argc, wchar_t** argv) {
    std::wstring cmd = (argc > 1) ? argv[1] : L"register";
    HRESULT hr = MFStartup(MF_VERSION, MFSTARTUP_FULL);
    if (FAILED(hr)) { PrintHr("MFStartup failed", hr); return 1; }
    int rc = 0;
    if (cmd == L"register" || cmd == L"start") rc = DoRegister();
    else if (cmd == L"unregister" || cmd == L"remove" || cmd == L"stop") rc = DoUnregister();
    else { std::cout << "Usage: InspireTechVCamManager register|unregister" << std::endl; rc = 1; }
    MFShutdown();
    return rc;
}

