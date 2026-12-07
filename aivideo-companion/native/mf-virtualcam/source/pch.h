#pragma once

#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif

// ---- Windows ----
#include <windows.h>
#include <unknwn.h>
#include <evntprov.h>
#include <strsafe.h>
#include <initguid.h>
#include <propvarutil.h>
#include <mfapi.h>
#include <mfidl.h>
#include <mfvirtualcamera.h>
#include <mferror.h>
#include <mfobjects.h>
#include <mfcaptureengine.h>
#include <ks.h>
#include <ksproxy.h>
#include <ksmedia.h>
#include <d2d1.h>
#include <d2d1_1.h>
#include <dwrite.h>
#include <wincodec.h>
#include <d3d11.h>
#include <dxgi1_2.h>
#include <devpkey.h>
#include <uuids.h>

// ---- std ----
#include <string>
#include <vector>
#include <algorithm>
#include <cstdint>
#include <format>

// ---- WIL ----
#include <wil/result.h>
#include <wil/stl.h>
#include <wil/win32_helpers.h>
#include <wil/com.h>
#include <wil/resource.h>

// ---- C++/WinRT ----
#include <winrt/base.h>
#include <winrt/Windows.Foundation.h>

// ---- project helpers ----
#include "Tools.h"
#include "WinTrace.h"
#include "EnumNames.h"
#include "MFTools.h"
#include "Undocumented.h"

#include "../FrameProtocol.h"
