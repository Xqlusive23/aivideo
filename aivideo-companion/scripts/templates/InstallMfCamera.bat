@echo off
setlocal EnableExtensions
set "DIR=%~dp0"
set "DLL=%DIR%InspireTechVCamSource.dll"
set "MGR=%DIR%InspireTechVCamManager.exe"
if not exist "%DLL%" ( echo InspireTechVCamSource.dll not found & exit /b 1 )
if not exist "%MGR%" ( echo InspireTechVCamManager.exe not found & exit /b 1 )

echo Registering MF virtual camera COM source...
regsvr32 /s "%DLL%"
if errorlevel 1 ( echo regsvr32 failed & exit /b 1 )

echo Starting InspireTech MF virtual camera...
"%MGR%" register
if errorlevel 1 ( echo MFCreateVirtualCamera failed. Windows 11 22H2+ required. & exit /b 1 )

echo InspireTech Camera (MF) is ready for WhatsApp Desktop / Windows Camera.
exit /b 0
