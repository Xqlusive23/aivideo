// whatsappBridge.js — bridges Express /api/whatsapp/* routes to the isolated
// Node WhatsApp sidecar (Baileys + baileys-voip) running on loopback.
// Mirrors telegramBridge.js lifecycle patterns (cached health check, parent
// watchdog, shared ffmpeg static binary, volume-backed session data).

import { spawn, execFile } from "node:child_process";
import { promisify } from "node:util";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ensureFfmpegBinary } from "./telegramBridge.js";
import { APP_RUNTIMES_DIR, getFreeMb, attachSafeLogStream } from "./runtimePaths.js";

const runFile = promisify(execFile);
const ROOT_DIR = path.dirname(fileURLToPath(import.meta.url));
const WA_SOURCE_DIR = path.join(ROOT_DIR, "wa-runtime");
// On Windows reuse local pre-installed wa-runtime; on Linux install into /tmp (never beside DB).
const WA_RUNTIME_DIR = process.platform === "win32" ? WA_SOURCE_DIR : path.join(APP_RUNTIMES_DIR, "wa");
const SIDECAR_PORT = Number(process.env.WA_SIDECAR_PORT || 3004);
const SIDECAR_BASE = (process.env.WA_SIDECAR_URL || `http://127.0.0.1:${SIDECAR_PORT}`).replace(/\/$/, "");
const SIDECAR_KEY = process.env.WA_SIDECAR_KEY || crypto.randomBytes(24).toString("hex");

// Keep WhatsApp auth session keys beside the database (persisted on Railway volume when mounted).
const DB_ABS_PATH = path.resolve(process.cwd(), process.env.DB_PATH || "ledger.db");
const WA_DATA_DIR = process.env.WA_DATA_DIR || path.join(path.dirname(DB_ABS_PATH), "wa_sessions");

let sidecarChild = null;
let spawnPromise = null;
let npmInstallPromise = null;
let lastHealthOkAt = 0;
let lastWaError = "";
let lastWaCallDiag = null;

function sanitize(s) {
  return String(s || "").replace(/\b\d{7,}\b/g, "<id>").slice(0, 200);
}

export async function getWhatsAppSidecarWsTarget() {
  await ensureSidecar();
  return {
    url: `${SIDECAR_BASE.replace(/^http/, "ws")}/internal/call-audio`,
    headers: { "X-WA-Sidecar-Key": SIDECAR_KEY },
  };
}

export function getWhatsAppBridgeState() {
  if (process.env.WA_SIDECAR_URL) return "external";
  if (sidecarChild && sidecarChild.exitCode === null) {
    return lastHealthOkAt ? "ready" : "starting";
  }
  if (spawnPromise || npmInstallPromise) return "installing";
  if (lastHealthOkAt && Date.now() - lastHealthOkAt < 15000) return "ready";
  return "stopped";
}

export function getWhatsAppDiagnostics() {
  return { whatsappSidecar: getWhatsAppBridgeState(), whatsappLastError: lastWaError, whatsappCallDiag: lastWaCallDiag };
}

async function healthOk() {
  try {
    const r = await fetch(`${SIDECAR_BASE}/internal/health`, { signal: AbortSignal.timeout(2000) });
    return r.ok;
  } catch {
    return false;
  }
}

async function ensureWaDeps() {
  if (process.env.WA_SIDECAR_URL) return;
  fs.mkdirSync(WA_RUNTIME_DIR, { recursive: true });
  // Keep sidecar script and package manifests synced into the Volume runtime dir.
  for (const fname of ["package.json", "package-lock.json", "wa_sidecar.mjs"]) {
    const src = path.join(WA_SOURCE_DIR, fname);
    const dst = path.join(WA_RUNTIME_DIR, fname);
    if (fs.existsSync(src)) {
      if (!fs.existsSync(dst) || fs.readFileSync(src, "utf8") !== fs.readFileSync(dst, "utf8")) {
        fs.copyFileSync(src, dst);
      }
    }
  }

  const baileysDir = path.join(WA_RUNTIME_DIR, "node_modules", "baileys");
  const voipDir = path.join(WA_RUNTIME_DIR, "node_modules", "baileys-voip");
  const ndcDir = path.join(WA_RUNTIME_DIR, "node_modules", "node-datachannel");
  const lockMarker = path.join(WA_RUNTIME_DIR, "node_modules", ".deps-lock-match");
  const lockHash = crypto.createHash("sha256")
    .update(fs.readFileSync(path.join(WA_RUNTIME_DIR, "package.json"), "utf8"))
    .digest("hex").slice(0, 12);
  const markerOk = fs.existsSync(lockMarker) && fs.readFileSync(lockMarker, "utf8") === lockHash;

  if (baileysDir && fs.existsSync(baileysDir) && fs.existsSync(voipDir) && fs.existsSync(ndcDir) && markerOk) return;

  if (npmInstallPromise) return npmInstallPromise;
  npmInstallPromise = (async () => {
    const freeBefore = getFreeMb(WA_RUNTIME_DIR);
    if (freeBefore >= 0 && freeBefore < 300) {
      throw new Error(`Disk budget guard stopped WhatsApp runtime install (${freeBefore}MB free).`);
    }
    console.log("[whatsapp] Installing isolated WhatsApp runtime packages...");
    const npmCache = path.join(APP_RUNTIMES_DIR, ".npm-cache-wa");
    const args = ["install", "--no-audit", "--no-fund", "--omit=dev", "--cache", npmCache];
    const runNpm = async () => {
      try {
        if (process.platform === "win32") {
          await runFile("cmd.exe", ["/d", "/s", "/c", "npm", ...args], {
            cwd: WA_RUNTIME_DIR,
            timeout: 240000,
            maxBuffer: 8 * 1024 * 1024,
            env: { ...process.env },
          });
          return;
        }
        await runFile("npm", args, {
          cwd: WA_RUNTIME_DIR,
          timeout: 240000,
          maxBuffer: 8 * 1024 * 1024,
          env: { ...process.env },
        });
      } catch (err) {
        if (process.platform === "win32") {
          await runFile("cmd.exe", ["/c", `npm ${args.join(" ")}`], {
            cwd: WA_RUNTIME_DIR,
            timeout: 240000,
            maxBuffer: 8 * 1024 * 1024,
            env: { ...process.env },
          });
          return;
        }
        throw err;
      }
    };
    try {
      await runNpm();
    } finally {
      // Remove npm download tarball cache so it never consumes disk space after install.
      try { fs.rmSync(npmCache, { recursive: true, force: true }); } catch { /* ignore */ }
    }
    if (!fs.existsSync(baileysDir) || !fs.existsSync(voipDir)) {
      throw new Error("WhatsApp runtime packages did not install correctly.");
    }
    fs.writeFileSync(lockMarker, lockHash);
    console.log("[whatsapp] WhatsApp runtime packages installed.");
  })().finally(() => {
    npmInstallPromise = null;
  });

  return npmInstallPromise;
}

async function ensureSidecar() {
  if (Date.now() - lastHealthOkAt < 15000) return;
  if (await healthOk()) {
    lastHealthOkAt = Date.now();
    return;
  }
  if (process.env.WA_SIDECAR_URL) throw new Error("External WhatsApp sidecar is not reachable.");
  if (spawnPromise) return spawnPromise;

  spawnPromise = (async () => {
    await ensureWaDeps();
    const ffmpegBin = await ensureFfmpegBinary();
    fs.mkdirSync(WA_DATA_DIR, { recursive: true });

    const logPath = path.join(ROOT_DIR, "wa-sidecar.log");
    const logStream = attachSafeLogStream(fs.createWriteStream(logPath, { flags: "a" }));
    const tailLines = [];
    const recordOutput = (chunk) => {
      for (const line of String(chunk).split(/\r?\n/)) {
        if (!line.trim()) continue;
        tailLines.push(line.slice(0, 260));
        if (tailLines.length > 40) tailLines.shift();
      }
    };

    sidecarChild = spawn(process.execPath, [path.join(WA_RUNTIME_DIR, "wa_sidecar.mjs")], {
      cwd: WA_RUNTIME_DIR,
      env: {
        ...process.env,
        WA_SIDECAR_PORT: String(SIDECAR_PORT),
        WA_SIDECAR_KEY: SIDECAR_KEY,
        WA_SIDECAR_PARENT_PID: String(process.pid),
        WA_DATA_DIR,
        FFMPEG_BIN: ffmpegBin,
        FFMPEG_PATH: ffmpegBin,
      },
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    sidecarChild.stdout?.on("data", recordOutput);
    sidecarChild.stderr?.on("data", recordOutput);
    sidecarChild.stdout?.pipe(logStream);
    sidecarChild.stderr?.pipe(logStream);
    sidecarChild.on("exit", (code) => {
      console.warn(`[whatsapp] Sidecar exited (code ${code}).`);
      sidecarChild = null;
      lastHealthOkAt = 0;
    });
    process.once("exit", () => {
      try { sidecarChild?.kill(); } catch { /* ignore */ }
    });

    for (let i = 0; i < 90; i++) {
      await new Promise((r) => setTimeout(r, 500));
      if (await healthOk()) {
        lastHealthOkAt = Date.now();
        lastWaError = "";
        return;
      }
    }
    throw new Error(`WhatsApp service did not start in time. ${tailLines.slice(-5).join(" | ")}`.trim());
  })().finally(() => {
    spawnPromise = null;
  });

  return spawnPromise;
}

export function registerWhatsAppRoutes(app, { requireToken }) {
  void ensureSidecar().catch((e) => {
    lastWaError = sanitize(e?.message);
    console.warn("[whatsapp] Sidecar warmup failed:", e.message);
  });

  const proxy = (subpath, method = "GET", timeoutMs = 45000) => async (req, res) => {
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
          "X-WA-Sidecar-Key": SIDECAR_KEY,
          "X-User-Token": String(req.token || ""),
        },
        body: method === "GET" ? undefined : JSON.stringify(req.body || {}),
        signal: AbortSignal.timeout(timeoutMs),
      });
      const text = await r.text();
      let data;
      try { data = JSON.parse(text); } catch { data = null; }
      if (!data) {
        lastWaError = "Invalid WhatsApp service response.";
        return res.status(502).json({ error: "WhatsApp service returned an invalid response." });
      }
      if (subpath === "/call/status" && r.ok && data?.call) {
        const st = data.call.status || "";
        lastWaCallDiag = {
          status: st,
          reason: data.call.reason || "",
          by: data.call.by || "",
          message: data.call.message || "",
          mediaError: data.mediaError || "",
          framesReceived: Number(data.framesReceived || 0),
          framesIdrReceived: Number(data.diag?.framesIdrReceived || 0),
          videoPlayerState: data.diag?.videoPlayerState || "",
          videoStates: data.diag?.videoStates || null,
          sendingVideo: Boolean(data.diag?.sendingVideo),
          videoDropped: Number(data.diag?.videoDropped || 0),
          jpegFallback: Boolean(data.diag?.jpegFallback),
          mediaStats: data.diag?.mediaStats || "",
          updatedAt: Date.now(),
        };
      }
      if (!r.ok && r.status !== 401 && data?.error) {
        lastWaError = sanitize(`${subpath}: ${data.error}`);
      } else if (r.ok && subpath !== "/call/status") {
        lastWaError = "";
      }
      return res.status(r.status).json(data);
    } catch (e) {
      const isTimeout = e?.name === "TimeoutError";
      const message = isTimeout
        ? "WhatsApp server took too long to respond. Please try again."
        : e?.message || "Could not reach the WhatsApp service.";
      lastWaError = sanitize(`${subpath}: ${message}`);
      return res.status(isTimeout ? 504 : 502).json({ error: message });
    }
  };

  app.get("/api/whatsapp/status", requireToken, proxy("/status", "GET"));
  app.post("/api/whatsapp/qr", requireToken, proxy("/qr", "POST", 20000));
  app.post("/api/whatsapp/pair-code", requireToken, proxy("/pair-code", "POST", 25000));
  app.post("/api/whatsapp/logout", requireToken, proxy("/logout", "POST", 20000));
  app.get("/api/whatsapp/chats", requireToken, proxy("/chats", "GET"));
  app.get("/api/whatsapp/messages", requireToken, proxy("/messages", "GET"));
  app.post("/api/whatsapp/send-message", requireToken, proxy("/send-message", "POST"));

  app.post("/api/whatsapp/call/start", requireToken, proxy("/call/start", "POST", 45000));
  app.post("/api/whatsapp/call/end", requireToken, proxy("/call/end", "POST", 20000));
  app.get("/api/whatsapp/call/status", requireToken, proxy("/call/status", "GET"));

  app.post("/api/whatsapp/call/frame", requireToken, async (req, res) => {
    try {
      await ensureSidecar();
      const body = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      if (!body.length) return res.status(400).json({ error: "Empty frame." });
      const r = await fetch(`${SIDECAR_BASE}/internal/call/frame`, {
        method: "POST",
        headers: {
          "Content-Type": String(req.headers["content-type"] || "application/octet-stream"),
          "X-WA-Sidecar-Key": SIDECAR_KEY,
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

  app.get("/api/whatsapp/call/remote-frame", requireToken, async (req, res) => {
    try {
      await ensureSidecar();
      const r = await fetch(`${SIDECAR_BASE}/internal/remote-frame`, {
        method: "GET",
        headers: { "X-WA-Sidecar-Key": SIDECAR_KEY, "X-User-Token": String(req.token || "") },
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
