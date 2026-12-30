// msn_sidecar.mjs — isolated Messenger (messenger.com) native browser sidecar.
//
// Runs official messenger.com inside a real per-user Chromium profile via
// Playwright so users get:
//   - native Messenger account sign-in (email/password + 2FA + interactive
//     checkpoint screenshot where clicks/keys are forwarded to the real page),
//   - real Messenger chat threads & messages,
//   - real native Messenger video calls (clicking Messenger's own "Start video
//     call" button — NO guest link sent to the recipient) carrying our live
//     character stream injected through navigator.mediaDevices.getUserMedia.
//
// Security & lifecycle:
//   - binds 127.0.0.1 only, shared secret header X-Msn-Sidecar-Key required on
//     every /internal route except /internal/health and the feedKey-protected
//     character JPEG endpoint (which uses a random 32-hex feedKey, never the
//     raw user access token).
//   - browser profiles & caches live in MSN_PROFILES_DIR (ephemeral /tmp on
//     Linux — NEVER beside ledger.db on the DB volume).
//   - caps concurrent open Chromium contexts (MSN_MAX_SESSIONS, default 2),
//     evicts oldest idle non-call browser if full, closes idle non-call browsers
//     after MSN_IDLE_TIMEOUT_MS (15m) while keeping cookies on disk.

import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { chromium } from "playwright";
import { WebSocketServer, WebSocket } from "ws";

const PORT = Number(process.env.MSN_SIDECAR_PORT || 3005);
const SIDECAR_KEY = process.env.MSN_SIDECAR_KEY || "";
const PARENT_PID = Number(process.env.MSN_SIDECAR_PARENT_PID || 0);
const PROFILES_DIR = process.env.MSN_PROFILES_DIR || path.join(os.tmpdir(), "app-runtimes", "msn-profiles");
const MAX_SESSIONS = Math.max(1, Number(process.env.MSN_MAX_SESSIONS || 2));
const IDLE_TIMEOUT_MS = Math.max(120000, Number(process.env.MSN_IDLE_TIMEOUT_MS || 15 * 60 * 1000));
const HOME_URL = "https://www.messenger.com/";
const VIEWPORT = { width: 1280, height: 860 };

fs.mkdirSync(PROFILES_DIR, { recursive: true });

/** token hash -> session record */
const sessions = new Map();

function log(...args) {
  console.log(`[${new Date().toISOString()}] [msn-sidecar]`, ...args);
}

function json(res, status, obj, extraHeaders = {}) {
  const body = Buffer.from(JSON.stringify(obj));
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": body.length,
    "Cache-Control": "no-store",
    ...extraHeaders,
  });
  res.end(body);
}

function readBody(req, limitBytes = 4 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on("data", (c) => {
      total += c.length;
      if (total > limitBytes) {
        reject(new Error("Request body too large."));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

async function readJson(req, limitBytes = 2 * 1024 * 1024) {
  const raw = await readBody(req, limitBytes);
  if (!raw.length) return {};
  try {
    return JSON.parse(raw.toString("utf8"));
  } catch {
    throw new Error("Invalid JSON body.");
  }
}

function keyHash(userToken) {
  return crypto.createHash("sha256").update(String(userToken || "")).digest("hex").slice(0, 24);
}

function safeEqual(a, b) {
  const ba = Buffer.from(String(a || ""));
  const bb = Buffer.from(String(b || ""));
  return ba.length === bb.length && ba.length > 0 && crypto.timingSafeEqual(ba, bb);
}

function resolveChromeExecutable() {
  const explicit = process.env.MSN_CHROME_PATH || process.env.CHROME_PATH || "";
  if (explicit && fs.existsSync(explicit)) return explicit;
  if (process.platform === "win32") {
    const local = process.env.LOCALAPPDATA || "";
    const candidates = [
      "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
      "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
      local ? path.join(local, "Google\\Chrome\\Application\\chrome.exe") : "",
      "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
      "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
    ].filter(Boolean);
    for (const c of candidates) if (fs.existsSync(c)) return c;
  } else if (process.platform === "darwin") {
    const mac = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
    if (fs.existsSync(mac)) return mac;
  }
  // Falls back to Playwright-managed Chromium in PLAYWRIGHT_BROWSERS_PATH.
  return "";
}

function isCallLive(session) {
  const st = session.callState?.status;
  return st === "ringing" || st === "active" || st === "starting";
}

function getSession(userToken) {
  const key = keyHash(userToken);
  let session = sessions.get(key);
  if (!session) {
    session = {
      key,
      feedKey: crypto.randomBytes(16).toString("hex"),
      profileDir: path.join(PROFILES_DIR, key),
      context: null,
      page: null,
      cleanUa: "",
      userAgentMetadata: null,
      launching: null,
      lastActivityAt: Date.now(),
      phase: "booting",
      loggedIn: false,
      accountName: "",
      loginError: "",
      needs2fa: false,
      checkpoint: false,
      screenshotDataUrl: "",
      latestJpeg: null,
      lastRemoteJpeg: null,
      lastRemoteAt: 0,
      remoteBusy: false,
      statusScanAt: 0,
      statusScanBusy: false,
      chatCache: [],
      chatBusy: false,
      msgBusy: false,
      lastCallMethod: "",
      sawCallUi: false,
      missedCallUiPolls: 0,
      callState: {
        status: "idle",
        contactName: "",
        threadId: "",
        error: "",
        reason: "",
        startedAt: 0,
      },
      _lock: Promise.resolve(),
    };
    sessions.set(key, session);
  }
  return session;
}

// Per-session serial queue for DOM navigation/mutation actions.
function withLock(session, fn) {
  const run = () => {
    session.lastActivityAt = Date.now();
    return fn();
  };
  const next = session._lock.then(run, run);
  session._lock = next.then(() => undefined, () => undefined);
  return next;
}

function openBrowserCount() {
  let n = 0;
  for (const s of sessions.values()) if (s.context) n += 1;
  return n;
}

async function closeBrowser(session) {
  const ctx = session.context;
  session.context = null;
  session.page = null;
  if (ctx) {
    try { await Promise.race([ctx.close(), new Promise((r) => setTimeout(r, 5000))]); } catch { /* ignore */ }
  }
}

async function makeRoomForBrowser(session) {
  if (session.context || openBrowserCount() < MAX_SESSIONS) return;
  // Prefer evicting the oldest idle session not currently in a call.
  const candidates = [...sessions.values()]
    .filter((s) => s.key !== session.key && s.context && !isCallLive(s))
    .sort((a, b) => a.lastActivityAt - b.lastActivityAt);
  if (!candidates.length) {
    throw new Error(`All ${MAX_SESSIONS} Messenger browser slots are currently on active calls. Try again when one ends.`);
  }
  const victim = candidates[0];
  log(`evicting idle browser for session ${victim.key} to stay under MAX_SESSIONS=${MAX_SESSIONS}`);
  await closeBrowser(victim);
  victim.phase = "booting";
  victim.loggedIn = false;
}

// Self-contained init script injected into EVERY document on messenger.com.
// Overrides getUserMedia + enumerateDevices so Meta's native WebRTC stack
// captures our character canvas stream and a silent audio track (never the
// server's non-existent webcam/mic).
export function pageInitScript({ cleanUa, feedUrl }) {
  if (window.__msnInjected) return;
  window.__msnInjected = true;

  try {
    Object.defineProperty(navigator, "webdriver", { get: () => undefined, configurable: true });
    Object.defineProperty(navigator, "userAgent", { get: () => cleanUa, configurable: true });
    const major = (cleanUa.match(/Chrome\/(\d+)/) || [])[1] || "131";
    const brands = [
      { brand: "Not_A Brand", version: "8" },
      { brand: "Chromium", version: major },
      { brand: "Google Chrome", version: major },
    ];
    const uaData = {
      brands,
      mobile: false,
      platform: navigator.platform && navigator.platform.includes("Mac") ? "macOS" : (navigator.platform && navigator.platform.includes("Linux") ? "Linux" : "Windows"),
      getHighEntropyValues: (hints) => Promise.resolve({
        architecture: "x86",
        bitness: "64",
        brands,
        fullVersionList: brands.map((b) => ({ brand: b.brand, version: `${b.version}.0.0.0` })),
        mobile: false,
        model: "",
        platform: uaData.platform,
        platformVersion: "10.0.0",
        uaFullVersion: `${major}.0.0.0`,
      }),
      toJSON: () => ({ brands, mobile: false, platform: uaData.platform }),
    };
    try { Object.defineProperty(navigator, "userAgentData", { get: () => uaData, configurable: true }); } catch { /* ignore */ }
  } catch { /* ignore */ }
  try { if (!window.chrome) window.chrome = { runtime: {} }; } catch { /* ignore */ }

  const W = 540;
  const H = 960;
  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  canvas.setAttribute("data-msn-cam", "1");
  canvas.style.cssText = "position:fixed;left:-10000px;top:0;width:540px;height:960px;opacity:0.01;pointer-events:none;z-index:-1;";
  const ctx = canvas.getContext("2d", { alpha: false });

  const drawPlaceholder = () => {
    ctx.fillStyle = "#10141d";
    ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = "rgba(255,255,255,0.72)";
    ctx.font = "600 22px sans-serif";
    ctx.textAlign = "center";
    ctx.fillText("Preparing live character...", W / 2, H / 2 - 10);
    ctx.font = "15px sans-serif";
    ctx.fillStyle = "rgba(255,255,255,0.42)";
    ctx.fillText("InspireTech native feed", W / 2, H / 2 + 24);
  };
  drawPlaceholder();

  const attachCanvas = () => {
    if (document.documentElement && !canvas.isConnected) {
      try { document.documentElement.appendChild(canvas); } catch { /* ignore */ }
    }
  };
  attachCanvas();
  if (!canvas.isConnected && typeof MutationObserver !== "undefined") {
    const obs = new MutationObserver(() => {
      attachCanvas();
      if (canvas.isConnected) obs.disconnect();
    });
    if (document.documentElement) obs.observe(document.documentElement, { childList: true, subtree: true });
  }

  let canvasStream = canvas.captureStream(15);
  let videoTrack = canvasStream.getVideoTracks()[0];
  try { Object.defineProperty(videoTrack, "label", { get: () => "InspireTech Camera" }); } catch { /* ignore */ }

  const wrapTrack = (track, kind) => {
    if (!track) return;
    try {
      track.applyConstraints = () => Promise.resolve();
      track.getSettings = () => kind === "video"
        ? { width: W, height: H, frameRate: 15, aspectRatio: W / H, deviceId: "inspiretech-character-camera", groupId: "inspiretech", facingMode: "user", resizeMode: "none" }
        : { sampleRate: 48000, channelCount: 1, echoCancellation: true, deviceId: "inspiretech-microphone", groupId: "inspiretech" };
      if (kind === "video" && track.getCapabilities) {
        track.getCapabilities = () => ({
          width: { min: 160, max: 1920 },
          height: { min: 120, max: 1920 },
          frameRate: { min: 1, max: 30 },
          facingMode: ["user"],
          deviceId: ["inspiretech-character-camera"],
          groupId: ["inspiretech"],
        });
      }
    } catch { /* ignore */ }
  };
  wrapTrack(videoTrack, "video");

  // Silent real WebRTC audio track via Web Audio MediaStreamDestination.
  let audioTrack = null;
  try {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (AC) {
      const actx = new AC();
      window.__msnAudioCtx = actx;
      const dest = actx.createMediaStreamDestination();
      const silent = actx.createConstantSource();
      silent.offset.value = 0;
      silent.connect(dest);
      try { silent.start(); } catch { /* ignore */ }
      actx.resume?.().catch(() => {});
      audioTrack = dest.stream.getAudioTracks()[0] || null;
      window.__msnAudioDest = dest;

      // Two-way call audio: mic PCM pushed from our bridge arrives as 48kHz mono s16le
      // and is scheduled into `dest` (the MediaStreamDestination whose track Meta's
      // WebRTC stack captures as our microphone). No silent constant source needed.
      window.__msnMicSamples = [];
      window.__msnMicMuted = false;
      window.__msnCallAudioActive = false;
      window.__msnMicNextT = 0;
      window.__msnPushMicB64 = (b64) => {
        try {
          const bin = atob(b64);
          const arr = window.__msnMicSamples;
          for (let i = 0, j = 0; j + 1 < bin.length; i++, j += 2) {
            const v = (bin.charCodeAt(j) | (bin.charCodeAt(j + 1) << 8)) << 16 >> 16;
            arr.push(v);
          }
          if (arr.length > 9600) arr.splice(0, arr.length - 9600);
          actx.resume?.().catch(() => {});
        } catch { /* ignore */ }
      };
      setInterval(() => {
        try {
          const arr = window.__msnMicSamples;
          if (window.__msnMicMuted) { if (arr.length) arr.length = 0; return; }
          if (arr.length < 960) return;
          actx.resume?.().catch(() => {});
          const buf = actx.createBuffer(1, 960, 48000);
          const ch = buf.getChannelData(0);
          for (let i = 0; i < 960; i++) ch[i] = arr[i] / 32768;
          arr.splice(0, 960);
          const src = actx.createBufferSource();
          src.buffer = buf;
          src.connect(window.__msnAudioDest);
          const now = actx.currentTime;
          if (window.__msnMicNextT < now + 0.02 || window.__msnMicNextT > now + 0.25) window.__msnMicNextT = now + 0.03;
          src.start(window.__msnMicNextT);
          window.__msnMicNextT += 0.02;
        } catch { /* ignore */ }
      }, 20);

      // Remote recipient audio tap: attach a Web Audio tap to any non-local <audio>/<video>
      // srcObject carrying recipient audio tracks, converting to 48kHz mono s16le and
      // forwarding to Node via exposed binding (never echoing our own mic track back).
      let tapCtx = null;
      setInterval(() => {
        if (!window.__msnCallAudioActive) return;
        try {
          for (const el of document.querySelectorAll("audio, video")) {
            if (el.__msnRemoteTapped || !el.srcObject || !el.srcObject.getAudioTracks) continue;
            const tracks = el.srcObject.getAudioTracks();
            if (!tracks.length || tracks.some((t) => t === audioTrack || t.label === "InspireTech Microphone")) continue;
            el.__msnRemoteTapped = true;
            try {
              if (!tapCtx) tapCtx = new AC();
              tapCtx.resume?.().catch(() => {});
              const tsrc = tapCtx.createMediaStreamSource(el.srcObject);
              const proc = tapCtx.createScriptProcessor(1024, 1, 1);
              const gain = tapCtx.createGain();
              gain.gain.value = 0;
              let acc = [];
              proc.onaudioprocess = (ev) => {
                if (!window.__msnCallAudioActive) return;
                try {
                  const inp = ev.inputBuffer.getChannelData(0);
                  const ratio = (tapCtx.sampleRate || 48000) / 48000;
                  const outN = Math.floor(inp.length / ratio);
                  for (let k = 0; k < outN; k++) {
                    const idx = k * ratio;
                    const i0 = Math.floor(idx);
                    const frac = idx - i0;
                    const a = inp[i0] || 0;
                    const b = i0 + 1 < inp.length ? inp[i0 + 1] : a;
                    const f = a + (b - a) * frac;
                    acc.push(Math.max(-32768, Math.min(32767, Math.round(f * 32767))));
                  }
                  while (acc.length >= 960) {
                    const slice = acc.slice(0, 960);
                    acc = acc.slice(960);
                    const bytes = new Uint8Array(1920);
                    for (let q = 0; q < 960; q++) {
                      const v = slice[q];
                      bytes[q * 2] = v & 0xff;
                      bytes[q * 2 + 1] = (v >> 8) & 0xff;
                    }
                    let bin = "";
                    for (let q = 0; q < 1920; q++) bin += String.fromCharCode(bytes[q]);
                    if (typeof window.__msnSendRemoteB64 === "function") window.__msnSendRemoteB64(btoa(bin));
                  }
                } catch { /* ignore */ }
              };
              tsrc.connect(proc);
              proc.connect(gain);
              gain.connect(tapCtx.destination);
              window.__msnRemoteTaps = (window.__msnRemoteTaps || 0) + 1;
            } catch { /* ignore */ }
          }
        } catch { /* ignore */ }
      }, 1000);
    }
  } catch { /* ignore */ }
  if (audioTrack) {
    try { Object.defineProperty(audioTrack, "label", { get: () => "InspireTech Microphone" }); } catch { /* ignore */ }
    wrapTrack(audioTrack, "audio");
  }

  window.__msnVideoTrack = videoTrack;
  window.__msnAudioTrack = audioTrack;
  window.__msnFeedActive = false;
  window.__msnGumCount = 0;
  window.__msnLastGumAt = 0;
  window.__msnFramesDrawn = 0;

  const drawCover = (source, sw, sh) => {
    if (!sw || !sh) return;
    const scale = Math.max(W / sw, H / sh);
    const dw = sw * scale;
    const dh = sh * scale;
    const dx = (W - dw) / 2;
    const dy = (H - dh) / 2;
    ctx.drawImage(source, dx, dy, dw, dh);
  };

  let latestBitmap = null;

  window.__msnDrawJpegBase64 = (b64) => new Promise((resolve) => {
    try {
      const bin = atob(b64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      createImageBitmap(new Blob([bytes], { type: "image/jpeg" })).then((bmp) => {
        if (latestBitmap) { try { latestBitmap.close(); } catch { /* ignore */ } }
        latestBitmap = bmp;
        drawCover(latestBitmap, latestBitmap.width, latestBitmap.height);
        window.__msnFramesDrawn = (window.__msnFramesDrawn || 0) + 1;
        resolve(true);
      }).catch(() => resolve(false));
    } catch { resolve(false); }
  });

  // Fetch loop (~8fps) updates the cached bitmap from loopback JPEG endpoint.
  let fetching = false;
  window.__msnFetchTimer = setInterval(async () => {
    attachCanvas();
    if (!window.__msnFeedActive || fetching) return;
    fetching = true;
    try {
      const r = await fetch(feedUrl, { cache: "no-store", mode: "cors" });
      if (r.ok) {
        const buf = await r.arrayBuffer();
        if (buf && buf.byteLength > 100) {
          const bmp = await createImageBitmap(new Blob([buf], { type: "image/jpeg" }));
          if (latestBitmap) { try { latestBitmap.close(); } catch { /* ignore */ } }
          latestBitmap = bmp;
        }
      }
    } catch { /* transient loopback hiccup */ } finally {
      fetching = false;
    }
  }, 120);

  // Paint loop (~15fps): canvas.captureStream ONLY emits frames on canvas repaints,
  // so we continuously paint the latest bitmap even between frame fetches. This
  // prevents frozen/black tracks during brief transformation or network pauses.
  window.__msnPaintTimer = setInterval(() => {
    if (!window.__msnFeedActive) return;
    try {
      if (latestBitmap) {
        drawCover(latestBitmap, latestBitmap.width, latestBitmap.height);
      } else {
        drawPlaceholder();
      }
      window.__msnFramesDrawn = (window.__msnFramesDrawn || 0) + 1;
    } catch { /* ignore */ }
  }, 66);

  const fakeDevice = (kind, deviceId, label, groupId) => ({
    deviceId,
    groupId,
    kind,
    label,
    toJSON() { return { deviceId, groupId, kind, label }; },
  });

  const md = navigator.mediaDevices || {};
  try {
    Object.defineProperty(navigator, "mediaDevices", { value: md, configurable: true });
    md.getUserMedia = async (constraints = {}) => {
      window.__msnGumCount = (window.__msnGumCount || 0) + 1;
      window.__msnLastGumAt = Date.now();
      const tracks = [];
      if (constraints && constraints.video) {
        tracks.push(window.__msnVideoTrack || videoTrack);
      }
      if (constraints && constraints.audio && window.__msnAudioTrack) {
        tracks.push(window.__msnAudioTrack);
      }
      return new MediaStream(tracks);
    };
    md.enumerateDevices = async () => [
      fakeDevice("audioinput", "inspiretech-microphone", "InspireTech Microphone", "inspiretech"),
      fakeDevice("videoinput", "inspiretech-character-camera", "InspireTech Camera", "inspiretech"),
      fakeDevice("videoinput", "inspiretech-secondary-cam", "HD Webcam", "inspiretech-aux"),
      fakeDevice("audiooutput", "default", "Default - Speakers", "inspiretech"),
      fakeDevice("audiooutput", "inspiretech-speakers", "Speakers", "inspiretech"),
    ];
    if (md.getDisplayMedia) {
      md.getDisplayMedia = async () => new MediaStream(window.__msnVideoTrack ? [window.__msnVideoTrack] : []);
    }
  } catch { /* ignore */ }

  const legacyGum = (constraints, okCb, errCb) => {
    md.getUserMedia(constraints).then(okCb, (e) => errCb && errCb(e));
  };
  try {
    navigator.getUserMedia = legacyGum;
    navigator.webkitGetUserMedia = legacyGum;
  } catch { /* ignore */ }
}

async function applyCleanUaToPage(session, page) {
  try {
    const cdp = await session.context.newCDPSession(page);
    await cdp.send("Network.setUserAgentOverride", {
      userAgent: session.cleanUa,
      ...(session.userAgentMetadata ? { userAgentMetadata: session.userAgentMetadata } : {}),
    });
  } catch { /* non-fatal */ }
}

async function ensureBrowser(session) {
  session.lastActivityAt = Date.now();
  if (session.context && session.page && !session.page.isClosed()) {
    const alive = await Promise.race([
      session.page.evaluate(() => 1 + 1).catch(() => 0),
      new Promise((r) => setTimeout(() => r(0), 4000)),
    ]);
    if (alive === 2) return session.page;
  }

  if (session.launching) return session.launching;

  session.launching = (async () => {
    if (session.context) await closeBrowser(session);
    await makeRoomForBrowser(session);
    fs.mkdirSync(session.profileDir, { recursive: true });

    const exe = resolveChromeExecutable();
    const feedUrl = `http://127.0.0.1:${PORT}/internal/char-frame?fk=${session.feedKey}`;

    const context = await chromium.launchPersistentContext(session.profileDir, {
      ...(exe ? { executablePath: exe } : {}),
      headless: true,
      viewport: VIEWPORT,
      locale: "en-US",
      permissions: ["camera", "microphone"],
      ignoreDefaultArgs: ["--enable-automation"],
      args: [
        "--no-sandbox",
        "--disable-setuid-sandbox",
        "--disable-dev-shm-usage",
        "--autoplay-policy=no-user-gesture-required",
        "--use-fake-ui-for-media-stream",
        "--disable-blink-features=AutomationControlled",
        "--disable-features=AutomationControlled,CalculateNativeWinOcclusion",
        "--disable-background-timer-throttling",
        "--disable-backgrounding-occluded-windows",
        "--disable-renderer-backgrounding",
        "--disk-cache-size=8388608",
        "--media-cache-size=8388608",
        "--enable-unsafe-swiftshader",
      ],
      timeout: 90000,
    });

    session.context = context;
    context.on("close", () => {
      if (session.context === context) {
        session.context = null;
        session.page = null;
        session.loggedIn = false;
        session.phase = "booting";
      }
    });

    const existing = context.pages()[0] || (await context.newPage());
    const rawUa = await existing.evaluate(() => navigator.userAgent).catch(() => "");
    const cleanUa = (rawUa || "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36").replace("HeadlessChrome", "Chrome");
    const major = (cleanUa.match(/Chrome\/(\d+)/) || [])[1] || "131";
    session.cleanUa = cleanUa;
    session.userAgentMetadata = {
      brands: [
        { brand: "Not_A Brand", version: "8" },
        { brand: "Chromium", version: major },
        { brand: "Google Chrome", version: major },
      ],
      fullVersion: `${major}.0.0.0`,
      platform: process.platform === "win32" ? "Windows" : (process.platform === "darwin" ? "macOS" : "Linux"),
      platformVersion: "10.0.0",
      architecture: "x86",
      model: "",
      mobile: false,
    };

    await context.addInitScript(pageInitScript, { cleanUa, feedUrl });
  await context.exposeBinding("__msnSendRemoteB64", (_source, b64) => {
    try {
      const pcm = Buffer.from(String(b64 || ""), "base64");
      if (!pcm.length) return;
      const msg = Buffer.concat([Buffer.from([0x02]), pcm]);
      for (const ws of session.audioWsClients || []) {
        if (ws.readyState === WebSocket.OPEN) {
          try { ws.send(msg); } catch { /* ignore */ }
        }
      }
    } catch { /* ignore */ }
  });
    // Also apply to any already-open pages before their next navigation.
    for (const p of context.pages()) await applyCleanUaToPage(session, p);

    context.on("page", (p) => {
      void applyCleanUaToPage(session, p);
    });

    session.page = existing;
    if (!session.page || session.page.isClosed()) {
      session.page = await context.newPage();
      await applyCleanUaToPage(session, session.page);
    }
    return session.page;
  })().finally(() => {
    session.launching = null;
  });

  return session.launching;
}

async function safeGoto(page, url, opts = {}) {
  try {
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: 45000, ...opts });
  } catch (e) {
    const msg = e?.message || "";
    // Navigation interrupted by client-side redirect is common on messenger.com.
    if (!/ERR_ABORTED|interrupted by another navigation/i.test(msg)) throw e;
  }
}

async function openThread(session, threadId) {
  const page = session.page;
  if (!page || page.isClosed()) throw new Error("Messenger browser page is closed.");
  const cleanId = String(threadId || "").trim();
  if (!/^[\w-]{1,80}$/.test(cleanId)) throw new Error("Invalid thread ID.");
  const targetUrl = `https://www.messenger.com/t/${encodeURIComponent(cleanId)}/`;

  if (isCallLive(session)) {
    // Never reload/navigate while a native call is ongoing — that would hang up.
    return;
  }

  if (page.url().includes(`/t/${cleanId}`)) return;

  // 1) Prefer clicking the visible thread row link -> SPA navigation (no reload).
  let clicked = false;
  try {
    const hrefPart = `/t/${cleanId}`;
    const loc = page.locator(`a[href*="${hrefPart}"]`).first();
    if (await loc.isVisible({ timeout: 1200 }).catch(() => false)) {
      await loc.click({ timeout: 5000 });
      clicked = true;
    }
  } catch { /* fall back to goto */ }

  if (!clicked || !page.url().includes(`/t/${cleanId}`)) {
    await safeGoto(page, targetUrl);
  }
  await page.waitForTimeout(2500);
}

async function detectPageState(session, { screenshotOnChallenge = true } = {}) {
  const page = session.page;
  if (!page || page.isClosed()) throw new Error("Messenger page unavailable.");
  session.lastActivityAt = Date.now();

  const info = await Promise.race([
    page.evaluate(() => {
    const isVisible = (el) => {
      if (!el) return false;
      const r = el.getBoundingClientRect();
      return r.width > 40 && r.height > 14 && el.getClientRects().length > 0;
    };
    const bodyText = (document.body?.innerText || "").slice(0, 6000);
    const pwd = Array.from(document.querySelectorAll('input[type="password"]')).some(isVisible);
    const codeInput = Array.from(document.querySelectorAll('input[name="approvals_code"], input[autocomplete="one-time-code"], input[aria-label*="security code" i], input[aria-label*="6-digit" i]')).some(isVisible);
    const threadLinks = Array.from(document.querySelectorAll('a[href*="/t/"], a[href*="/messages/t/"]')).filter((a) => {
      const r = a.getBoundingClientRect();
      return r.width >= 120 && r.height >= 32;
    }).length;
    const hasChatsHeading = Array.from(document.querySelectorAll("h1, h2, span")).some((el) => {
      const t = (el.textContent || "").trim();
      return t === "Chats" && isVisible(el);
    });
    const checkpointText = /confirm this is you|confirm you.?re human|unusual activity|security check|help us confirm|approve from another device|check your notifications|enter security code|verify it.?s you|suspicious login|we detected unusual/i.test(bodyText);
    const twoFaText = /two-factor authentication|authentication app|enter the 6-digit code|6-digit code from/i.test(bodyText);

    let phase = "unknown";
    let checkpoint = false;
    let needs2fa = false;

    const looksLikeLoginPage = /Forgotten password|Forgot password/i.test(bodyText) && !threadLinks && !hasChatsHeading;
    if ((pwd || looksLikeLoginPage) && !checkpointText) {
      phase = "login";
    } else if (codeInput || twoFaText) {
      phase = "2fa";
      needs2fa = true;
      checkpoint = checkpointText;
    } else if (location.pathname.startsWith("/checkpoint/") || checkpointText) {
      phase = "checkpoint";
      checkpoint = true;
    } else if (threadLinks > 0 || hasChatsHeading || location.pathname.startsWith("/messages") || (location.hostname.endsWith("messenger.com") && location.pathname !== "/" && !bodyText.includes("Forgotten password"))) {
      phase = "connected";
    }

    // Extract visible login error banner text if on the login form.
    let loginError = "";
    if (phase === "login") {
      const alerts = Array.from(document.querySelectorAll('[role="alert"], div, span'));
      for (const el of alerts) {
        const t = (el.textContent || "").trim();
        if (!t || t.length > 180 || !isVisible(el)) continue;
        if (/password you entered is incorrect|incorrect password|wrong password|isn.?t connected to an account|invalid.*(email|phone)|try again later/i.test(t)) {
          loginError = t;
          break;
        }
      }
    }

    let accountName = "";
    if (phase === "connected") {
      const profLink = document.querySelector('a[href*="/profile.php"], a[aria-label*="profile" i]');
      if (profLink) accountName = (profLink.getAttribute("aria-label") || profLink.textContent || "").replace(/profile|photo/gi, "").trim().slice(0, 60);
    }

    return {
      url: location.href,
      phase,
      checkpoint,
      needs2fa,
      threadLinks,
      accountName,
      loginError,
    };
  }).catch((e) => ({ phase: "unknown", error: e?.message || "", checkpoint: false, needs2fa: false, threadLinks: 0, accountName: "", loginError: "" })),
    new Promise((r) => setTimeout(() => r({ phase: "unknown", checkpoint: false, needs2fa: false, threadLinks: 0, accountName: "", loginError: "" }), 10000)),
  ]);

  session.phase = info.phase;
  session.loggedIn = info.phase === "connected";
  session.needs2fa = Boolean(info.needs2fa);
  session.checkpoint = Boolean(info.checkpoint);
  if (info.accountName) session.accountName = info.accountName;
  if (info.loginError) session.loginError = info.loginError;

  if (screenshotOnChallenge && (session.checkpoint || session.needs2fa)) {
    try {
      const shot = await page.screenshot({ type: "jpeg", quality: 55 });
      session.screenshotDataUrl = `data:image/jpeg;base64,${shot.toString("base64")}`;
    } catch { /* ignore */ }
  } else if (session.loggedIn) {
    session.screenshotDataUrl = "";
  }

  const gum = await page.evaluate(() => ({
    gumCount: window.__msnGumCount || 0,
    framesDrawn: window.__msnFramesDrawn || 0,
  })).catch(() => ({ gumCount: 0, framesDrawn: 0 }));

  return {
    ok: true,
    connected: session.loggedIn,
    phase: session.phase,
    accountName: session.accountName,
    needs2fa: session.needs2fa,
    checkpoint: session.checkpoint,
    screenshotDataUrl: (session.checkpoint || session.needs2fa) ? session.screenshotDataUrl : "",
    error: session.loginError || "",
    gumCount: gum.gumCount,
    framesDrawn: gum.framesDrawn,
  };
}

async function ensureLoggedInSession(session) {
  await ensureBrowser(session);
  let st = await detectPageState(session, { screenshotOnChallenge: false });
  const url = session.page.url();
  if (!st.connected && url.includes("messenger.com/login")) {
    st = await detectPageState(session, { screenshotOnChallenge: false });
  }
  if (!st.connected) {
    const err = new Error("Sign in to Messenger first before viewing chats or calling.");
    err.statusCode = 401;
    err.needsLogin = true;
    throw err;
  }
  return st;
}

async function inspectCallUi(session) {
  const page = session.page;
  if (!page || page.isClosed()) return { inCall: false, hasEndButton: false, remoteVideos: 0 };
  return page.evaluate(() => {
    const vis = (el) => {
      const r = el.getBoundingClientRect();
      return r.width > 20 && r.height > 20 && el.getClientRects().length > 0;
    };
    const endCandidates = Array.from(document.querySelectorAll('[aria-label*="end call" i], [aria-label*="hang up" i], [aria-label="End call" i], [aria-label="End" i]'));
    const hasEndButton = endCandidates.some(vis);

    let remoteVideos = 0;
    for (const v of document.querySelectorAll("video")) {
      if (!vis(v) && v.readyState < 2) continue;
      if (!v.srcObject) continue;
      const tracks = v.srcObject.getVideoTracks ? v.srcObject.getVideoTracks() : [];
      if (tracks.some((t) => t === window.__msnVideoTrack || t.label === "InspireTech Camera")) continue;
      if (v.videoWidth > 0 || v.readyState >= 2) remoteVideos += 1;
    }

    // Messenger renders the active call in a dialog or fixed overlay.
    let callOverlay = false;
    if (hasEndButton) callOverlay = true;
    if (!callOverlay && remoteVideos > 0) {
      const dialogs = Array.from(document.querySelectorAll('div[role="dialog"]'));
      callOverlay = dialogs.some((d) => vis(d) && d.querySelector("video"));
      if (!callOverlay) {
        // Full-screen call container check: any visible non-local video larger than thumbnail size.
        callOverlay = Array.from(document.querySelectorAll("video")).some((v) => {
          if (!v.srcObject) return false;
          const tracks = v.srcObject.getVideoTracks ? v.srcObject.getVideoTracks() : [];
          if (tracks.some((t) => t === window.__msnVideoTrack)) return false;
          const r = v.getBoundingClientRect();
          return r.width > 220 && r.height > 220;
        });
      }
    }
    return { inCall: hasEndButton || (remoteVideos > 0 && callOverlay), hasEndButton, remoteVideos };
  }).catch(() => ({ inCall: false, hasEndButton: false, remoteVideos: 0 }));
}

async function clickFirstVisible(page, selectors, timeoutMs = 5000) {
  for (const sel of selectors) {
    try {
      const loc = page.locator(sel);
      const count = Math.min(await loc.count(), 6);
      for (let i = 0; i < count; i++) {
        const item = loc.nth(i);
        if (await item.isVisible({ timeout: 600 }).catch(() => false)) {
          const ariaDisabled = await item.getAttribute("aria-disabled").catch(() => null);
          if (ariaDisabled === "true") continue;
          await item.click({ timeout: timeoutMs });
          return sel;
        }
      }
    } catch { /* try next selector */ }
  }
  return "";
}

async function getChats(session) {
  await ensureLoggedInSession(session);
  const page = session.page;

  // Ensure left rail threads are rendered (navigate home only if none on screen).
  const hasVisibleThreads = await page.evaluate(() => {
    return Array.from(document.querySelectorAll('a[href*="/t/"], a[href*="/messages/t/"]')).some((a) => {
      const r = a.getBoundingClientRect();
      return r.width >= 120 && r.height >= 32;
    });
  }).catch(() => false);

  if (!hasVisibleThreads && !isCallLive(session)) {
    await safeGoto(page, HOME_URL);
    await page.waitForTimeout(3000);
  }

  const rawChats = await page.evaluate(() => {
    const anchors = Array.from(document.querySelectorAll('a[href*="/t/"], a[href*="/messages/t/"]'));
    const seen = new Set();
    const out = [];
    for (const a of anchors) {
      const r = a.getBoundingClientRect();
      if (r.width < 120 || r.height < 32) continue;
      const href = a.getAttribute("href") || "";
      const m = href.match(/\/(?:messages\/)?t\/([^/?#]+)/);
      if (!m) continue;
      const id = decodeURIComponent(m[1]);
      if (!id || seen.has(id) || !/^[\w-]{1,80}$/.test(id)) continue;
      const lines = (a.innerText || "").split("\n").map((s) => s.trim()).filter(Boolean);
      if (!lines.length) continue;
      seen.add(id);
      const aria = a.getAttribute("aria-label") || "";
      const name = lines[0].slice(0, 100);
      const preview = lines.slice(1).join(" · ").slice(0, 140);
      out.push({
        id,
        name,
        preview,
        lastMessage: preview,
        lastOut: /^you:/i.test(preview),
        lastDate: Date.now(),
        unreadCount: /unread/i.test(aria) ? 1 : 0,
        url: `https://www.messenger.com/t/${encodeURIComponent(id)}/`,
      });
      if (out.length >= 50) break;
    }
    return out;
  }).catch(() => []);

  session.chatCache = rawChats;
  return { ok: true, chats: rawChats };
}

async function getMessages(session, threadId) {
  if (session.msgBusy) return { ok: true, messages: session._lastMessages || [] };
  session.msgBusy = true;
  try {
    await ensureLoggedInSession(session);
    const page = session.page;
    if (!isCallLive(session)) {
      await openThread(session, threadId);
    }

    const rows = await page.evaluate(() => {
      const out = [];
      const seen = new Set();
      const els = Array.from(document.querySelectorAll('div[dir="auto"], span[dir="auto"]'));
      const chatLeft = 340;
      const chatCenter = (chatLeft + window.innerWidth) / 2;
      for (const el of els) {
        const text = (el.textContent || "").trim();
        if (!text || text.length < 1 || text.length > 1500) continue;
        if (seen.has(text)) continue;
        const r = el.getBoundingClientRect();
        if (r.width < 12 || r.height < 12) continue;
        if (r.left < chatLeft || r.top < 80 || r.bottom > window.innerHeight - 75) continue;

        // Find closest bubble-sized ancestor with a distinct bubble background.
        let node = el;
        let bubble = null;
        for (let depth = 0; depth < 6 && node && node !== document.body; depth++) {
          const cs = getComputedStyle(node);
          const bg = cs.backgroundColor;
          const br = node.getBoundingClientRect();
          if (bg && bg !== "rgba(0, 0, 0, 0)" && bg !== "rgb(0, 0, 0)" && bg !== "rgb(24, 25, 26)" && bg !== "rgb(36, 37, 38)" && br.width < window.innerWidth * 0.65 && br.height < 260) {
            bubble = node;
            break;
          }
          node = node.parentElement;
        }
        if (!bubble) continue;
        const br = bubble.getBoundingClientRect();
        const cs = getComputedStyle(bubble);
        const isBlue = /rgb\(\s*0\s*,\s*132\s*,\s*255\s*\)/.test(cs.backgroundColor) || /rgb\(\s*0\s*,\s*1[23]\d\s*,\s*25\d\s*\)/.test(cs.backgroundColor);
        const bubbleCenter = br.left + br.width / 2;
        const isOut = isBlue || bubbleCenter > chatCenter;
        seen.add(text);
        out.push({ id: `${text.length}-${out.length}-${Math.abs(hashCode(text))}`, text, out: isOut, date: 0 });
      }
      return out.slice(-35);

      function hashCode(s) {
        let h = 0;
        for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
        return h;
      }
    }).catch(() => []);

    session._lastMessages = rows;
    return { ok: true, messages: rows };
  } finally {
    session.msgBusy = false;
  }
}

async function sendMessage(session, threadId, message) {
  await ensureLoggedInSession(session);
  const page = session.page;
  const text = String(message || "").trim().slice(0, 2000);
  if (!text) throw new Error("Message cannot be empty.");
  if (!isCallLive(session)) {
    await openThread(session, threadId);
  }

  const composerSel = 'div[contenteditable="true"][role="textbox"], [contenteditable="true"][data-lexical-editor="true"], div[aria-label*="message" i][contenteditable="true"]';
  const composers = page.locator(composerSel);
  const count = await composers.count();
  let target = null;
  for (let i = count - 1; i >= 0; i--) {
    const c = composers.nth(i);
    if (await c.isVisible({ timeout: 500 }).catch(() => false)) { target = c; break; }
  }
  if (!target) throw new Error("Messenger message composer was not found on this chat.");

  await target.click({ timeout: 5000 });
  await page.keyboard.press("Control+A").catch(() => {});
  await page.keyboard.insertText(text);
  await page.waitForTimeout(150);
  await page.keyboard.press("Enter");
  await page.waitForTimeout(900);
  return { ok: true };
}

async function startNativeCall(session, { threadId, contactName }) {
  await ensureLoggedInSession(session);
  if (isCallLive(session)) {
    return { ok: true, started: true, call: session.callState };
  }
  await openThread(session, threadId);

  // Turn on character canvas feeder BEFORE clicking call so getUserMedia
  // immediately returns a canvas stream that is already drawing frames.
  await session.page.evaluate(() => {
    window.__msnFeedActive = true;
    window.__msnCallAudioActive = true;
    window.__msnAudioCtx?.resume?.();
  }).catch(() => {});

  const callSelectors = [
    '[aria-label="Start video call" i]',
    '[aria-label="Video call" i]',
    'div[role="button"][aria-label*="video call" i]',
    'button[aria-label*="video call" i]',
    'a[role="button"][aria-label*="video call" i]',
    '[aria-label*="start video" i]',
    '[aria-label*="video" i][aria-label*="call" i]',
  ];

  let used = "";
  try {
    used = await clickFirstVisible(session.page, callSelectors, 4500);
    if (!used) {
      const byRole = session.page.getByRole("button", { name: /video call/i }).first();
      if (await byRole.isVisible({ timeout: 1500 }).catch(() => false)) {
        await byRole.click({ timeout: 4500 });
        used = "role=button[name=/video call/i]";
      }
    }
  } catch (e) {
    log("video call click error:", e?.message || e);
  }

  if (!used) {
    await session.page.evaluate(() => { window.__msnFeedActive = false; }).catch(() => {});
    let screenshotDataUrl = "";
    try {
      const shot = await session.page.screenshot({ type: "jpeg", quality: 55 });
      screenshotDataUrl = `data:image/jpeg;base64,${shot.toString("base64")}`;
    } catch { /* ignore */ }
    session.callState = { status: "error", contactName: contactName || "", threadId: threadId || "", error: "Messenger's native video call button was not available on this chat.", reason: "no_call_button", startedAt: 0 };
    const err = new Error(session.callState.error);
    err.statusCode = 409;
    err.screenshotDataUrl = screenshotDataUrl;
    throw err;
  }

  session.lastCallMethod = used;
  session.sawCallUi = false;
  session.missedCallUiPolls = 0;
  session.lastRemoteAt = 0;
  session.lastRemoteJpeg = null;
  session.statusScanAt = 0;
  session.callState = {
    status: "ringing",
    contactName: String(contactName || "Messenger contact").slice(0, 100),
    threadId: String(threadId || ""),
    error: "",
    reason: "",
    startedAt: Date.now(),
  };
  log(`native video call clicked via ${used} for thread ${threadId} (method=${used})`);
  await session.page.waitForTimeout(2500);
  return { ok: true, started: true, call: session.callState };
}

async function getCallStatus(session) {
  if (!isCallLive(session)) {
    return { ok: true, call: session.callState };
  }
  if (!session.statusScanBusy && Date.now() - session.statusScanAt > 1500) {
    session.statusScanBusy = true;
    session.statusScanAt = Date.now();
    try {
      const ui = await inspectCallUi(session);
      if (ui.inCall) {
        session.sawCallUi = true;
        session.missedCallUiPolls = 0;
        const ageMs = Date.now() - session.callState.startedAt;
        if (ui.remoteVideos > 0 || ageMs > 25000) {
          session.callState.status = "active";
        } else {
          session.callState.status = "ringing";
        }
      } else {
        session.missedCallUiPolls += 1;
        const ageMs = Date.now() - session.callState.startedAt;
        // Generous grace (~9s consecutive misses after seeing UI, 90s if never seen)
        // so React re-mounts or temporary remote video stalls never report a false drop.
        if ((session.sawCallUi && session.missedCallUiPolls >= 6) || (!session.sawCallUi && ageMs > 90000)) {
          session.callState.status = "ended";
          session.callState.reason = "call_window_closed";
          if (session.page && !session.page.isClosed()) {
            await session.page.evaluate(() => { window.__msnFeedActive = false; }).catch(() => {});
          }
        }
      }
    } finally {
      session.statusScanBusy = false;
    }
  }
  return { ok: true, call: session.callState };
}

async function getRemoteJpeg(session) {
  if (!isCallLive(session)) {
    return session.lastRemoteJpeg || null;
  }
  const now = Date.now();
  if (session.lastRemoteJpeg && now - session.lastRemoteAt < 220) {
    return session.lastRemoteJpeg;
  }
  if (session.remoteBusy || !session.page || session.page.isClosed()) return session.lastRemoteJpeg || null;

  session.remoteBusy = true;
  try {
    const dataUrl = await Promise.race([
      session.page.evaluate(() => {
        let best = null;
        let bestArea = 0;
        for (const v of document.querySelectorAll("video")) {
          if (!v.srcObject || v.readyState < 2) continue;
          const tracks = v.srcObject.getVideoTracks ? v.srcObject.getVideoTracks() : [];
          if (!tracks.length) continue;
          if (tracks.some((t) => t === window.__msnVideoTrack || t.label === "InspireTech Camera")) continue;
          const r = v.getBoundingClientRect();
          if (r.width < 60 || r.height < 60) continue;
          const area = r.width * r.height;
          if (area > bestArea) { bestArea = area; best = v; }
        }
        if (!best || !best.videoWidth) return "";
        const c = document.createElement("canvas");
        c.width = 360;
        c.height = 640;
        const ctx = c.getContext("2d", { alpha: false });
        ctx.fillStyle = "#10141d";
        ctx.fillRect(0, 0, c.width, c.height);
        const scale = Math.max(c.width / best.videoWidth, c.height / best.videoHeight);
        const dw = best.videoWidth * scale;
        const dh = best.videoHeight * scale;
        ctx.drawImage(best, (c.width - dw) / 2, (c.height - dh) / 2, dw, dh);
        return c.toDataURL("image/jpeg", 0.72);
      }),
      new Promise((resolve) => setTimeout(() => resolve(""), 2500)),
    ]);

    if (dataUrl && dataUrl.startsWith("data:image/jpeg;base64,")) {
      session.lastRemoteJpeg = Buffer.from(dataUrl.slice("data:image/jpeg;base64,".length), "base64");
      session.lastRemoteAt = Date.now();
    }
    return session.lastRemoteJpeg || null;
  } catch {
    return session.lastRemoteJpeg || null;
  } finally {
    session.remoteBusy = false;
  }
}

async function endNativeCall(session, reason = "user_end") {
  session.micPcmPending = Buffer.alloc(0);
  if (session.page && !session.page.isClosed()) {
    await session.page.evaluate(() => { window.__msnCallAudioActive = false; }).catch(() => {});
  }
  const wasLive = isCallLive(session);
  if (session.page && !session.page.isClosed()) {
    if (wasLive) {
      await clickFirstVisible(session.page, [
        '[aria-label="End call" i]',
        '[aria-label*="end call" i]',
        'div[role="button"][aria-label="End" i]',
      ], 2500).catch(() => "");
    }
    await session.page.evaluate(() => { window.__msnFeedActive = false; window.__msnCallAudioActive = false; }).catch(() => {});
  }
  session.callState = {
    ...session.callState,
    status: "ended",
    reason: reason || "user_end",
  };
  return { ok: true, call: session.callState };
}

async function logoutSession(session) {
  await endNativeCall(session, "logout");
  await closeBrowser(session);
  try { fs.rmSync(session.profileDir, { recursive: true, force: true }); } catch { /* files may unlock shortly */ }
  // Try one retry after a short delay (Windows profile file locks).
  setTimeout(() => { try { fs.rmSync(session.profileDir, { recursive: true, force: true }); } catch { /* ignore */ } }, 2000);
  session.loggedIn = false;
  session.phase = "login";
  session.accountName = "";
  session.loginError = "";
  session.needs2fa = false;
  session.checkpoint = false;
  session.screenshotDataUrl = "";
  session.latestJpeg = null;
  session.lastRemoteJpeg = null;
  session.chatCache = [];
  session._lastMessages = [];
  return { ok: true, connected: false };
}

// Idle browser reaper — frees Chromium RAM for inactive users while keeping cookies on disk.
setInterval(() => {
  const now = Date.now();
  for (const s of sessions.values()) {
    if (!s.context || isCallLive(s)) continue;
    if (now - s.lastActivityAt > IDLE_TIMEOUT_MS) {
      log(`closing idle browser for ${s.key} (idle > ${Math.round(IDLE_TIMEOUT_MS / 60000)}m)`);
      s.loggedIn = false;
      s.phase = "booting";
      void closeBrowser(s);
    }
  }
}, 30000).unref();

// Reap stale on-disk browser caches older than 7 days to keep /tmp tidy.
try {
  for (const name of fs.readdirSync(PROFILES_DIR)) {
    const p = path.join(PROFILES_DIR, name);
    try {
      const st = fs.statSync(p);
      if (Date.now() - st.mtimeMs > 7 * 24 * 3600 * 1000) {
        const inUse = [...sessions.values()].some((s) => s.profileDir === p && s.context);
        if (!inUse) fs.rmSync(p, { recursive: true, force: true });
      }
    } catch { /* ignore */ }
  }
} catch { /* ignore */ }

function authCheck(req, res) {
  if (!safeEqual(req.headers["x-msn-sidecar-key"], SIDECAR_KEY) || !SIDECAR_KEY) {
    json(res, 401, { error: "Invalid sidecar key." });
    return false;
  }
  return true;
}

const server = http.createServer(async (req, res) => {
  try {
    const urlObj = new URL(req.url || "/", `http://127.0.0.1:${PORT}`);
    const pathname = urlObj.pathname;

    if (pathname === "/internal/health" && req.method === "GET") {
      return json(res, 200, {
        ok: true,
        service: "messenger",
        openBrowsers: openBrowserCount(),
        maxSessions: MAX_SESSIONS,
        sessions: sessions.size,
      });
    }

    // Character JPEG feeder consumed by the page inside messenger.com.
    // Protected by per-session random feedKey (32 hex chars), never raw user token.
    if (pathname === "/internal/char-frame" && req.method === "GET") {
      const fk = urlObj.searchParams.get("fk") || "";
      let matched = null;
      for (const s of sessions.values()) {
        if (safeEqual(s.feedKey, fk)) { matched = s; break; }
      }
      if (!matched || !matched.latestJpeg || !matched.latestJpeg.length) {
        res.writeHead(204, { "Access-Control-Allow-Origin": "*" });
        res.end();
        return;
      }
      res.writeHead(200, {
        "Content-Type": "image/jpeg",
        "Content-Length": matched.latestJpeg.length,
        "Cache-Control": "no-store",
        "Access-Control-Allow-Origin": "*",
      });
      res.end(matched.latestJpeg);
      return;
    }

    if (!pathname.startsWith("/internal/")) return json(res, 404, { error: "Not found." });
    if (!authCheck(req, res)) return;

    const userToken = String(req.headers["x-user-token"] || "");
    if (!userToken) return json(res, 401, { error: "Missing user token." });
    const session = getSession(userToken);

    // Fast paths that never touch navigation:
    if (pathname === "/internal/call/frame" && req.method === "POST") {
      const raw = await readBody(req, 4 * 1024 * 1024);
      if (raw && raw.length > 0) {
        session.latestJpeg = raw;
        session.lastActivityAt = Date.now();
      }
      return json(res, 200, { ok: true });
    }

    if (pathname === "/internal/remote-frame" && req.method === "GET") {
      session.lastActivityAt = Date.now();
      const jpeg = await getRemoteJpeg(session);
      if (!jpeg || !jpeg.length) {
        res.writeHead(204, { "Cache-Control": "no-store" });
        res.end();
        return;
      }
      res.writeHead(200, { "Content-Type": "image/jpeg", "Content-Length": jpeg.length, "Cache-Control": "no-store" });
      res.end(jpeg);
      return;
    }

    if (pathname === "/internal/call/status" && req.method === "GET") {
      session.lastActivityAt = Date.now();
      const result = await getCallStatus(session);
      return json(res, 200, result);
    }

    if (pathname === "/internal/camera-selftest" && req.method === "POST") {
      const body = await readJson(req).catch(() => ({}));
      const out = await withLock(session, async () => {
        await ensureBrowser(session);
        const tp = await session.context.newPage();
        try {
          await tp.route("https://msn-selftest.local/", (route) => route.fulfill({
            status: 200,
            contentType: "text/html",
            body: "<!doctype html><html><body><p>selftest</p></body></html>",
          }));
          await tp.goto("https://msn-selftest.local/", { waitUntil: "domcontentloaded", timeout: 15000 });
          const result = await Promise.race([
            tp.evaluate(async ({ b64 }) => {
              window.__msnFeedActive = true;
              const v = await navigator.mediaDevices.getUserMedia({ video: { width: 540, height: 960, frameRate: 15 }, audio: true });
              const vTracks = v.getVideoTracks();
              const aTracks = v.getAudioTracks();
              if (b64) await window.__msnDrawJpegBase64(b64);

              const pc1 = new RTCPeerConnection();
              const pc2 = new RTCPeerConnection();
              const q1 = [], q2 = [];
              let r1Set = false, r2Set = false;
              pc1.onicecandidate = (e) => { if (e.candidate) { if (r2Set) pc2.addIceCandidate(e.candidate).catch(() => {}); else q1.push(e.candidate); } };
              pc2.onicecandidate = (e) => { if (e.candidate) { if (r1Set) pc1.addIceCandidate(e.candidate).catch(() => {}); else q2.push(e.candidate); } };
              const remote = new MediaStream();
              pc2.ontrack = (e) => { remote.addTrack(e.track); };
              for (const t of v.getTracks()) pc1.addTrack(t, v);
              await pc1.setLocalDescription(await pc1.createOffer());
              await pc2.setRemoteDescription(pc1.localDescription);
              r2Set = true;
              while (q1.length) await pc2.addIceCandidate(q1.shift()).catch(() => {});
              await pc2.setLocalDescription(await pc2.createAnswer());
              await pc1.setRemoteDescription(pc2.localDescription);
              r1Set = true;
              while (q2.length) await pc1.addIceCandidate(q2.shift()).catch(() => {});

              const videoEl = document.createElement("video");
              videoEl.autoplay = true;
              videoEl.muted = true;
              videoEl.playsInline = true;
              videoEl.srcObject = remote;
              document.body.appendChild(videoEl);
              videoEl.play().catch(() => {});
              const t0 = Date.now();
              while (Date.now() - t0 < 10000 && !(videoEl.readyState >= 2 && videoEl.videoWidth > 0)) {
                await new Promise((r) => setTimeout(r, 150));
              }
              await new Promise((r) => setTimeout(r, 800));

              const c = document.createElement("canvas");
              c.width = videoEl.videoWidth || 1;
              c.height = videoEl.videoHeight || 1;
              const cx = c.getContext("2d", { alpha: false });
              cx.drawImage(videoEl, 0, 0, c.width, c.height);
              const px = Array.from(cx.getImageData(Math.floor(c.width / 2), Math.floor(c.height / 2), 1, 1).data.slice(0, 3));
              window.__msnFeedActive = false;
              pc1.close();
              pc2.close();
              return {
                secureContext: window.isSecureContext,
                gumVideoTracks: vTracks.length,
                gumAudioTracks: aTracks.length,
                trackLabel: vTracks[0]?.label || "",
                trackReadyState: vTracks[0]?.readyState || "",
                iceState: pc1.iceConnectionState,
                readyState: videoEl.readyState,
                videoWidth: videoEl.videoWidth,
                videoHeight: videoEl.videoHeight,
                pixelRgb: px,
              };
            }, { b64: body.jpegBase64 || "" }),
            new Promise((_, rej) => setTimeout(() => rej(new Error("Camera WebRTC self-test timed out.")), 30000)),
          ]);
          return { ok: true, ...result };
        } finally {
          await tp.close().catch(() => {});
        }
      });
      return json(res, 200, out);
    }

    // Serialized browser actions:
    if (pathname === "/internal/status" && req.method === "POST") {
      const out = await withLock(session, async () => {
        await ensureBrowser(session);
        const currentUrl = session.page.url();
        if (!currentUrl.includes("messenger.com") && !isCallLive(session)) {
          await safeGoto(session.page, HOME_URL);
          await session.page.waitForTimeout(2500);
        }
        let st = await detectPageState(session);
        if (st.phase === "unknown" && !isCallLive(session)) {
          await session.page.waitForTimeout(2000);
          st = await detectPageState(session);
        }
        return st;
      });
      return json(res, 200, out);
    }

    if (pathname === "/internal/login" && req.method === "POST") {
      const body = await readJson(req);
      let identifier = String(body.identifier || body.email || "").trim().slice(0, 200);
      let password = String(body.password || "");
      if (!identifier || !password) return json(res, 400, { error: "Email/phone and password are required." });

      const out = await withLock(session, async () => {
        await ensureBrowser(session);
        const page = session.page;
        if (!page.url().includes("messenger.com")) {
          await safeGoto(page, HOME_URL);
          await page.waitForTimeout(2500);
        }

        let st = await detectPageState(session);
        if (st.connected) {
          password = "";
          return { ok: true, connected: true, accountName: st.accountName };
        }

        if (st.phase === "2fa" || st.phase === "checkpoint") {
          return { ok: true, connected: false, needs2fa: st.needs2fa, checkpoint: st.checkpoint, screenshotDataUrl: st.screenshotDataUrl || session.screenshotDataUrl };
        }

        let emailLoc = page.locator('input[type="email"], input[name="email"], input[aria-label*="Email" i], input[placeholder*="Email" i]').first();
        if (!(await emailLoc.isVisible({ timeout: 2000 }).catch(() => false))) {
          emailLoc = page.locator('form input[type="text"], input[type="text"]').first();
        }
        const passLoc = page.locator('input[type="password"]').first();

        try {
          await emailLoc.waitFor({ state: "visible", timeout: 10000 });
          await emailLoc.click();
          await emailLoc.fill(identifier);
          await passLoc.fill(password);
        } catch {
          password = "";
          return { ok: false, connected: false, error: "Could not find the Messenger login form. Tap Refresh and try again." };
        }
        password = "";

        let clicked = false;
        try {
          const btn = page.locator('button[type="submit"]').first();
          if (await btn.isVisible({ timeout: 2000 })) {
            await btn.click({ timeout: 6000 });
            clicked = true;
          }
        } catch { /* fallback to Enter */ }
        if (!clicked) await passLoc.press("Enter").catch(() => {});

        const deadline = Date.now() + 30000;
        while (Date.now() < deadline) {
          await page.waitForTimeout(1500);
          st = await detectPageState(session);
          if (st.connected || st.phase === "2fa" || st.phase === "checkpoint") break;
          if (st.loginError) {
            session.loginError = st.loginError;
            return { ok: false, connected: false, error: st.loginError };
          }
        }
        session.loginError = "";
        if (!st.connected && st.phase === "login") {
          try {
            const shot = await page.screenshot({ type: "jpeg", quality: 55 });
            session.screenshotDataUrl = `data:image/jpeg;base64,${shot.toString("base64")}`;
          } catch { /* ignore */ }
          return {
            ok: false,
            connected: false,
            checkpoint: true,
            screenshotDataUrl: session.screenshotDataUrl,
            error: "Login did not complete. Check the live screen below — Meta may require additional verification.",
          };
        }
        return st;
      });
      return json(res, out.ok === false ? 401 : 200, out);
    }

    if (pathname === "/internal/login/2fa" && req.method === "POST") {
      const body = await readJson(req);
      let code = String(body.code || "").trim().slice(0, 20);
      if (!code) return json(res, 400, { error: "Authentication code is required." });
      const out = await withLock(session, async () => {
        await ensureBrowser(session);
        const page = session.page;
        const input = page.locator('input[name="approvals_code"], input[autocomplete="one-time-code"], input[aria-label*="code" i], input[inputmode="numeric"]').first();
        try {
          await input.waitFor({ state: "visible", timeout: 8000 });
          await input.fill(code);
          code = "";
          await input.press("Enter");
        } catch {
          code = "";
          return { ok: false, error: "Two-factor code field was not found on screen." };
        }
        await page.waitForTimeout(2000);
        let st = await detectPageState(session);
        if (st.phase === "2fa") {
          await clickFirstVisible(page, ['button:has-text("Continue")', 'button:has-text("Submit")', 'div[role="button"]:has-text("Continue")'], 3000);
          await page.waitForTimeout(2000);
          st = await detectPageState(session);
        }
        const deadline = Date.now() + 15000;
        while (Date.now() < deadline && !st.connected && st.phase === "2fa") {
          await page.waitForTimeout(1500);
          st = await detectPageState(session);
        }
        return { ...st, ok: st.connected };
      });
      return json(res, 200, out);
    }

    if (pathname === "/internal/session/interact" && req.method === "POST") {
      const body = await readJson(req);
      const out = await withLock(session, async () => {
        if (isCallLive(session)) {
          const e = new Error("Cannot click the browser during an active call.");
          e.statusCode = 409;
          throw e;
        }
        await ensureBrowser(session);
        const page = session.page;
        const action = String(body.action || "");
        if (action === "click") {
          const nx = Math.min(1, Math.max(0, Number(body.nx) || 0));
          const ny = Math.min(1, Math.max(0, Number(body.ny) || 0));
          await page.mouse.click(Math.round(nx * VIEWPORT.width), Math.round(ny * VIEWPORT.height));
        } else if (action === "type") {
          await page.keyboard.type(String(body.text || "").slice(0, 200));
        } else if (action === "key") {
          const key = String(body.key || "Enter").slice(0, 20);
          await page.keyboard.press(key);
        } else if (action === "reload") {
          await safeGoto(page, HOME_URL);
          await page.waitForTimeout(2500);
        }
        await page.waitForTimeout(1500);
        return detectPageState(session);
      });
      return json(res, 200, out);
    }

    if (pathname === "/internal/logout" && req.method === "POST") {
      const out = await withLock(session, () => logoutSession(session));
      return json(res, 200, out);
    }

    if (pathname === "/internal/chats" && req.method === "GET") {
      if (session.chatBusy) return json(res, 200, { ok: true, chats: session.chatCache });
      session.chatBusy = true;
      try {
        const out = await withLock(session, () => getChats(session));
        return json(res, 200, out);
      } finally {
        session.chatBusy = false;
      }
    }

    if (pathname === "/internal/messages" && req.method === "GET") {
      const threadId = String(urlObj.searchParams.get("threadId") || "").trim();
      if (!threadId) return json(res, 400, { error: "threadId is required." });
      const out = await withLock(session, () => getMessages(session, threadId));
      return json(res, 200, out);
    }

    if (pathname === "/internal/send-message" && req.method === "POST") {
      const body = await readJson(req);
      const threadId = String(body.threadId || body.chatId || "").trim();
      const message = String(body.message || body.text || "");
      if (!threadId) return json(res, 400, { error: "threadId is required." });
      const out = await withLock(session, () => sendMessage(session, threadId, message));
      return json(res, 200, out);
    }

    if (pathname === "/internal/call/start" && req.method === "POST") {
      const body = await readJson(req);
      const threadId = String(body.threadId || body.chatId || "").trim();
      const contactName = String(body.contactName || body.name || "").trim();
      if (!threadId) return json(res, 400, { error: "Select a Messenger chat to call first." });
      try {
        const out = await withLock(session, () => startNativeCall(session, { threadId, contactName }));
        return json(res, 200, out);
      } catch (e) {
        return json(res, e.statusCode || 500, {
          error: e?.message || "Could not start Messenger call.",
          needsLogin: Boolean(e.needsLogin),
          screenshotDataUrl: e.screenshotDataUrl || "",
        });
      }
    }

    if (pathname === "/internal/call/end" && req.method === "POST") {
      const body = await readJson(req).catch(() => ({}));
      const out = await withLock(session, () => endNativeCall(session, body.reason || "user_end"));
      return json(res, 200, out);
    }

    return json(res, 404, { error: "Not found." });
  } catch (e) {
    log("request error:", req.url, e?.message || e);
    const status = e?.statusCode || (e?.needsLogin ? 401 : 400);
    return json(res, status, {
      error: e?.message || "Messenger request failed.",
      needsLogin: Boolean(e?.needsLogin),
    });
  }
});

// Parent watchdog — exit cleanly if the backend parent process dies.
async function parentWatchdog() {
  if (!PARENT_PID) return;
  await new Promise((r) => setTimeout(r, 20000));
  setInterval(() => {
    try { process.kill(PARENT_PID, 0); } catch { process.exit(0); }
  }, 5000);
}

// Two-way call audio WebSocket on loopback (proxied by Express callAudioBridge).
const audioWss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });

server.on("upgrade", (req, socket, head) => {
  let url;
  try { url = new URL(req.url || "/", "http://127.0.0.1"); } catch { socket.destroy(); return; }
  if (url.pathname !== "/internal/call-audio") { socket.destroy(); return; }
  if (!safeEqual(req.headers["x-msn-sidecar-key"], SIDECAR_KEY) || !SIDECAR_KEY) {
    socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
    socket.destroy();
    return;
  }
  const token = String(req.headers["x-user-token"] || "");
  if (!token) { socket.destroy(); return; }

  audioWss.handleUpgrade(req, socket, head, (ws) => {
    const session = getSession(token);
    session.audioWsClients = session.audioWsClients || new Set();
    session.micPcmPending = session.micPcmPending || Buffer.alloc(0);
    session.audioWsClients.add(ws);

    const setAudioFlag = () => {
      const active = isCallLive(session) || session.audioWsClients.size > 0;
      if (session.page && !session.page.isClosed()) {
        void session.page.evaluate((flag) => { window.__msnCallAudioActive = flag; }, active).catch(() => {});
      }
    };
    setAudioFlag();

    if (!session.micFlushTimer) {
      session.micFlushTimer = setInterval(() => {
        try {
          if (!session.micPcmPending || !session.micPcmPending.length) return;
          if (!session.page || session.page.isClosed()) return;
          const buf = session.micPcmPending;
          session.micPcmPending = Buffer.alloc(0);
          const b64 = buf.toString("base64");
          void session.page.evaluate((s) => { window.__msnPushMicB64?.(s); }, b64).catch(() => {});
        } catch { /* ignore */ }
      }, 35);
      session.micFlushTimer.unref?.();
    }

    try { ws.send(JSON.stringify({ type: "ready", app: "messenger" })); } catch { /* ignore */ }

    ws.on("message", (data, isBinary) => {
      try {
        if (isBinary) {
          const b = Buffer.isBuffer(data) ? data : Buffer.from(data);
          if (b.length > 1 && b[0] === 0x01) {
            const next = Buffer.concat([session.micPcmPending || Buffer.alloc(0), b.subarray(1)]);
            // Cap at ~500ms of 48kHz s16le PCM to bound latency.
            session.micPcmPending = next.length > 48000 ? next.subarray(next.length - 48000) : next;
          }
        } else {
          const msg = JSON.parse(String(data || "{}"));
          if (msg.type === "mute") {
            const m = Boolean(msg.muted);
            if (session.page && !session.page.isClosed()) {
              void session.page.evaluate((v) => { window.__msnMicMuted = v; }, m).catch(() => {});
            }
          }
        }
      } catch { /* ignore */ }
    });

    const onClose = () => {
      session.audioWsClients.delete(ws);
      if (!session.audioWsClients.size) {
        if (session.micFlushTimer) { clearInterval(session.micFlushTimer); session.micFlushTimer = null; }
        session.micPcmPending = Buffer.alloc(0);
      }
      setAudioFlag();
    };
    ws.on("close", onClose);
    ws.on("error", onClose);
  });
});

if (process.env.MSN_SIDECAR_NO_LISTEN !== "1") {
  server.listen(PORT, "127.0.0.1", () => {
    log(`Messenger sidecar listening on 127.0.0.1:${PORT} (max ${MAX_SESSIONS} browsers, profiles in ${PROFILES_DIR})`);
    void parentWatchdog();
  });
}

process.on("uncaughtException", (err) => {
  log("uncaughtException (kept alive):", err?.stack || err?.message || err);
});
process.on("unhandledRejection", (err) => {
  log("unhandledRejection (kept alive):", err?.stack || err?.message || err);
});

// Exported for integration tests with MSN_SIDECAR_NO_LISTEN=1 (never imported in production).
export {
  getSession,
  ensureBrowser,
  detectPageState,
  getChats,
  getMessages,
  sendMessage,
  startNativeCall,
  getCallStatus,
  getRemoteJpeg,
  endNativeCall,
  logoutSession,
  server,
};
