@echo off
setlocal EnableExtensions
set "DIR=%~dp0"
set "DLL=%DIR%InspireTechVCamSource.dll"
set "MGR=%DIR%InspireTechVCamManager.exe"

if exist "%MGR%" "%MGR%" unregister >nul 2>nul
if exist "%DLL%" regsvr32 /s /u "%DLL%" >nul 2>nul
exit /b 0
