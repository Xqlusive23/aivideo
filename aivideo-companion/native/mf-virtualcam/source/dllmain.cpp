#include "pch.h"
#include "Tools.h"
#include "EnumNames.h"
#include "MFTools.h"
#include "FrameGenerator.h"
#include "MediaStream.h"
#include "MediaSource.h"
#include "Activator.h"

HMODULE _hModule;
extern GUID CLSID_VCam;

static void EnsureEveryoneReadAccess(const std::wstring& path) {
    std::wstring cmd = L"icacls \"" + path + L"\" /grant *S-1-5-32-545:(RX) /C >nul 2>nul";
    _wsystem(cmd.c_str());
}

static HRESULT RegSetString(HKEY root, const std::wstring& subKey, const wchar_t* name, const std::wstring& value) {
    HKEY h = nullptr;
    LONG r = RegCreateKeyExW(root, subKey.c_str(), 0, nullptr, REG_OPTION_NON_VOLATILE, KEY_WRITE, nullptr, &h, nullptr);
    if (r != ERROR_SUCCESS) return HRESULT_FROM_WIN32(r);
    r = RegSetValueExW(h, name, 0, REG_SZ, (const BYTE*)value.c_str(), (DWORD)((value.size() + 1) * sizeof(wchar_t)));
    RegCloseKey(h);
    return r == ERROR_SUCCESS ? S_OK : HRESULT_FROM_WIN32(r);
}

BOOL APIENTRY DllMain(HMODULE hModule, DWORD dwReason, LPVOID) {
    switch (dwReason) {
    case DLL_PROCESS_ATTACH:
        _hModule = hModule;
        WinTraceRegister();
        DisableThreadLibraryCalls(hModule);
        break;
    case DLL_PROCESS_DETACH:
        WinTraceUnregister();
        break;
    }
    return TRUE;
}

struct ClassFactory : winrt::implements<ClassFactory, IClassFactory> {
    STDMETHODIMP CreateInstance(IUnknown* outer, GUID const& riid, void** result) noexcept final {
        if (!result) return E_POINTER;
        *result = nullptr;
        if (outer) return CLASS_E_NOAGGREGATION;
        auto vcam = winrt::make_self<Activator>();
        HRESULT hr = vcam->Initialize();
        if (FAILED(hr)) return hr;
        return vcam->QueryInterface(riid, result);
    }
    STDMETHODIMP LockServer(BOOL) noexcept final { return S_OK; }
};

__control_entrypoint(DllExport)
STDAPI DllCanUnloadNow() {
    if (winrt::get_module_lock()) return S_FALSE;
    winrt::clear_factory_cache();
    return S_OK;
}

_Check_return_
STDAPI DllGetClassObject(_In_ REFCLSID rclsid, _In_ REFIID riid, _Outptr_ LPVOID FAR* ppv) {
    if (!ppv) return E_POINTER;
    *ppv = nullptr;
    if (rclsid == CLSID_VCam)
        return winrt::make_self<ClassFactory>()->QueryInterface(riid, ppv);
    return CLASS_E_CLASSNOTAVAILABLE;
}

STDAPI DllRegisterServer() {
    wchar_t pathBuf[MAX_PATH] = {};
    GetModuleFileNameW(_hModule, pathBuf, MAX_PATH);
    std::wstring exePath = pathBuf;
    wchar_t clsidBuf[64] = {};
    StringFromGUID2(CLSID_VCam, clsidBuf, 64);
    std::wstring clsid = clsidBuf;
    std::wstring keyPath = L"Software\\Classes\\CLSID\\" + clsid + L"\\InprocServer32";
    HRESULT hr = RegSetString(HKEY_LOCAL_MACHINE, keyPath, nullptr, exePath);
    if (FAILED(hr)) return hr;
    hr = RegSetString(HKEY_LOCAL_MACHINE, keyPath, L"ThreadingModel", L"Both");
    if (FAILED(hr)) return hr;
    EnsureEveryoneReadAccess(exePath);
    return S_OK;
}

STDAPI DllUnregisterServer() {
    wchar_t clsidBuf[64] = {};
    StringFromGUID2(CLSID_VCam, clsidBuf, 64);
    std::wstring keyPath = L"Software\\Classes\\CLSID\\";
    keyPath += clsidBuf;
    RegDeleteTreeW(HKEY_LOCAL_MACHINE, (keyPath + L"\\InprocServer32").c_str());
    RegDeleteKeyW(HKEY_LOCAL_MACHINE, keyPath.c_str());
    return S_OK;
}

