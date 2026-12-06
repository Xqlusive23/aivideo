param(
  [string]$Configuration = "Release"
)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$src = Join-Path $root "native\mf-virtualcam"
$build = Join-Path $src "build"
$out = Join-Path $root "resources\drivers\mf-virtualcam"

$cmake = Get-Command cmake -ErrorAction SilentlyContinue
if (-not $cmake) { throw "cmake not found. Install CMake and Visual Studio Build Tools (Desktop C++ / Windows SDK)." }

Write-Host "[mf-vcam] Configuring..."
cmake -S $src -B $build -A x64
if ($LASTEXITCODE -ne 0) { throw "cmake configure failed" }

Write-Host "[mf-vcam] Building ($Configuration)..."
cmake --build $build --config $Configuration
if ($LASTEXITCODE -ne 0) { throw "cmake build failed" }

New-Item -ItemType Directory -Force -Path $out | Out-Null
$dll = Join-Path $build "$Configuration\InspireTechVCamSource.dll"
$mgr = Join-Path $build "$Configuration\InspireTechVCamManager.exe"
if (-not (Test-Path $dll)) { $dll = Join-Path $build "InspireTechVCamSource.dll" }
if (-not (Test-Path $mgr)) { $mgr = Join-Path $build "InspireTechVCamManager.exe" }
if (-not (Test-Path $dll)) { throw "Built DLL not found: $dll" }
if (-not (Test-Path $mgr)) { throw "Built manager not found: $mgr" }

Copy-Item $dll (Join-Path $out "InspireTechVCamSource.dll") -Force
Copy-Item $mgr (Join-Path $out "InspireTechVCamManager.exe") -Force
Copy-Item (Join-Path $root "scripts\templates\InstallMfCamera.bat") (Join-Path $out "InstallMfCamera.bat") -Force
Copy-Item (Join-Path $root "scripts\templates\UninstallMfCamera.bat") (Join-Path $out "UninstallMfCamera.bat") -Force
Copy-Item (Join-Path $root "scripts\templates\PromoteMfCamera.bat") (Join-Path $out "PromoteMfCamera.bat") -Force

Write-Host "[mf-vcam] Output: $out"
