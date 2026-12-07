cmake_minimum_required(VERSION 3.20)
project(InspireTechMfVcam LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
add_definitions(-DUNICODE -D_UNICODE -DWIN32_LEAN_AND_MEAN -DNOMINMAX)

include(FetchContent)
set(WIL_BUILD_TESTS OFF CACHE BOOL "" FORCE)
set(WIL_BUILD_PACKAGING OFF CACHE BOOL "" FORCE)
FetchContent_Declare(
  wil
  URL https://github.com/microsoft/wil/archive/refs/tags/v1.0.240803.1.zip
  DOWNLOAD_EXTRACT_TIMESTAMP TRUE
)
FetchContent_MakeAvailable(wil)

# ---- MF Virtual Camera Source DLL (loaded by Windows Frame Server) ----
add_library(InspireTechVCamSource SHARED
    source/dllmain.cpp
    source/Activator.cpp
    source/Activator.h
    source/MediaSource.cpp
    source/MediaSource.h
    source/MediaStream.cpp
    source/MediaStream.h
    source/FrameGenerator.cpp
    source/FrameGenerator.h
    source/FrameMailbox.h
    source/Tools.cpp
    source/Tools.h
    source/MFTools.cpp
    source/MFTools.h
    source/EnumNames.cpp
    source/EnumNames.h
    source/WinTrace.cpp
    source/WinTrace.h
    source/pch.cpp
    source/pch.h
    source/framework.h
    source/Undocumented.h
    FrameProtocol.h
    source/InspireTechVCamSource.def
)
target_include_directories(InspireTechVCamSource PRIVATE source ${CMAKE_CURRENT_SOURCE_DIR})
target_precompile_headers(InspireTechVCamSource PRIVATE source/pch.h)
target_link_libraries(InspireTechVCamSource PRIVATE
    WIL::WIL
    mfplat mfsensorgroup mf mfreadwrite mfuuid
    d2d1 dwrite dxgi d3d11 windowscodecs
    runtimeobject ole32 oleaut32 uuid advapi32 user32 propsys
)
set_target_properties(InspireTechVCamSource PROPERTIES OUTPUT_NAME "InspireTechVCamSource")

# ---- Manager exe (registers/starts/stops the virtual camera) ----
add_executable(InspireTechVCamManager
    manager/main.cpp
    FrameProtocol.h
)
target_include_directories(InspireTechVCamManager PRIVATE manager ${CMAKE_CURRENT_SOURCE_DIR})
target_link_libraries(InspireTechVCamManager PRIVATE mfplat mfsensorgroup mf ole32 oleaut32 uuid advapi32 user32 propsys)
set_target_properties(InspireTechVCamManager PROPERTIES OUTPUT_NAME "InspireTechVCamManager")
