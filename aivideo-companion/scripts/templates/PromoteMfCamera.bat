@echo off
REM Elevate then install MF virtual camera
>nul 2>&1 "%SYSTEMROOT%\system32\cacls.exe" "%SYSTEMROOT%\system32\config\system"
if '%errorlevel%' NEQ '0' (
    echo Requesting administrative privileges...
    goto UACPrompt
) else ( goto gotAdmin )
:UACPrompt
    echo Set UAC = CreateObject^("Shell.Application"^) > "%temp%\it-mf-getadmin.vbs"
    echo UAC.ShellExecute "cmd.exe", "/c ""%~f0""", "%~dp0", "runas", 1 >> "%temp%\it-mf-getadmin.vbs"
    "%temp%\it-mf-getadmin.vbs"
    del "%temp%\it-mf-getadmin.vbs" 2>nul
    exit /B
:gotAdmin
    pushd "%CD%"
    CD /D "%~dp0"

set "BUNDLE=%~1"
set "EXITFILE=%~2"
set "RC=1"
if not defined BUNDLE goto writeExit
if not exist "%BUNDLE%\InspireTechVCamSource.dll" goto writeExit
if not exist "%BUNDLE%\InstallMfCamera.bat" goto writeExit

cd /D "%BUNDLE%"
call "%BUNDLE%\InstallMfCamera.bat"
set "RC=%ERRORLEVEL%"

:writeExit
if defined EXITFILE echo %RC%>"%EXITFILE%"
exit /b %RC%
