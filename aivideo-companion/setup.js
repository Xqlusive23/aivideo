const { app, BrowserWindow, ipcMain, shell } = require("electron");
const fs = require("fs");
const path = require("path");
const { execFile, execFileSync } = require("child_process");
const {
  VIRTUAL_CAMERA_NAME,
  getSetupStatePath,
  getUnityCaptureInstallDir,
  getStagedUnityCaptureDir,
  getMfCameraInstallDir,
  getStagedMfCameraDir,
  getVbCableBundleDir,
  getVbCableInstaller,
  isVbCableBundleComplete,
} = require("./paths");
const { stopFeeder } = require("./feeder");

const SETUP_CHANNEL = "inspiretech:setup";
const UAC_CANCELLED_EXIT_CODE = 1223;
const VB_CABLE_SUCCESS_EXIT_CODES = [0, 3010, 1641];

function readSetupState() {
  try {
    const raw = fs.readFileSync(getSetupStatePath(), "utf8");
    return { skipVirtualAudio: true, ...JSON.parse(raw) };
  } catch {
    return { skipVirtualAudio: true };
  }
}

function writeSetupState(state) {
  fs.mkdirSync(path.dirname(getSetupStatePath()), { recursive: true });
  fs.writeFileSync(getSetupStatePath(), JSON.stringify(state, null, 2), "utf8");
}

function resetSetupStateForInstall(skipVirtualAudio) {
  const state = readSetupState();
  const next = {
    ...state,
    setupComplete: false,
    skipVirtualAudio: Boolean(
      skipVirtualAudio !== undefined ? skipVirtualAudio : state.skipVirtualAudio
    ),
    lastInstallAttemptAt: new Date().toISOString(),
  };
  delete next.lastInstallError;
  writeSetupState(next);
  return next;
}

function cleanupInstallTempFiles() {
  const tempDir = app.getPath("temp");
  for (const name of [
    "inspiretech-register-camera.ps1",
    "inspiretech-unregister-camera.ps1",
    "inspiretech-promote-camera.ps1",
    "inspiretech-vb-cable",
  ]) {
    try {
      fs.unlinkSync(path.join(tempDir, name));
    } catch {
      // ignore missing or locked temp files
    }
  }
}

function runPowerShell(script) {
  return new Promise((resolve, reject) => {
    execFile(
      "powershell.exe",
      ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", script],
      { windowsHide: true, maxBuffer: 1024 * 1024 },
      (error, stdout, stderr) => {
        if (error) {
          reject(new Error(stderr || error.message));
          return;
        }
        resolve(stdout.trim());
      }
    );
  });
}

function regQueryContains(rootKey, searchTerm) {
  return new Promise((resolve) => {
    execFile(
      "reg.exe",
      ["query", rootKey, "/s", "/f", searchTerm],
      { windowsHide: true, maxBuffer: 4 * 1024 * 1024 },
      (error, stdout) => {
        resolve(!error && stdout.includes(searchTerm));
      }
    );
  });
}

function copyFileWithoutMotw(src, dest) {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, fs.readFileSync(src));
}

function clearMotwForDlls(dir) {
  if (!dir || !fs.existsSync(dir)) return;
  for (const name of fs.readdirSync(dir)) {
    if (!/^UnityCaptureFilter.*\.dll$/i.test(name)) continue;
    const full = path.join(dir, name);
    try {
      copyFileWithoutMotw(full, full);
    } catch {
      // ignore per-file failures
    }
    try {
      execFileSync(
        "cmd.exe",
        ["/c", `if exist "${full}:Zone.Identifier" del /f /q "${full}:Zone.Identifier"`],
        { windowsHide: true }
      );
    } catch {
      // best effort
    }
  }
}

function clearMotwRecursive(dir) {
  if (!dir || !fs.existsSync(dir)) return;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      clearMotwRecursive(full);
      continue;
    }
    try {
      copyFileWithoutMotw(full, full);
    } catch {
      // ignore
    }
    try {
      execFileSync(
        "cmd.exe",
        ["/c", `if exist "${full}:Zone.Identifier" del /f /q "${full}:Zone.Identifier"`],
        { windowsHide: true }
      );
    } catch {
      // best effort
    }
  }
}

function releaseCameraDllLocks() {
  stopFeeder();
  for (const image of ["virtualcam_feeder.exe", "audio_feeder.exe"]) {
    try {
      execFileSync("taskkill", ["/F", "/IM", image], { windowsHide: true });
    } catch {
      // not running
    }
  }
}

function regQueryValue(rootKey, valueName = "") {
  return new Promise((resolve) => {
    const args = ["query", rootKey];
    if (valueName) args.push("/v", valueName);
    execFile("reg.exe", args, { windowsHide: true, maxBuffer: 1024 * 1024 }, (error, stdout) => {
      resolve(error ? "" : stdout);
    });
  });
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function unblockDriverFiles(dir) {
  clearMotwForDlls(dir);
}

function unblockPackageDir(dir) {
  clearMotwRecursive(dir);
}

function copyDirRecursive(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      copyDirRecursive(srcPath, destPath);
    } else {
      copyFileWithoutMotw(srcPath, destPath);
    }
  }
}

async function isVirtualCameraInstalled() {
  const clsid64 = "{5c2cd55c-92ad-4999-8666-912bd3e70010}";
  const clsidKey = `HKLM\\SOFTWARE\\Classes\\CLSID\\${clsid64}`;
  const clsidInfo = await regQueryValue(clsidKey);
  if (clsidInfo.includes(VIRTUAL_CAMERA_NAME)) {
    const inprocKey = `${clsidKey}\\InprocServer32`;
    const inproc = await regQueryValue(inprocKey);
    const dllPath = parseRegDefaultPath(inproc);
    if (dllPath && fs.existsSync(dllPath)) {
      return true;
    }
    // Name registered — treat as installed even if DLL path parsing fails.
    return true;
  }

  const searches = [
    ["HKLM\\SOFTWARE\\Classes\\CLSID", VIRTUAL_CAMERA_NAME],
    ["HKLM\\SOFTWARE\\WOW6432Node\\Classes\\CLSID", VIRTUAL_CAMERA_NAME],
  ];
  for (const [rootKey, term] of searches) {
    if (await regQueryContains(rootKey, term)) return true;
  }
  return false;
}

function parseRegDefaultPath(regOutput) {
  if (!regOutput) return "";
  const defaultMatch = regOutput.match(/\(Default\)\s+REG_SZ\s+(.+)/i);
  if (defaultMatch) return defaultMatch[1].trim();
  const lines = regOutput.split(/\r?\n/);
  for (const line of lines) {
    if (line.includes("(Default)") && line.includes("REG_SZ")) {
      return line.replace(/.*REG_SZ\s+/i, "").trim();
    }
  }
  return "";
}

async function isVirtualAudioInstalled() {
  try {
    const result = await runPowerShell(`
      $names = @(
        Get-CimInstance Win32_PnPEntity -ErrorAction SilentlyContinue | ForEach-Object { $_.Name }
      )
      if ($names -match 'VB-Audio|CABLE Input|CABLE Output|Virtual Cable') { 'true'; exit }
      $media = Get-PnpDevice -Class Media -ErrorAction SilentlyContinue |
        ForEach-Object { $_.FriendlyName }
      if ($media -match 'VB-Audio|CABLE') { 'true' } else { 'false' }
    `);
    return result.includes("true");
  } catch {
    return false;
  }
}

async function waitForDetection(checkFn, attempts = 8, delayMs = 750) {
  for (let i = 0; i < attempts; i += 1) {
    if (await checkFn()) return true;
    if (i < attempts - 1) await sleep(delayMs);
  }
  return checkFn();
}

function runElevatedError(exitCode, stepLabel, manualPath = "") {
  const normalizedExitCode = exitCode >>> 0 === 4294967295 ? -1 : exitCode;
  if (normalizedExitCode === UAC_CANCELLED_EXIT_CODE) {
    return new Error(
      `${stepLabel}: installation cancelled. Click Install again and approve the Windows UAC prompt.`
    );
  }
  if (normalizedExitCode === 3) {
    return new Error(
      `${stepLabel} failed (exit code 3 — Windows blocked driver registration). ` +
        `Approve UAC, then try again. If it still fails, right-click Run as administrator:` +
        (manualPath ? `\n${manualPath}` : "")
    );
  }
  if (normalizedExitCode === 1) {
    return new Error(
      `${stepLabel} failed (exit code 1). Close Chrome and other apps using a webcam, then try again. ` +
        `If it still fails, reboot and double-click:\n${manualPath}`
    );
  }
  return new Error(
    `${stepLabel} failed (exit code ${normalizedExitCode}). Approve UAC, ensure you have administrator rights, and try again.` +
      (manualPath ? `\nManual install: ${manualPath}` : "")
  );
}

function runElevatedViaVbs(cmdLine, cwd, options = {}) {
  const { allowedExitCodes = [0], timeoutMs = 180000, exitFile = null } = options;
  const vbsPath = path.join(app.getPath("temp"), `inspiretech-elev-${Date.now()}.vbs`);
  const workDir = (cwd || app.getPath("temp")).replace(/\\/g, "\\\\");
  const escapedCmd = cmdLine.replace(/"/g, '""');
  const vbs = [
    'Set shell = CreateObject("Shell.Application")',
    `shell.ShellExecute "cmd.exe", "/c ""${escapedCmd}""", "${workDir}", "runas", 0`,
  ].join("\r\n");

  fs.writeFileSync(vbsPath, vbs, "utf8");

  return new Promise((resolve, reject) => {
    execFile("wscript.exe", ["//Nologo", vbsPath], { windowsHide: true }, () => {
      // wscript returns immediately after launching UAC — poll for completion below.
    });

    const started = Date.now();
    const poll = setInterval(() => {
      if (exitFile && fs.existsSync(exitFile)) {
        clearInterval(poll);
        try {
          fs.unlinkSync(vbsPath);
        } catch {
          // ignore
        }
        const raw = fs.readFileSync(exitFile, "utf8").trim();
        try {
          fs.unlinkSync(exitFile);
        } catch {
          // ignore
        }
        const code = parseInt(raw, 10);
        if (Number.isNaN(code)) {
          reject(
            Object.assign(new Error("Elevated install did not report an exit code."), { code: 1 })
          );
          return;
        }
        if (!allowedExitCodes.includes(code)) {
          reject(
            Object.assign(new Error(`Elevated install failed with exit code ${code}.`), { code })
          );
          return;
        }
        resolve(code);
        return;
      }

      if (Date.now() - started > timeoutMs) {
        clearInterval(poll);
        try {
          fs.unlinkSync(vbsPath);
        } catch {
          // ignore
        }
        reject(
          Object.assign(
            new Error("Installation timed out or the Windows UAC prompt was cancelled."),
            { code: UAC_CANCELLED_EXIT_CODE }
          )
        );
      }
    }, 400);
  });
}

function launchElevatedVisible(exePath, cwd) {
  const vbsPath = path.join(app.getPath("temp"), `inspiretech-vb-${Date.now()}.vbs`);
  const workDir = (cwd || path.dirname(exePath)).replace(/\\/g, "\\\\");
  const escapedExe = exePath.replace(/"/g, '""');
  const vbs = [
    'Set shell = CreateObject("Shell.Application")',
    `shell.ShellExecute "${escapedExe}", "", "${workDir}", "runas", 1`,
  ].join("\r\n");
  fs.writeFileSync(vbsPath, vbs, "utf8");

  return new Promise((resolve, reject) => {
    execFile("wscript.exe", ["//Nologo", vbsPath], { windowsHide: true }, (err) => {
      try {
        fs.unlinkSync(vbsPath);
      } catch {
        // ignore
      }
      if (err) reject(err);
      else resolve();
    });
  });
}

function runElevated(command, args = [], cwd, options = {}) {
  const { allowedExitCodes = [0] } = options;
  const exitFile = path.join(app.getPath("temp"), `inspiretech-exit-${Date.now()}.txt`);
  try {
    fs.unlinkSync(exitFile);
  } catch {
    // ignore
  }
  const quotedArgs = args.map((arg) => `"${String(arg).replace(/"/g, '""')}"`).join(" ");
  const cmdLine = `"${command.replace(/"/g, '""')}"${quotedArgs ? ` ${quotedArgs}` : ""} & echo %ERRORLEVEL%> "${exitFile}"`;
  return runElevatedViaVbs(cmdLine, cwd, { ...options, allowedExitCodes, exitFile });
}

function getUninstallUnityCaptureBat() {
  const bundled = path.join(getUnityCaptureInstallDir() || "", "UninstallUnityCapture.bat");
  if (bundled && fs.existsSync(bundled)) return bundled;
  const template = path.join(__dirname, "scripts", "templates", "UninstallUnityCapture.bat");
  if (fs.existsSync(template)) return template;
  return null;
}

async function uninstallVirtualCamera(bundleDir) {
  const uninstallTemplate = getUninstallUnityCaptureBat();
  if (!uninstallTemplate) return;

  const uninstallBat = path.join(app.getPath("temp"), "inspiretech-uninstall-camera.bat");
  copyFileWithoutMotw(uninstallTemplate, uninstallBat);

  const exitFile = path.join(app.getPath("temp"), "inspiretech-uninstall-exit.txt");
  try {
    fs.unlinkSync(exitFile);
  } catch {
    // ignore
  }

  const cmdLine = `set INSPIRETECH_BUNDLE=${bundleDir.replace(/"/g, '""')}&& set INSPIRETECH_EXITFILE=${exitFile.replace(/"/g, '""')}&& "${uninstallBat.replace(/"/g, '""')}"`;

  try {
    await runElevatedViaVbs(cmdLine, app.getPath("temp"), { exitFile, allowedExitCodes: [0] });
  } catch {
    // Best effort — install will unregister again before registering.
  } finally {
    try {
      fs.unlinkSync(uninstallBat);
    } catch {
      // ignore
    }
    try {
      fs.unlinkSync(exitFile);
    } catch {
      // ignore
    }
  }
  await sleep(800);
}

function getPromoteUnityCaptureBat() {
  const bundled = path.join(getUnityCaptureInstallDir() || "", "PromoteUnityCapture.bat");
  if (bundled && fs.existsSync(bundled)) return bundled;
  const template = path.join(__dirname, "scripts", "templates", "PromoteUnityCapture.bat");
  if (fs.existsSync(template)) return template;
  return null;
}

async function prepareUnityCaptureStaging() {
  const bundleDir = getUnityCaptureInstallDir();
  if (!bundleDir) {
    throw new Error(
      "Unity Capture driver files are missing from this build. Re-run npm run prepare:drivers."
    );
  }

  releaseCameraDllLocks();
  await sleep(600);
  unblockDriverFiles(bundleDir);

  return { bundleDir };
}

async function installVirtualCamera(options = {}) {
  const { cleanReinstall = false } = options;
  const stepLabel = "InspireTech Camera (Unity Capture)";
  cleanupInstallTempFiles();

  const { bundleDir } = await prepareUnityCaptureStaging();

  if (cleanReinstall) {
    await uninstallVirtualCamera(bundleDir);
  }

  let unityInstalled = await isVirtualCameraInstalled();
  if (!cleanReinstall && unityInstalled) {
    try { await installMfVirtualCamera({ cleanReinstall: false }); } catch (e) { console.warn("[setup] MF camera install skipped:", e?.message || e); }
    return true;
  }

  if (!unityInstalled) {
    const manualBatPath = path.join(getStagedUnityCaptureDir(), "InstallInspireTech.bat");
    const promoteTemplate = getPromoteUnityCaptureBat();
    if (!promoteTemplate) {
      throw new Error("PromoteUnityCapture.bat is missing from this build.");
    }

    const promoteBat = path.join(app.getPath("temp"), "inspiretech-promote-camera.bat");
    copyFileWithoutMotw(promoteTemplate, promoteBat);

    const exitFile = path.join(app.getPath("temp"), "inspiretech-promote-exit.txt");
    try { fs.unlinkSync(exitFile); } catch {}

    const quotedArgs = [bundleDir, exitFile].map((arg) => '"' + String(arg).replace(/"/g, '""') + '"').join(" ");
    const cmdLine = '"' + promoteBat.replace(/"/g, '""') + '" ' + quotedArgs;

    try {
      await runElevatedViaVbs(cmdLine, app.getPath("temp"), { exitFile });
    } catch (error) {
      if (!(await isVirtualCameraInstalled())) {
        throw runElevatedError(error.code || 1, stepLabel, manualBatPath);
      }
    } finally {
      try { fs.unlinkSync(promoteBat); } catch {}
    }

    unityInstalled = await waitForDetection(isVirtualCameraInstalled, 12, 1000);
    if (!unityInstalled) {
      throw new Error(stepLabel + " was not detected after install. Close Chrome, reboot Windows, then double-click:\n" + manualBatPath);
    }
  }

  // Best-effort: MF virtual camera for WhatsApp Desktop / Windows 11 (no DirectShow).
  try {
    const mf = await installMfVirtualCamera({ cleanReinstall });
    if (mf?.warning) console.warn("[setup] MF camera warning:", mf.warning);
    if (mf?.skipped) console.log("[setup] MF camera skipped:", mf.reason);
  } catch (e) {
    console.warn("[setup] MF camera install failed (Unity Capture still installed):", e?.message || e);
  }
  return true;
}

async function prepareVbCableStaging() {
  const bundleDir = getVbCableBundleDir();
  if (!isVbCableBundleComplete(bundleDir)) {
    throw new Error(
      "VB-CABLE driver package is incomplete in this build (missing .inf files). " +
        "Extract the full VB-CABLE ZIP into aivideo-companion/resources/drivers/vb-cable/ before building, " +
        "or run npm run prepare:drivers. Download from https://vb-audio.com/Cable/"
    );
  }

  const stagingDir = path.join(app.getPath("temp"), "inspiretech-vb-cable");
  fs.rmSync(stagingDir, { recursive: true, force: true });
  copyDirRecursive(bundleDir, stagingDir);
  unblockPackageDir(stagingDir);

  const installer = getVbCableInstaller(stagingDir);
  if (!installer) {
    throw new Error("VB-CABLE installer missing after staging.");
  }

  return { stagingDir, installer };
}

async function installVirtualAudio(options = {}) {
  const { forceReinstall = false } = options;
  const stepLabel = "VB-Audio Virtual Cable";

  if (!forceReinstall && (await isVirtualAudioInstalled())) {
    return true;
  }

  const { stagingDir, installer } = await prepareVbCableStaging();
  const runOptions = { allowedExitCodes: VB_CABLE_SUCCESS_EXIT_CODES, timeoutMs: 180000 };

  let installed = false;
  try {
    try {
      await runElevated(installer, ["-i", "-h"], stagingDir, runOptions);
      installed = await waitForDetection(isVirtualAudioInstalled, 10, 1000);
    } catch {
      // Silent install often fails on fresh PCs — fall back to the official UI wizard.
    }

    if (!installed) {
      await launchElevatedVisible(installer, stagingDir);
      installed = await waitForDetection(isVirtualAudioInstalled, 120, 3000);
    }
  } catch (error) {
    throw runElevatedError(
      error.code || 1,
      stepLabel,
      `${installer}\nApprove UAC, complete the VB-CABLE wizard, then reboot if prompted.`
    );
  } finally {
    if (installed) {
      try {
        fs.rmSync(stagingDir, { recursive: true, force: true });
      } catch {
        // ignore cleanup failures
      }
    }
  }

  if (!installed) {
    throw new Error(
      `${stepLabel} was not detected after install. If the installer window is still open, finish it and reboot Windows. ` +
        `Manual install:\n${installer}`
    );
  }
  return true;
}

function isWindows11MfSupported() {
  const rel = String(process.getSystemVersion?.() || "");
  const m = rel.match(/(d+).(d+).(d+)/);
  if (!m) return process.platform === "win32";
  return Number(m[1]) === 10 && Number(m[3] || 0) >= 22000;
}

async function isMfVirtualCameraInstalled() {
  const clsid = "{3cad447d-f283-4af4-a3b2-6f5363309f52}";
  const out = await regQueryValue(`HKLM\SOFTWARE\Classes\CLSID\${clsid}\InprocServer32`);
  const dll = parseRegDefaultPath(out);
  return Boolean(dll && fs.existsSync(dll));
}

function execFileAsync(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    execFile(command, args, { windowsHide: true, ...options }, (error, stdout, stderr) => {
      if (error) { error.stdout = stdout; error.stderr = stderr; reject(error); return; }
      resolve({ stdout, stderr });
    });
  });
}

async function installMfVirtualCamera(options = {}) {
  const { cleanReinstall = false } = options;
  const supported = isWindows11MfSupported();
  const bundleDir = getMfCameraInstallDir();
  if (!supported || !bundleDir) {
    return { installed: false, skipped: true, reason: !supported ? "Windows 11 22H2+ required" : "MF camera bundle not included in this build" };
  }
  const srcDll = path.join(bundleDir, "InspireTechVCamSource.dll");
  const managerExe = path.join(bundleDir, "InspireTechVCamManager.exe");
  const installBat = path.join(bundleDir, "InstallMfCamera.bat");
  if (!fs.existsSync(srcDll) || !fs.existsSync(managerExe) || !fs.existsSync(installBat)) {
    return { installed: false, skipped: true, reason: "MF camera files incomplete" };
  }
  if (!cleanReinstall && (await isMfVirtualCameraInstalled())) {
    try { await execFileAsync(managerExe, ["register"], { timeout: 30000 }); } catch {}
    return { installed: true, skipped: false };
  }
  const staged = getStagedMfCameraDir();
  fs.mkdirSync(staged, { recursive: true });
  for (const name of fs.readdirSync(bundleDir)) {
    const from = path.join(bundleDir, name);
    const to = path.join(staged, name);
    try { copyFileWithoutMotw(from, to); } catch {}
  }
  // ensure promote bat
  const promoteTemplate = path.join(__dirname, "scripts", "templates", "PromoteMfCamera.bat");
  const promoteBat = path.join(staged, "PromoteMfCamera.bat");
  if (fs.existsSync(promoteTemplate)) copyFileWithoutMotw(promoteTemplate, promoteBat);
  if (!fs.existsSync(promoteBat)) throw new Error("PromoteMfCamera.bat missing from this build.");
  const exitFile = path.join(app.getPath("temp"), "inspiretech-mf-exit.txt");
  try { fs.unlinkSync(exitFile); } catch {}
  const quotedArgs = [staged, exitFile].map((a) => '"' + String(a).replace(/"/g, '""') + '"').join(" ");
  const cmdLine = '"' + promoteBat.replace(/"/g, '""') + '" ' + quotedArgs;
  try {
    await runElevatedViaVbs(cmdLine, staged, { exitFile, allowedExitCodes: [0] });
  } catch (error) {
    if (await isMfVirtualCameraInstalled()) return { installed: true, skipped: false, warning: String(error?.message || error) };
    throw new Error(`InspireTech Camera (MF / WhatsApp Desktop) failed: ${error?.message || error}`);
  }
  const ok = await waitForDetection(isMfVirtualCameraInstalled, 8, 800);
  return { installed: ok, skipped: false };
}

function missingDriverMessage(status) {
  const missing = [];
  if (!status.cameraInstalled) {
    missing.push(`${VIRTUAL_CAMERA_NAME} (virtual webcam)`);
  }
  if (status.vbCableBundled && !status.skipVirtualAudio && !status.audioInstalled) {
    missing.push("VB-Audio Virtual Cable");
  }
  if (missing.length === 0) return null;
  return `Still missing: ${missing.join(" and ")}. Approve the UAC prompt when installing, then try again.`;
}

async function getSetupStatus() {
  const [cameraInstalled, audioInstalled, mfCameraInstalled] = await Promise.all([
    isVirtualCameraInstalled(),
    isVirtualAudioInstalled(),
    isMfVirtualCameraInstalled().catch(() => false),
  ]);

  const state = readSetupState();
  const vbCableBundled = isVbCableBundleComplete();
  const unityCaptureBundled = Boolean(getUnityCaptureInstallDir());
  const mfCameraBundled = Boolean(getMfCameraInstallDir());
  const mfCameraSupported = isWindows11MfSupported();
  const skipVirtualAudio = Boolean(state.skipVirtualAudio);

  return {
    cameraInstalled,
    audioInstalled,
    mfCameraInstalled,
    mfCameraBundled,
    mfCameraSupported,
    setupComplete: Boolean(state.setupComplete),
    skipVirtualAudio,
    vbCableBundled,
    unityCaptureBundled,
    virtualCameraName: VIRTUAL_CAMERA_NAME,
    manualCameraInstallBat: path.join(getStagedUnityCaptureDir(), "InstallInspireTech.bat"),
    manualVbCableInstaller: getVbCableInstaller(getVbCableBundleDir()),
  };
}

async function needsFirstRunSetup() {
  const status = await getSetupStatus();
  const audioRequired = status.vbCableBundled && !status.skipVirtualAudio;
  const driversMissing =
    !status.cameraInstalled || (audioRequired && !status.audioInstalled);
  // Re-show the wizard if drivers are still missing, even when setupComplete
  // was set incorrectly or an earlier install was interrupted.
  return driversMissing;
}

function createSetupWindow() {
  const iconPath = path.join(__dirname, "build", "icon.png");
  const win = new BrowserWindow({
    width: 560,
    height: 520,
    resizable: false,
    maximizable: false,
    minimizable: true,
    autoHideMenuBar: true,
    title: "InspireTech Setup",
    backgroundColor: "#07080b",
    icon: fs.existsSync(iconPath) ? iconPath : undefined,
    webPreferences: {
      preload: path.join(__dirname, "setup", "setup-preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  win.loadFile(path.join(__dirname, "setup", "setup.html"));
  win.setMenuBarVisibility(false);
  return win;
}

function registerSetupIpc() {
  ipcMain.handle(`${SETUP_CHANNEL}:status`, async () => getSetupStatus());

  ipcMain.handle(`${SETUP_CHANNEL}:install-camera`, async (_event, options = {}) => {
    await installVirtualCamera({ cleanReinstall: Boolean(options.cleanReinstall) });
    return getSetupStatus();
  });

  ipcMain.handle(`${SETUP_CHANNEL}:install-audio`, async (_event, options = {}) => {
    const state = readSetupState();
    writeSetupState({ ...state, skipVirtualAudio: false });
    await installVirtualAudio({ forceReinstall: Boolean(options.forceReinstall) });
    return getSetupStatus();
  });

  ipcMain.handle(`${SETUP_CHANNEL}:install-all`, async (_event, options = {}) => {
    const state = readSetupState();
    const skipAudio = Boolean(options.skipAudio ?? state.skipVirtualAudio);
    const forceReinstall = Boolean(options.forceReinstall);
    resetSetupStateForInstall(skipAudio);
    cleanupInstallTempFiles();

    const before = await getSetupStatus();

    try {
      if (!before.cameraInstalled || forceReinstall) {
        await installVirtualCamera({ cleanReinstall: forceReinstall && before.cameraInstalled });
      }
      if (!skipAudio && before.vbCableBundled && (!before.audioInstalled || forceReinstall)) {
        try {
          await installVirtualAudio();
        } catch (audioError) {
          const afterCamera = await getSetupStatus();
          if (afterCamera.cameraInstalled) {
            throw new Error(
              `InspireTech Camera is installed. VB-CABLE failed: ${audioError.message || audioError}`
            );
          }
          throw audioError;
        }
      }

      const after = await getSetupStatus();
      const message = missingDriverMessage(after);
      if (message) {
        throw new Error(message);
      }
      return after;
    } catch (error) {
      writeSetupState({
        ...readSetupState(),
        setupComplete: false,
        lastInstallError: String(error.message || error),
        lastInstallFailedAt: new Date().toISOString(),
      });
      throw error;
    }
  });

  ipcMain.handle(`${SETUP_CHANNEL}:reset-for-install`, async (_event, options = {}) => {
    const state = readSetupState();
    const skipAudio = Boolean(options.skipAudio ?? state.skipVirtualAudio);
    resetSetupStateForInstall(skipAudio);
    cleanupInstallTempFiles();
    return getSetupStatus();
  });

  ipcMain.handle(`${SETUP_CHANNEL}:complete`, async () => {
    const status = await getSetupStatus();
    writeSetupState({
      setupComplete: true,
      completedAt: new Date().toISOString(),
      cameraInstalled: status.cameraInstalled,
      audioInstalled: status.audioInstalled,
      skipVirtualAudio: status.skipVirtualAudio,
    });
    return status;
  });

  ipcMain.handle(`${SETUP_CHANNEL}:set-skip-audio`, async (_event, skipAudio) => {
    const state = readSetupState();
    writeSetupState({ ...state, skipVirtualAudio: Boolean(skipAudio) });
    return getSetupStatus();
  });

  ipcMain.handle(`${SETUP_CHANNEL}:open-external`, async (_event, url) => {
    await shell.openExternal(url);
  });
}

function showSetupWizard() {
  return new Promise((resolve) => {
    const win = createSetupWindow();
    win.on("closed", () => resolve());
  });
}

module.exports = {
  registerSetupIpc,
  needsFirstRunSetup,
  showSetupWizard,
  getSetupStatus,
  readSetupState,
  writeSetupState,
  resetSetupStateForInstall,
  cleanupInstallTempFiles,
  isVirtualCameraInstalled,
  isVirtualAudioInstalled,
};
