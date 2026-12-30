// messengerBridge.js — bridges Express /api/messenger/* routes to the isolated
// Chromium Messenger sidecar (messenger.com) on loopback.
// Mirrors whatsappBridge.js lifecycle patterns: isolated runtime dir inside
// APP_RUNTIMES_DIR (/tmp/app-runtimes on Linux — never on the DB volume),
// lock-hash marker, parent watchdog, cached health checks, diagnostics.

import { spawn, execFile } from "node:child_process";
import { promisify } from "node:util";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { APP_RUNTIMES_DIR, getFreeMb, attachSafeLogStream } from "./runtimePaths.js";

const runFile = promisify(execFile);
const ROOT_DIR = path.dirname(fileURLToPath(import.meta.url));
const MSN_SOURCE_DIR = path.join(ROOT_DIR, "msn-runtime");
const MSN_RUNTIME_DIR = process.platform === "win32"
  ? MSN_SOURCE_DIR
  : path.join(APP_RUNTIMES_DIR, "msn");

const SIDECAR_PORT = Number(process.env.MSN_SIDECAR_PORT || 3005);
const SIDECAR_BASE = (process.env.MSN_SIDECAR_URL || `http://127.0.0.1:${SIDECAR_PORT}`).replace(/\/$/, "");
const SIDECAR_KEY = process.env.MSN_SIDECAR_KEY || crypto.randomBytes(24).toString("hex");

// Keep browser binaries & profiles in /tmp/app-runtimes (2TB ephemeral on Railway).
const PW_BROWSERS_DIR = process.env.PLAYWRIGHT_BROWSERS_PATH || path.join(APP_RUNTIMES_DIR, "pw-browsers");
const MSN_PROFILES_DIR = process.env.MSN_PROFILES_DIR || path.join(APP_RUNTIMES_DIR, "msn-profiles");

let sidecarChild = null;
let spawnPromise = null;
let depsPromise = null;
let lastHealthOkAt = 0;
let lastMsnError = "";
let depsInstallPromise = null;
let browserRepairPromise = null;

function sanitize(s) {
  return String(s || "")
    .replace(/password["'\s:=]+\S+/gi, "password=<redacted>")
    .slice(0, 300);
}

export async function getMessengerSidecarWsTarget() {
  await ensureSidecar();
  return {
    url: `${SIDECAR_BASE.replace(/^http/, "ws")}/internal/call-audio`,
    headers: { "X-Msn-Sidecar-Key": SIDECAR_KEY },
  };
}

export function getMessengerBridgeState() {
  if (process.env.MSN_SIDECAR_URL) return lastHealthOkAt ? "external" : "starting";
  if (sidecarChild && sidecarChild.exitCode === null) {
    return lastHealthOkAt ? "ready" : "starting";
  }
  if (spawnPromise || depsPromise) return "installing";
  if (lastHealthOkAt && Date.now() - lastHealthOkAt < 15000) return "ready";
  return "stopped";
}

export function getMessengerDiagnostics() {
  return {
    messengerSidecar: getMessengerBridgeState(),
    messengerChromiumReady: Boolean(hasSystemChrome() || hasPlaywrightChromium()),
    messengerLastError: lastMsnError,
  };
}

async function healthOk() {
  try {
    const r = await fetch(`${SIDECAR_BASE}/internal/health`, { signal: AbortSignal.timeout(2000) });
    return r.ok;
  } catch {
    return false;
  }
}

async function runNpmInDir(cwd, args, timeoutMs, extraEnv = {}) {
  const opts = {
    cwd,
    timeout: timeoutMs,
    maxBuffer: 16 * 1024 * 1024,
    env: { ...process.env, ...extraEnv },
  };
  // On Windows + Node 22/26, spawning npm.cmd directly without shell throws
  // EINVAL synchronously — always invoke cmd.exe explicitly inside try/catch.
  if (process.platform === "win32") {
    try {
      return await runFile("cmd.exe", ["/d", "/s", "/c", "npm", ...args], opts);
    } catch {
      return runFile("cmd.exe", ["/c", `npm ${args.join(" ")}`], opts);
    }
  }
  return runFile("npm", args, opts);
}

function hasSystemChrome() {
  if (process.env.MSN_CHROME_PATH || process.env.CHROME_PATH) return true;
  if (process.platform === "win32") {
    const local = process.env.LOCALAPPDATA || "";
    const candidates = [
      "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
      "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
      local ? path.join(local, "Google\\Chrome\\Application\\chrome.exe") : "",
      "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
      "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
    ].filter(Boolean);
    return candidates.some((p) => fs.existsSync(p));
  }
  return false;
}

function hasPlaywrightChromium() {
  try {
    if (!fs.existsSync(PW_BROWSERS_DIR)) return false;
    return fs.readdirSync(PW_BROWSERS_DIR).some((name) => name.startsWith("chromium-") || name.startsWith("chromium_headless_shell-"));
  } catch {
    return false;
  }
}

async function installChromiumBrowser() {
  const cliPath = path.join(MSN_RUNTIME_DIR, "node_modules", "playwright", "cli.js");
  if (!fs.existsSync(cliPath)) throw new Error("Playwright CLI missing after install.");
  const free = getFreeMb(APP_RUNTIMES_DIR);
  if (process.platform !== "win32" && free >= 0 && free < 1200) {
    throw new Error(`Not enough free ephemeral disk to install Chromium (${free}MB free).`);
  }
  fs.mkdirSync(PW_BROWSERS_DIR, { recursive: true });
  console.log(`[messenger] Installing Playwright Chromium into ${PW_BROWSERS_DIR}...`);
  await runFile(process.execPath, [cliPath, "install", "chromium"], {
    cwd: MSN_RUNTIME_DIR,
    timeout: 360000,
    maxBuffer: 16 * 1024 * 1024,
    env: { ...process.env, PLAYWRIGHT_BROWSERS_PATH: PW_BROWSERS_DIR },
  });
}

async function tryInstallLinuxBrowserDeps() {
  if (process.platform === "win32" || process.env.MSN_SIDECAR_URL) return false;
  if (depsInstallPromise) return depsInstallPromise;
  depsInstallPromise = (async () => {
    const cliPath = path.join(MSN_RUNTIME_DIR, "node_modules", "playwright", "cli.js");
    if (!fs.existsSync(cliPath) || !fs.existsSync("/usr/bin/apt-get")) return false;
    console.log("[messenger] Installing Chromium system libraries via Playwright install-deps (apt-get on root container fs)...");
    try {
      await runFile(process.execPath, [cliPath, "install-deps", "chromium"], {
        cwd: MSN_RUNTIME_DIR,
        timeout: 240000,
        maxBuffer: 16 * 1024 * 1024,
        env: { ...process.env, PLAYWRIGHT_BROWSERS_PATH: PW_BROWSERS_DIR, DEBIAN_FRONTEND: "noninteractive" },
      });
      console.log("[messenger] Chromium system libraries installed.");
      return true;
    } catch (e) {
      lastMsnError = sanitize(`Browser system deps install failed: ${e?.message || e}`);
      return false;
    }
  })().finally(() => {
    // Allow future attempts in a later request if this one failed (e.g. transient apt lock).
    setTimeout(() => { depsInstallPromise = null; }, 5000);
  });
  return depsInstallPromise;
}

async function repairMissingBrowserBinary() {
  if (browserRepairPromise) return browserRepairPromise;
  browserRepairPromise = installChromiumBrowser()
    .then(() => true)
    .catch((e) => {
      lastMsnError = sanitize(`Chromium binary install failed: ${e?.message || e}`);
      return false;
    })
    .finally(() => {
      browserRepairPromise = null;
    });
  return browserRepairPromise;
}

async function ensureMsnDeps() {
  if (process.env.MSN_SIDECAR_URL) return;
  fs.mkdirSync(MSN_RUNTIME_DIR, { recursive: true });
  for (const fname of ["package.json", "package-lock.json", "msn_sidecar.mjs"]) {
    const src = path.join(MSN_SOURCE_DIR, fname);
    const dst = path.join(MSN_RUNTIME_DIR, fname);
    if (fs.existsSync(src)) {
      if (!fs.existsSync(dst) || fs.readFileSync(src, "utf8") !== fs.readFileSync(dst, "utf8")) {
        fs.copyFileSync(src, dst);
      }
    }
  }

  const pwDir = path.join(MSN_RUNTIME_DIR, "node_modules", "playwright");
  const lockMarker = path.join(MSN_RUNTIME_DIR, "node_modules", ".deps-lock-match");
  const lockHash = crypto.createHash("sha256")
    .update(fs.readFileSync(path.join(MSN_RUNTIME_DIR, "package.json"), "utf8"))
    .digest("hex").slice(0, 12);
  const markerOk = fs.existsSync(lockMarker) && fs.readFileSync(lockMarker, "utf8") === lockHash;
  const pwOk = fs.existsSync(pwDir) && markerOk;

  const needBrowser = !hasSystemChrome() && !hasPlaywrightChromium();

  if (pwOk && !needBrowser) return;

  if (depsPromise) return depsPromise;
  depsPromise = (async () => {
    fs.mkdirSync(APP_RUNTIMES_DIR, { recursive: true });
    if (!pwOk) {
      const freeBefore = getFreeMb(MSN_RUNTIME_DIR);
      if (process.platform !== "win32" && freeBefore >= 0 && freeBefore < 300) {
        throw new Error(`Disk budget guard stopped Messenger runtime install (${freeBefore}MB free).`);
      }
      console.log("[messenger] Installing isolated Messenger Playwright runtime...");
      const npmCache = path.join(APP_RUNTIMES_DIR, ".npm-cache-msn");
      try {
        await runNpmInDir(
          MSN_RUNTIME_DIR,
          ["install", "--no-audit", "--no-fund", "--omit=dev", "--cache", npmCache],
          240000,
          // Never auto-download browsers into ~/.cache — control via PLAYWRIGHT_BROWSERS_PATH below.
          { PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD: "1", PLAYWRIGHT_BROWSERS_PATH: PW_BROWSERS_DIR }
        );
      } finally {
        try { fs.rmSync(npmCache, { recursive: true, force: true }); } catch { /* ignore */ }
      }
      if (!fs.existsSync(pwDir)) throw new Error("Messenger Playwright packages did not install correctly.");
      fs.writeFileSync(lockMarker, lockHash);
      console.log("[messenger] Playwright runtime packages installed.");
    }

    if (!hasSystemChrome() && !hasPlaywrightChromium()) {
      await installChromiumBrowser();
    }
  })().finally(() => {
    depsPromise = null;
  });

  return depsPromise;
}

async function ensureSidecar() {
  if (Date.now() - lastHealthOkAt < 15000) return;
  if (await healthOk()) {
    lastHealthOkAt = Date.now();
    return;
  }
  if (process.env.MSN_SIDECAR_URL) throw new Error("External Messenger sidecar is not reachable.");
  if (spawnPromise) return spawnPromise;

  spawnPromise = (async () => {
    await ensureMsnDeps();
    fs.mkdirSync(MSN_PROFILES_DIR, { recursive: true });

    const logPath = path.join(ROOT_DIR, "msn-sidecar.log");
    const logStream = attachSafeLogStream(fs.createWriteStream(logPath, { flags: "a" }));
    const tailLines = [];
    const recordOutput = (chunk) => {
      for (const line of String(chunk).split(/\r?\n/)) {
        if (!line.trim()) continue;
        tailLines.push(line.slice(0, 300));
        if (tailLines.length > 40) tailLines.shift();
      }
    };

    sidecarChild = spawn(process.execPath, [path.join(MSN_RUNTIME_DIR, "msn_sidecar.mjs")], {
      cwd: MSN_RUNTIME_DIR,
      env: {
        ...process.env,
        MSN_SIDECAR_PORT: String(SIDECAR_PORT),
        MSN_SIDECAR_KEY: SIDECAR_KEY,
        MSN_SIDECAR_PARENT_PID: String(process.pid),
        MSN_PROFILES_DIR,
        PLAYWRIGHT_BROWSERS_PATH: PW_BROWSERS_DIR,
        ...(process.env.MSN_CHROME_PATH ? { MSN_CHROME_PATH: process.env.MSN_CHROME_PATH } : {}),
      },
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    sidecarChild.stdout?.on("data", recordOutput);
    sidecarChild.stderr?.on("data", recordOutput);
    sidecarChild.stdout?.pipe(logStream);
    sidecarChild.stderr?.pipe(logStream);
    sidecarChild.on("exit", (code) => {
      console.warn(`[messenger] Sidecar exited (code ${code}).`);
      sidecarChild = null;
      lastHealthOkAt = 0;
    });
    process.once("exit", () => {
      try { sidecarChild?.kill(); } catch { /* ignore */ }
    });

    for (let i = 0; i < 60; i++) {
      await new Promise((r) => setTimeout(r, 500));
      if (await healthOk()) {
        lastHealthOkAt = Date.now();
        lastMsnError = "";
        return;
      }
      if (sidecarChild && sidecarChild.exitCode !== null && i > 4) break;
    }
    throw new Error(`Messenger service did not start in time. ${tailLines.slice(-5).join(" | ")}`.trim());
  })().finally(() => {
    spawnPromise = null;
  });

  return spawnPromise;
}

export function registerMessengerRoutes(app, { requireToken }) {
  void ensureSidecar().catch((e) => {
    lastMsnError = sanitize(e?.message);
    console.warn("[messenger] Sidecar warmup failed:", e.message);
  });

  const callSidecar = async (subpath, method, req, timeoutMs) => {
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
        "X-Msn-Sidecar-Key": SIDECAR_KEY,
        "X-User-Token": String(req.token || ""),
      },
      body: method === "GET" ? undefined : JSON.stringify(req.body || {}),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await r.text();
    let data = null;
    try { data = JSON.parse(text); } catch { data = null; }
    return { status: r.status, ok: r.ok, text, data };
  };

  const proxy = (subpath, method = "GET", timeoutMs = 60000) => async (req, res) => {
    try {
      await ensureSidecar();
      let out = await callSidecar(subpath, method, req, timeoutMs);

      if (!out.ok && out.data?.error) {
        const msgStr = String(out.data.error);
        // Self-heal missing Chromium shared libraries or missing browser executable
        // on Linux containers, then retry once transparently for the user.
        if (/shared libraries|Host system is missing dependencies|missing dependencies|cannot open shared object file|libnss3|libatk/i.test(msgStr)) {
          const repaired = await tryInstallLinuxBrowserDeps();
          if (repaired) {
            out = await callSidecar(subpath, method, req, timeoutMs);
          }
        } else if (/Executable doesn't exist/i.test(msgStr)) {
          const repaired = await repairMissingBrowserBinary();
          if (repaired) {
            out = await callSidecar(subpath, method, req, timeoutMs);
          }
        }
      }

      if (!out.data) {
        lastMsnError = "Invalid Messenger service response.";
        return res.status(502).json({ error: "Messenger service returned an invalid response." });
      }
      if (!out.ok && out.data.error) {
        lastMsnError = sanitize(`${subpath}: ${out.data.error}`);
      } else if (out.ok && subpath !== "/call/status") {
        lastMsnError = "";
      }
      return res.status(out.status).json(out.data);
    } catch (e) {
      const isTimeout = e?.name === "TimeoutError";
      const message = isTimeout
        ? "Messenger service took too long to respond. It may still be loading the browser — tap Refresh in a few seconds."
        : e?.message || "Could not reach the Messenger service.";
      lastMsnError = sanitize(`${subpath}: ${message}`);
      return res.status(isTimeout ? 504 : 502).json({ error: message });
    }
  };

  app.get("/api/messenger/status", requireToken, proxy("/status", "POST", 240000));
  app.post("/api/messenger/login", requireToken, proxy("/login", "POST", 70000));
  app.post("/api/messenger/login/2fa", requireToken, proxy("/login/2fa", "POST", 50000));
  app.post("/api/messenger/session/interact", requireToken, proxy("/session/interact", "POST", 30000));
  app.post("/api/messenger/logout", requireToken, proxy("/logout", "POST", 30000));
  app.get("/api/messenger/chats", requireToken, proxy("/chats", "GET", 60000));
  app.get("/api/messenger/messages", requireToken, proxy("/messages", "GET", 60000));
  app.post("/api/messenger/send-message", requireToken, proxy("/send-message", "POST", 50000));

  app.post("/api/messenger/call/start", requireToken, proxy("/call/start", "POST", 90000));
  app.post("/api/messenger/call/end", requireToken, proxy("/call/end", "POST", 20000));
  app.get("/api/messenger/call/status", requireToken, proxy("/call/status", "GET", 10000));

  app.post("/api/messenger/call/frame", requireToken, async (req, res) => {
    try {
      await ensureSidecar();
      const body = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      if (!body.length) return res.status(400).json({ error: "Empty frame." });
      const r = await fetch(`${SIDECAR_BASE}/internal/call/frame`, {
        method: "POST",
        headers: {
          "Content-Type": "application/octet-stream",
          "X-Msn-Sidecar-Key": SIDECAR_KEY,
          "X-User-Token": String(req.token || ""),
        },
        body,
        signal: AbortSignal.timeout(8000),
      });
      return res.status(r.status).json(await r.json().catch(() => ({ ok: r.ok })));
    } catch (e) {
      return res.status(502).json({ error: e?.message || "Frame push failed." });
    }
  });

  app.get("/api/messenger/call/remote-frame", requireToken, async (req, res) => {
    try {
      await ensureSidecar();
      const r = await fetch(`${SIDECAR_BASE}/internal/remote-frame`, {
        method: "GET",
        headers: { "X-Msn-Sidecar-Key": SIDECAR_KEY, "X-User-Token": String(req.token || "") },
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
