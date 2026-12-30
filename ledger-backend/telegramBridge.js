import { spawn, execFile } from "node:child_process";
import { promisify } from "node:util";
import crypto from "node:crypto";
import zlib from "node:zlib";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const runFile = promisify(execFile);
const ROOT_DIR = path.dirname(fileURLToPath(import.meta.url));
const IS_WIN = process.platform === "win32";
const SIDECAR_PORT = Number(process.env.TELEGRAM_SIDECAR_PORT || 3003);
const SIDECAR_BASE = (process.env.TELEGRAM_SIDECAR_URL || `http://127.0.0.1:${SIDECAR_PORT}`).replace(/\/$/, "");
// Sidecar auth must never be empty (empty key makes the sidecar reject everything).
// Generate a random per-process key when TELEGRAM_SIDECAR_KEY is not configured (e.g. Railway).
const SIDECAR_KEY = process.env.TELEGRAM_SIDECAR_KEY || crypto.randomBytes(24).toString("hex");

// Runtime dir lives on the persistent Volume (beside ledger.db / Railway volume mount)
// so Python venvs and ffmpeg never exhaust Railway's small ephemeral filesystem.
import { APP_RUNTIMES_DIR, getFreeMb, attachSafeLogStream } from "./runtimePaths.js";
const RUNTIME_BASE_DIR = process.env.TG_RUNTIME_DIR || (IS_WIN ? ROOT_DIR : APP_RUNTIMES_DIR);
const VENV_DIR = IS_WIN ? path.join(ROOT_DIR, ".venv-telegram") : path.join(RUNTIME_BASE_DIR, ".venv-telegram");
const STANDALONE_PY_DIR = path.join(RUNTIME_BASE_DIR, "python312");
const DEPS_MARKER = path.join(VENV_DIR, ".telegram-deps-ok");

const PY_RELEASE = "20261215";
const PY_VERSION = "3.12.16";
const PYTHON_PACKAGES = [
  "telethon==1.46.0",
  "py-tgcalls==3.0.1",
  "ntgcalls==3.0.7",
  "aiohttp==3.14.5",
  "pillow==13.0.0",
];
const FFMPEG_RELEASE = "b6.1.1";

let spawnPromise = null;
let runtimePromise = null;
let sidecarChild = null;
let lastHealthOkAt = 0;
let lastCallStatus = "";
let lastCallReason = "";
let lastTelegramError = "";
const callEvents = [];

function recordCallEvent(ev) {
  callEvents.push({ t: new Date().toISOString().slice(11, 23), ...ev });
  if (callEvents.length > 24) callEvents.shift();
}

function sanitizeBridgeError(value) {
  return String(value || "")
    .replace(/\b\d{7,}\b/g, "<id>")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 240);
}

export function getTelegramDiagnostics() {
  return {
    telegramSidecar: getTelegramBridgeState(),
    telegramCallStatus: lastCallStatus,
    telegramCallReason: lastCallReason,
    telegramLastError: lastTelegramError,
    telegramCallEvents: callEvents.slice(-12),
  };
}

export async function getTelegramSidecarWsTarget() {
  await ensureSidecar();
  return {
    url: `${SIDECAR_BASE.replace(/^http/, "ws")}/internal/call-audio`,
    headers: { "X-TG-Sidecar-Key": SIDECAR_KEY },
  };
}

export function getTelegramBridgeState() {
  if (process.env.TELEGRAM_SIDECAR_URL) return "external";
  if (sidecarChild && sidecarChild.exitCode === null) {
    return lastHealthOkAt ? "ready" : "starting";
  }
  if (spawnPromise || runtimePromise) return "installing";
  if (lastHealthOkAt && Date.now() - lastHealthOkAt < 15000) return "ready";
  return "stopped";
}

async function healthOk() {
  try {
    const r = await fetch(`${SIDECAR_BASE}/internal/health`, { signal: AbortSignal.timeout(2000) });
    return r.ok;
  } catch {
    return false;
  }
}

async function downloadToBuffer(url, timeoutMs = 180000) {
  const res = await fetch(url, { redirect: "follow", signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) throw new Error(`Download failed (HTTP ${res.status}) from ${url}`);
  return Buffer.from(await res.arrayBuffer());
}

function archSlug() {
  return process.arch === "arm64" ? "arm64" : "x64";
}

async function verifyPythonImports(pythonBin) {
  try {
    await runFile(
      pythonBin,
      ["-c", "import aiohttp, PIL, telethon, ntgcalls, pytgcalls"],
      { timeout: 30000, env: { ...process.env } }
    );
    return true;
  } catch {
    return false;
  }
}

export async function ensureFfmpegBinary() {
  if (process.env.FFMPEG_BIN && fs.existsSync(process.env.FFMPEG_BIN)) {
    return process.env.FFMPEG_BIN;
  }
  const localBinDir = path.join(ROOT_DIR, "tools", "ffmpeg-bin");
  const localFfmpeg = path.join(localBinDir, IS_WIN ? "ffmpeg.exe" : "ffmpeg");
  if (fs.existsSync(localFfmpeg)) return localFfmpeg;

  // Always provision our verified static ffmpeg on Linux into bin/ffmpeg so that
  // bare "ffmpeg" on PATH resolves to it (MediaSource.SHELL needs a PATH-resolvable
  // bare name on Linux — absolute paths break ntgcalls' bp::shell().exe() lookup).
  const targetDir = path.join(RUNTIME_BASE_DIR, "bin");
  const targetPath = path.join(targetDir, IS_WIN ? "ffmpeg.exe" : "ffmpeg");
  if (!fs.existsSync(targetPath)) {
    fs.mkdirSync(targetDir, { recursive: true });
    const slug = `${IS_WIN ? "win32" : "linux"}-${archSlug()}`;
    const url = `https://github.com/eugeneware/ffmpeg-static/releases/download/${FFMPEG_RELEASE}/ffmpeg-${slug}.gz`;
    console.log("[telegram] Downloading static ffmpeg binary...");
    const gz = await downloadToBuffer(url, 180000);
    const raw = zlib.gunzipSync(gz);
    const tmp = `${targetPath}.tmp`;
    fs.writeFileSync(tmp, raw);
    if (!IS_WIN) fs.chmodSync(tmp, 0o755);
    fs.renameSync(tmp, targetPath);
  }
  if (!IS_WIN) {
    try { fs.chmodSync(targetPath, 0o755); } catch {}
  }
  return targetPath;
}

async function ensureLinuxTelegramRuntime() {
  fs.mkdirSync(RUNTIME_BASE_DIR, { recursive: true });
  const freeBefore = getFreeMb(RUNTIME_BASE_DIR);
  if (freeBefore >= 0 && freeBefore < 420) {
    throw new Error(`Disk budget guard stopped Telegram Python runtime install (${freeBefore}MB free). Free disk space to run Telegram locally.`);
  }
  const venvPython = path.join(VENV_DIR, "bin", "python");
  if (fs.existsSync(venvPython) && fs.existsSync(DEPS_MARKER) && (await verifyPythonImports(venvPython))) {
    return venvPython;
  }
  if (runtimePromise) return runtimePromise;

  runtimePromise = (async () => {
    fs.mkdirSync(RUNTIME_BASE_DIR, { recursive: true });
    const standalonePython = path.join(STANDALONE_PY_DIR, "bin", "python3");
    if (!fs.existsSync(standalonePython)) {
      const pyArch = archSlug() === "arm64" ? "aarch64" : "x86_64";
      const archiveName = `cpython-${PY_VERSION}+${PY_RELEASE}-${pyArch}-unknown-linux-gnu-install_only_stripped.tar.gz`;
      const url = `https://github.com/astral-sh/python-build-standalone/releases/download/${PY_RELEASE}/${archiveName}`;
      console.log(`[telegram] Downloading Python ${PY_VERSION} runtime...`);
      const tarball = path.join(RUNTIME_BASE_DIR, "python312.tar.gz");
      const data = await downloadToBuffer(url, 240000);
      fs.writeFileSync(tarball, data);
      fs.mkdirSync(STANDALONE_PY_DIR, { recursive: true });
      try {
        await runFile("tar", ["-xzf", tarball, "-C", STANDALONE_PY_DIR, "--strip-components=1"], { timeout: 120000 });
      } finally {
        try { fs.unlinkSync(tarball); } catch {}
      }
    }
    if (!fs.existsSync(standalonePython)) {
      throw new Error("Python 3.12 runtime did not unpack correctly on the server.");
    }

    if (!fs.existsSync(venvPython)) {
      console.log("[telegram] Creating Telegram Python virtual environment...");
      await runFile(standalonePython, ["-m", "venv", VENV_DIR], { timeout: 120000 });
    }

    if (!fs.existsSync(DEPS_MARKER) || !(await verifyPythonImports(venvPython))) {
      console.log("[telegram] Installing Telegram Python packages (first boot only, ~1-2 min)...");
      const pipRes = await runFile(
        venvPython,
        ["-m", "pip", "install", "--no-cache-dir", "--disable-pip-version-check", ...PYTHON_PACKAGES],
        { timeout: 480000, maxBuffer: 16 * 1024 * 1024 }
      );
      if (pipRes.stderr) {
        console.log(`[telegram] pip finished: ${String(pipRes.stderr).slice(-600)}`);
      }
      if (!(await verifyPythonImports(venvPython))) {
        throw new Error("Telegram Python packages installed but failed to import.");
      }
      fs.writeFileSync(DEPS_MARKER, new Date().toISOString());
    }
    console.log("[telegram] Python Telegram runtime is ready.");
    return venvPython;
  })().finally(() => {
    runtimePromise = null;
  });

  return runtimePromise;
}

async function ensureSidecar() {
  // Reuse a recent health check instead of probing on every frame/status request
  // (frame pushes arrive every ~66ms and used to trigger a health fetch each time).
  if (Date.now() - lastHealthOkAt < 15000) return;
  if (await healthOk()) {
    lastHealthOkAt = Date.now();
    return;
  }
  if (process.env.TELEGRAM_SIDECAR_URL) {
    throw new Error("External Telegram sidecar is not reachable.");
  }
  if (spawnPromise) return spawnPromise;

  spawnPromise = (async () => {
    let pythonBin;
    let ffmpegBinPath = "ffmpeg";
    const localFfmpegDir = path.join(ROOT_DIR, "tools", "ffmpeg-bin");
    if (IS_WIN) {
      pythonBin = path.join(VENV_DIR, "Scripts", "python.exe");
      if (!fs.existsSync(pythonBin)) {
        throw new Error("Telegram call runtime (.venv-telegram) is not installed locally.");
      }
      const localFfmpegExe = path.join(localFfmpegDir, "ffmpeg.exe");
      if (fs.existsSync(localFfmpegExe)) ffmpegBinPath = localFfmpegExe;
    } else {
      pythonBin = await ensureLinuxTelegramRuntime();
      ffmpegBinPath = await ensureFfmpegBinary();
    }

    const pathDirs = [];
    if (path.isAbsolute(ffmpegBinPath)) pathDirs.push(path.dirname(ffmpegBinPath));
    if (fs.existsSync(localFfmpegDir)) pathDirs.push(localFfmpegDir);
    const pathEnv = [...pathDirs, process.env.PATH || ""].filter(Boolean).join(path.delimiter);

    const logPath = path.join(ROOT_DIR, "tg-sidecar.log");
    const logStream = attachSafeLogStream(fs.createWriteStream(logPath, { flags: "a" }));
    const tailLines = [];
    const recordOutput = (chunk) => {
      for (const line of String(chunk).split(/\r?\n/)) {
        if (!line.trim()) continue;
        tailLines.push(line.slice(0, 300));
        if (tailLines.length > 40) tailLines.shift();
      }
    };

    sidecarChild = spawn(pythonBin, ["tg_sidecar.py"], {
      cwd: ROOT_DIR,
      env: {
        ...process.env,
        TELEGRAM_SIDECAR_KEY: SIDECAR_KEY,
        TELEGRAM_SIDECAR_PORT: String(SIDECAR_PORT),
        TELEGRAM_SIDECAR_PARENT_PID: String(process.pid),
        // Share the exact same SQLite DB (and volume) as server.js so sessions persist.
        TG_SIDECAR_DB: path.resolve(process.cwd(), process.env.DB_PATH || "ledger.db"),
        FFMPEG_BIN: ffmpegBinPath,
        PATH: pathEnv,
      },
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    sidecarChild.stdout?.on("data", recordOutput);
    sidecarChild.stderr?.on("data", recordOutput);
    sidecarChild.stdout?.pipe(logStream);
    sidecarChild.stderr?.pipe(logStream);
    sidecarChild.on("exit", (code) => {
      console.warn(`[telegram] Sidecar process exited (code ${code}).`);
      sidecarChild = null;
      lastHealthOkAt = 0;
    });
    process.once("exit", () => {
      try { sidecarChild?.kill(); } catch {}
    });

    for (let i = 0; i < 120; i++) {
      await new Promise((r) => setTimeout(r, 500));
      if (await healthOk()) {
        lastHealthOkAt = Date.now();
        return;
      }
    }
    const detail = tailLines.slice(-8).join(" | ");
    throw new Error(
      `Telegram service did not start within 60 seconds.${detail ? ` Last output: ${detail}` : " Check ledger-backend/tg-sidecar.log."}`
    );
  })().finally(() => {
    spawnPromise = null;
  });

  return spawnPromise;
}

export function registerTelegramRoutes(app, { requireToken }) {
  void ensureSidecar().catch((e) => console.warn("[telegram] Sidecar warmup failed:", e.message));
  const proxy = (subpath, method = "GET", timeoutMs = 45000) => async (req, res) => {
    if (subpath === "/call/end") {
      recordCallEvent({ ev: "client_end", reason: sanitizeBridgeError(req.body?.reason || "unspecified") });
    }
    if (subpath === "/call/start") {
      recordCallEvent({ ev: "start_request" });
    }
    try {
      await ensureSidecar();
      const url = new URL(`${SIDECAR_BASE}/internal${subpath}`);
      if (method === "GET" && req.query) {
        for (const [k, v] of Object.entries(req.query)) {
          if (v !== undefined && v !== null) url.searchParams.set(k, String(v));
        }
      }
      const r = await fetch(url, {
        method,
        headers: {
          "Content-Type": "application/json",
          "X-TG-Sidecar-Key": SIDECAR_KEY,
          "X-User-Token": String(req.token || ""),
        },
        body: method === "GET" ? undefined : JSON.stringify(req.body || {}),
        signal: AbortSignal.timeout(timeoutMs),
      });
      const text = await r.text();
      let data;
      try {
        data = JSON.parse(text);
      } catch {
        lastTelegramError = "Telegram service returned an invalid response.";
        return res.status(502).json({ error: "Telegram service returned an invalid response." });
      }
      if (subpath === "/call/status" && data?.call) {
        const st = String(data.call.status || "");
        const rs = sanitizeBridgeError(data.call.reason || "");
        const er = data.call.error ? sanitizeBridgeError(data.call.error) : "";
        const prev = callEvents[callEvents.length - 1];
        if (st !== lastCallStatus || rs !== lastCallReason || (er && prev?.error !== er)) {
          recordCallEvent({ ev: "status", status: st, ...(rs ? { reason: rs } : {}), ...(er ? { error: er } : {}) });
        }
        lastCallStatus = st;
        lastCallReason = rs;
        if (er) lastTelegramError = er;
      } else if (subpath === "/call/start" || subpath === "/call/end") {
        const st = String(data?.status || "");
        if (st) {
          lastCallStatus = st;
          recordCallEvent({ ev: subpath.slice(6) + "_result", status: st });
        }
        if (data?.error) {
          lastTelegramError = sanitizeBridgeError(`${subpath}: ${data.error}`);
          recordCallEvent({ ev: subpath.slice(6) + "_error", error: lastTelegramError });
        }
      } else if (!r.ok && r.status !== 401 && data?.error) {
        lastTelegramError = sanitizeBridgeError(`${subpath}: ${data.error}`);
      }
      return res.status(r.status).json(data);
    } catch (e) {
      const isTimeout = e?.name === "TimeoutError";
      const message = isTimeout
        ? "Telegram server took too long to respond. Please try again."
        : e?.message || "Could not reach the Telegram service.";
      lastTelegramError = sanitizeBridgeError(`${subpath}: ${message}`);
      recordCallEvent({ ev: "bridge_error", error: lastTelegramError });
      return res.status(isTimeout ? 504 : 502).json({ error: message });
    }
  };

  app.get("/api/telegram/status", requireToken, proxy("/status", "GET"));
  app.post("/api/telegram/send-code", requireToken, proxy("/send-code", "POST", 45000));
  app.post("/api/telegram/sign-in", requireToken, proxy("/sign-in", "POST", 60000));
  app.post("/api/telegram/logout", requireToken, proxy("/logout", "POST"));
  app.get("/api/telegram/chats", requireToken, proxy("/chats", "GET"));
  app.get("/api/telegram/contacts", requireToken, proxy("/chats", "GET"));
  app.get("/api/telegram/messages", requireToken, proxy("/messages", "GET"));
  app.post("/api/telegram/send-message", requireToken, proxy("/send-message", "POST"));
  app.post("/api/telegram/send-invite", requireToken, proxy("/send-invite", "POST"));
  app.post("/api/telegram/call/frame", requireToken, async (req, res) => {
    try {
      await ensureSidecar();
      const body = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      if (!body.length) return res.status(400).json({ error: "Empty frame." });
      const r = await fetch(`${SIDECAR_BASE}/internal/call/frame`, {
        method: "POST",
        headers: {
          "Content-Type": "application/octet-stream",
          "X-TG-Sidecar-Key": SIDECAR_KEY,
          "X-User-Token": String(req.token || ""),
        },
        body,
        signal: AbortSignal.timeout(8000),
      });
      const text = await r.text();
      try {
        return res.status(r.status).json(JSON.parse(text));
      } catch {
        return res.status(502).json({ error: "Invalid frame response." });
      }
    } catch (e) {
      return res.status(502).json({ error: e?.message || "Frame push failed." });
    }
  });
  app.post("/api/telegram/call/start", requireToken, proxy("/call/start", "POST", 45000));
  app.post("/api/telegram/call/end", requireToken, proxy("/call/end", "POST", 20000));
  app.get("/api/telegram/call/status", requireToken, proxy("/call/status", "GET"));
  app.get("/api/telegram/call/remote-frame", requireToken, async (req, res) => {
    try {
      await ensureSidecar();
      const r = await fetch(`${SIDECAR_BASE}/internal/remote-frame`, {
        method: "GET",
        headers: { "X-TG-Sidecar-Key": SIDECAR_KEY, "X-User-Token": String(req.token || "") },
        signal: AbortSignal.timeout(8000),
      });
      if (r.status === 204) return res.status(204).end();
      if (!r.ok) return res.status(r.status).json({ error: "Remote frame unavailable." });
      const buf = Buffer.from(await r.arrayBuffer());
      res.setHeader("Content-Type", "image/jpeg");
      res.setHeader("Cache-Control", "no-store");
      return res.status(200).send(buf);
    } catch (e) {
      return res.status(502).json({ error: e?.message || "Remote frame request failed." });
    }
  });
}
