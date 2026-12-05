// main.js — Electron main process for the InspireTech desktop app.
//
// Production build opens the live studio at inspirestream.xyz (see paths.js).
// Dev mode (INSPIRETECH_DEV=1) loads http://localhost:5173 instead.
//
// On first launch, a native setup wizard installs virtual camera (Unity Capture)
// and optional VB-CABLE before the main window opens. After sign-in, the web app
// can retry or finish driver setup via the preload bridge.

const { app, BrowserWindow, ipcMain, Menu } = require("electron");

// Keep capturing/pushing virtual-cam frames while the user is in Zoom/Telegram.
app.commandLine.appendSwitch("disable-renderer-backgrounding");
app.commandLine.appendSwitch("disable-background-timer-throttling");
app.commandLine.appendSwitch("disable-backgrounding-occluded-windows");
const fs = require("fs");
const path = require("path");
const {
  registerSetupIpc,
  needsFirstRunSetup,
  showSetupWizard,
  getSetupStatus,
} = require("./setup");
const {
  initUpdater,
  registerUpdaterIpc,
  setUpdateMainWindow,
  scheduleUpdateCheck,
} = require("./updater");
const { getAppUrl } = require("./paths");
const { startFeeder, configureFeeder, sendFrameToFeeder, stopFeeder } = require("./feeder");
const {
  startAudioFeeder,
  sendAudioToFeeder,
  stopAudioFeeder,
} = require("./audio-feeder");

let mainWindow;

function getWindowIcon() {
  const iconPath = path.join(__dirname, "build", "icon.png");
  return fs.existsSync(iconPath) ? iconPath : undefined;
}

function createMainWindow() {
  mainWindow = new BrowserWindow({
    width: 1400,
    height: 900,
    title: "InspireTech",
    backgroundColor: "#07080b",
    icon: getWindowIcon(),
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  });

  mainWindow.loadURL(getAppUrl());
  mainWindow.setMenuBarVisibility(false);
  setUpdateMainWindow(mainWindow);
  mainWindow.webContents.once("did-finish-load", () => {
    scheduleUpdateCheck(500);
  });

  mainWindow.on("close", () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send("inspiretech:force-teardown");
    }
  });

  mainWindow.on("closed", () => {
    setUpdateMainWindow(null);
    mainWindow = null;
  });
}

ipcMain.on("inspiretech:frame", (_event, arrayBuffer) => {
  sendFrameToFeeder(Buffer.from(arrayBuffer));
});

ipcMain.handle("inspiretech:feeder:configure", (_event, { width, height, fps } = {}) => {
  return configureFeeder(width, height, fps);
});

ipcMain.handle("inspiretech:feeder:start", async () => {
  const status = await getSetupStatus();
  if (!status.cameraInstalled) {
    return false;
  }
  return startFeeder();
});

ipcMain.on("inspiretech:audio-start", (_event, sampleRate) => {
  startAudioFeeder(Number(sampleRate) || 48000);
});

ipcMain.on("inspiretech:audio-chunk", (_event, arrayBuffer) => {
  sendAudioToFeeder(Buffer.from(arrayBuffer));
});

ipcMain.on("inspiretech:audio-stop", () => {
  stopAudioFeeder();
});

async function launchApp() {
  Menu.setApplicationMenu(null);
  initUpdater();
  registerUpdaterIpc();
  registerSetupIpc();

  if (await needsFirstRunSetup()) {
    await showSetupWizard();
  }

  createMainWindow();

  const status = await getSetupStatus();
  if (status.cameraInstalled) {
    startFeeder();
  }

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createMainWindow();
    }
  });
}

app.whenReady().then(launchApp);

// Broken virtual-cam / audio feeder pipes must never show a fatal Electron dialog.
process.on("uncaughtException", (err) => {
  const message = String(err?.message || err || "");
  const code = err?.code || "";
  if (
    code === "EOF" ||
    code === "EPIPE" ||
    code === "UNKNOWN" ||
    code === "ECONNRESET" ||
    /write (EOF|UNKNOWN|EPIPE)/i.test(message)
  ) {
    console.warn("[main] swallowed feeder pipe error:", message);
    return;
  }
  console.error("[main] uncaughtException:", err);
});

process.on("unhandledRejection", (reason) => {
  console.warn("[main] unhandledRejection:", reason);
});

app.on("window-all-closed", () => {
  stopAudioFeeder();
  stopFeeder();
  if (process.platform !== "darwin") app.quit();
});

app.on("before-quit", () => {
  stopAudioFeeder();
  stopFeeder();
});
