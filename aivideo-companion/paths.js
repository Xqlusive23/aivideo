const { app } = require("electron");
const fs = require("fs");
const path = require("path");

const VIRTUAL_CAMERA_NAME = "InspireTech Camera";
const VIRTUAL_MIC_INPUT_HINT = "CABLE Input";
const VIRTUAL_MIC_OUTPUT_NAME = "CABLE Output (VB-Audio Virtual Cable)";

// Packaged builds load the live studio from here so UI/voice fixes deploy with the
// website — no new installer for every frontend change. Override for staging/tests.
const PRODUCTION_APP_URL =
  process.env.INSPIRETECH_APP_URL || "https://www.inspirestream.xyz/#/app";

function isDevMode() {
  return (
    process.env.INSPIRETECH_DEV === "1" ||
    (!app.isPackaged && process.env.INSPIRETECH_DEV !== "0")
  );
}

function getResourcePath(...segments) {
  if (app.isPackaged) {
    return path.join(process.resourcesPath, ...segments);
  }
  return path.join(__dirname, "resources", ...segments);
}

function getDriversPath(...segments) {
  return getResourcePath("drivers", ...segments);
}

function getSetupStatePath() {
  return path.join(app.getPath("userData"), "setup-state.json");
}

function getAppUrl() {
  if (process.env.INSPIRETECH_URL) {
    return process.env.INSPIRETECH_URL;
  }
  if (isDevMode()) {
    return "http://localhost:5173/#/app";
  }
  return PRODUCTION_APP_URL;
}

function getFeederCommand() {
  const pythonBin = process.env.INSPIRETECH_PYTHON || "python";
  const scriptPath = path.join(__dirname, "virtualcam_feeder.py");
  if (isDevMode() && fs.existsSync(scriptPath)) {
    return { command: pythonBin, args: [scriptPath], usePython: true };
  }

  const packagedExe = getResourcePath("feeder", "virtualcam_feeder.exe");
  if (fs.existsSync(packagedExe)) {
    return { command: packagedExe, args: [], usePython: false };
  }

  if (fs.existsSync(scriptPath)) {
    return { command: pythonBin, args: [scriptPath], usePython: true };
  }

  return null;
}

function getAudioFeederCommand() {
  const pythonBin = process.env.INSPIRETECH_PYTHON || "python";
  const scriptPath = path.join(__dirname, "audio_feeder.py");
  if (isDevMode() && fs.existsSync(scriptPath)) {
    return { command: pythonBin, args: [scriptPath], usePython: true };
  }

  const packagedExe = getResourcePath("feeder", "audio_feeder.exe");
  if (fs.existsSync(packagedExe)) {
    return { command: packagedExe, args: [], usePython: false };
  }

  if (fs.existsSync(scriptPath)) {
    return { command: pythonBin, args: [scriptPath], usePython: true };
  }

  return null;
}

function getStagedUnityCaptureDir() {
  const base =
    process.env.ProgramData ||
    path.join(process.env.SystemDrive || "C:", "ProgramData");
  return path.join(base, "InspireTech", "UnityCapture");
}

function getUnityCaptureInstallDir() {
  const bundledPortrait = getDriversPath("unity-capture-bundle");
  if (fs.existsSync(path.join(bundledPortrait, "UnityCaptureFilter64.dll"))) {
    return bundledPortrait;
  }

  const bundled = getDriversPath("unity-capture");
  if (fs.existsSync(path.join(bundled, "UnityCaptureFilter64.dll"))) {
    return bundled;
  }

  const devSrc = getDriversPath("unity-capture-src", "Install");
  if (fs.existsSync(path.join(devSrc, "UnityCaptureFilter64.dll"))) {
    return devSrc;
  }

  return null;
}

function getMfCameraInstallDir() {
  const bundled = getDriversPath("mf-virtualcam");
  if (fs.existsSync(path.join(bundled, "InspireTechVCamSource.dll"))) {
    return bundled;
  }
  const dev = path.join(__dirname, "native", "mf-virtualcam", "build", "bin");
  if (fs.existsSync(path.join(dev, "InspireTechVCamSource.dll"))) {
    return dev;
  }
  return null;
}

function getStagedMfCameraDir() {
  const base =
    process.env.ProgramData ||
    path.join(process.env.SystemDrive || "C:", "ProgramData");
  return path.join(base, "InspireTech", "MfVirtualCam");
}

function getVbCableBundleDir() {
  const dir = getDriversPath("vb-cable");
  return fs.existsSync(dir) ? dir : null;
}

function getVbCableInstaller(bundleDir = getVbCableBundleDir()) {
  if (!bundleDir) return null;
  const candidates = [
    path.join(bundleDir, "VBCABLE_Setup_x64.exe"),
    path.join(bundleDir, "VBCABLE_Setup.exe"),
    path.join(bundleDir, "setup.exe"),
  ];
  return candidates.find((candidate) => fs.existsSync(candidate)) || null;
}

function isVbCableBundleComplete(bundleDir = getVbCableBundleDir()) {
  if (!getVbCableInstaller(bundleDir)) return false;
  try {
    return fs
      .readdirSync(bundleDir)
      .some((name) => name.toLowerCase().endsWith(".inf"));
  } catch {
    return false;
  }
}

module.exports = {
  VIRTUAL_CAMERA_NAME,
  VIRTUAL_MIC_INPUT_HINT,
  VIRTUAL_MIC_OUTPUT_NAME,
  isDevMode,
  getResourcePath,
  getDriversPath,
  getSetupStatePath,
  getAppUrl,
  getFeederCommand,
  getAudioFeederCommand,
  getUnityCaptureInstallDir,
  getStagedUnityCaptureDir,
  getMfCameraInstallDir,
  getStagedMfCameraDir,
  getVbCableBundleDir,
  getVbCableInstaller,
  isVbCableBundleComplete,
};
