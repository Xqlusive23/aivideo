cmake_minimum_required(VERSION 3.20)
project(InspireTechMfVcam LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
add_definitions(-DUNICODE -D_UNICODE -DWIN32_LEAN_AND_MEAN -DNOMINMAX)

include(FetchContent)
FetchContent_Declare(
  wil
  URL https://github.com/microsoft/wil/archive/refs/tags/v1.0.240803.1.zip
)
FetchContent_MakeAvailable(wil)

# ---- MF Virtual Camera Source DLL (loaded by Windows Frame Server) ----
set(SRC_DIR /source)
add_library(InspireTechVCamSource SHARED
    /dllmain.cpp
    /Activator.cpp
    /Activator.h
    /MediaSource.cpp
    /MediaSource.h
    /MediaStream.cpp
    /MediaStream.h
    /FrameGenerator.cpp
    /FrameGenerator.h
    /FrameMailbox.h
    /Tools.cpp
    /Tools.h
    /MFTools.cpp
    /MFTools.h
    /EnumNames.cpp
    /EnumNames.h
    /WinTrace.cpp
    /WinTrace.h
    /pch.cpp
    /pch.h
    /framework.h
    /Undocumented.h
    /FrameProtocol.h
    /InspireTechVCamSource.def
)
target_include_directories(InspireTechVCamSource PRIVATE  )
target_precompile_headers(InspireTechVCamSource PRIVATE /pch.h)
target_link_libraries(InspireTechVCamSource PRIVATE
    WIL::WIL
    mfplat mfsensorgroup mf mfreadwrite mfuuid
    d2d1 dwrite dxgi d3d11 windowscodecs
    runtimeobject ole32 oleaut32 uuid advapi32 user32 propsys
)
set_target_properties(InspireTechVCamSource PROPERTIES OUTPUT_NAME "InspireTechVCamSource")

# ---- Manager exe (registers/starts/stops the virtual camera) ----
add_executable(InspireTechVCamManager
    /manager/main.cpp
    /FrameProtocol.h
)
target_include_directories(InspireTechVCamManager PRIVATE )
target_link_libraries(InspireTechVCamManager PRIVATE mfplat mfsensorgroup mf ole32 oleaut32 uuid advapi32 user32 propsys)
set_target_properties(InspireTechVCamManager PROPERTIES OUTPUT_NAME "InspireTechVCamManager")
