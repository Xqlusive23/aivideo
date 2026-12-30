import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT_DIR = path.dirname(fileURLToPath(import.meta.url));
const SIDECAR_PORT = Number(process.env.TELEGRAM_SIDECAR_PORT || 3003);
const SIDECAR_BASE = (process.env.TELEGRAM_SIDECAR_URL || `http://127.0.0.1:${SIDECAR_PORT}`).replace(/\/$/, "");
const SIDECAR_KEY = process.env.TELEGRAM_SIDECAR_KEY || "";

let spawnPromise = null;
let sidecarChild = null;
let lastHealthOkAt = 0;

async function healthOk() {
  try {
    const r = await fetch(`${SIDECAR_BASE}/internal/health`, { signal: AbortSignal.timeout(2000) });
    return r.ok;
  } catch {
    return false;
  }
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
    const isWin = process.platform === "win32";
    const pythonBin = path.join(ROOT_DIR, ".venv-telegram", isWin ? "Scripts" : "bin", isWin ? "python.exe" : "python");
    if (!fs.existsSync(pythonBin)) {
      throw new Error("Telegram call runtime (.venv-telegram) is not installed.");
    }
    const ffmpegBin = path.join(ROOT_DIR, "tools", "ffmpeg-bin");
    const pathEnv = fs.existsSync(ffmpegBin)
      ? `${ffmpegBin}${path.delimiter}${process.env.PATH || ""}`
      : (process.env.PATH || "");
    const logPath = path.join(ROOT_DIR, "tg-sidecar.log");
    const logStream = fs.createWriteStream(logPath, { flags: "a" });

    sidecarChild = spawn(pythonBin, ["tg_sidecar.py"], {
      cwd: ROOT_DIR,
      env: {
        ...process.env,
        TELEGRAM_SIDECAR_PORT: String(SIDECAR_PORT),
        TELEGRAM_SIDECAR_PARENT_PID: String(process.pid),
        PATH: pathEnv,
      },
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    sidecarChild.stdout?.pipe(logStream);
    sidecarChild.stderr?.pipe(logStream);
    sidecarChild.on("exit", () => {
      sidecarChild = null;
      lastHealthOkAt = 0;
    });
    process.once("exit", () => {
      try { sidecarChild?.kill(); } catch {}
    });

    for (let i = 0; i < 60; i++) {
      await new Promise((r) => setTimeout(r, 500));
      if (await healthOk()) {
        lastHealthOkAt = Date.now();
        return;
      }
    }
    throw new Error("Telegram service did not start within 30 seconds. Check ledger-backend/tg-sidecar.log.");
  })().finally(() => {
    spawnPromise = null;
  });

  return spawnPromise;
}

export function registerTelegramRoutes(app, { requireToken }) {
  void ensureSidecar().catch((e) => console.warn("[telegram] Sidecar warmup failed:", e.message));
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
        return res.status(502).json({ error: "Telegram service returned an invalid response." });
      }
      return res.status(r.status).json(data);
    } catch (e) {
      const isTimeout = e?.name === "TimeoutError";
      const message = isTimeout
        ? "Telegram server took too long to respond. Please try again."
        : e?.message || "Could not reach the Telegram service.";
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
