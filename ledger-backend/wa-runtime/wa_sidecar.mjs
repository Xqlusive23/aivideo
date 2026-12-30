// wa_sidecar.mjs — isolated WhatsApp native client + VoIP sidecar.
// Uses Baileys (WhatsApp Web multi-device client protocol) + baileys-voip
// (whatsapp-rust WASM calling stack) to provide native account integration,
// real chats/messages, and 1:1 WhatsApp video calls carrying custom video.
//
// Runs on loopback HTTP with a shared secret (X-WA-Sidecar-Key), one isolated
// session per InspireTech access token (passed via X-User-Token).

import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { spawn } from "node:child_process";
import { Readable } from "node:stream";
import { WebSocketServer, WebSocket } from "ws";
import { fileURLToPath } from "node:url";
import makeWASocket, { useMultiFileAuthState, DisconnectReason, Browsers } from "baileys";
import QRCode from "qrcode";
import {
  createCallManager,
  createNodeDatachannelDialer,
  createVideoPlayer,
  createVideoResource,
  createAudioPlayer,
  createAudioResource,
  StreamType,
  VideoStreamType,
  CallStatus,
  splitNalUnits,
  NalUnitType,
  nalType,
} from "baileys-voip";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.WA_SIDECAR_PORT || 3004);
const SIDECAR_KEY = process.env.WA_SIDECAR_KEY || "";
const PARENT_PID = Number(process.env.WA_SIDECAR_PARENT_PID || 0);
const FFMPEG_BIN = process.env.FFMPEG_BIN || "ffmpeg";
process.env.FFMPEG_PATH = process.env.FFMPEG_PATH || FFMPEG_BIN;
const DATA_DIR = process.env.WA_DATA_DIR || path.join(__dirname, "wa_sessions");
fs.mkdirSync(DATA_DIR, { recursive: true });

const sessions = new Map();
let blankJpegCache = null;

function nowMs() {
  return Date.now();
}

function log(...args) {
  console.log(`[${new Date().toISOString()}] [wa-sidecar]`, ...args);
}

// Wrap a JPEG buffer in MIME multipart (mpjpeg) framing. Plain image2pipe on stdin
// waits for EOF instead of emitting per-frame packets — mpjpeg with Content-Length
// boundaries streams continuously without blocking.
const MP_BOUNDARY = "inspireboundary";
function mpjpegWrap(jpg) {
  return Buffer.concat([
    Buffer.from(`--${MP_BOUNDARY}\r\nContent-Type: image/jpeg\r\nContent-Length: ${jpg.length}\r\n\r\n`),
    jpg,
    Buffer.from("\r\n"),
  ]);
}

function cleanLogText(s, maxLen = 160) {
  return String(s || "")
    .replace(/@[a-z0-9.]+/gi, "@<jid>")
    .replace(/\b\d{5,}\b/g, "<n>")
    .slice(0, maxLen);
}

function pushVoipLog(session, level, target, msg) {
  if (!session?.voipLogs) return;
  const entry = `${level.toUpperCase()}${target ? ` [${cleanLogText(target, 50)}]` : ""} ${cleanLogText(msg)}`;
  session.voipLogs.push(entry);
  if (session.voipLogs.length > 60) session.voipLogs.shift();
  if (level === "warn" || level === "error") {
    console.log(`[wa-voip:${level}]`, entry);
  }
}

// Pino-compatible logger for Baileys + baileys-voip engine logs. Level "info" lets
// CallManager forward engine info/warn/error records so we can diagnose call/media
// drops, while keeping noisy debug/trace off and suppressing non-error console spam.
function makeSessionLogger(session) {
  const emit = (level) => (objOrMsg, maybeMsg) => {
    const msg = typeof objOrMsg === "string" ? objOrMsg : (maybeMsg || objOrMsg?.msg || "");
    const target = typeof objOrMsg === "object" && objOrMsg && objOrMsg.target ? String(objOrMsg.target) : "";
    const s = String(msg || "");
    // Only keep call/media/relay/engine/socket lines in the ring (never chat contents).
    if (target || level === "warn" || level === "error" || /call|voip|relay|ice|dtls|srtp|media|connection|socket|closed|timeout/i.test(s)) {
      pushVoipLog(session, level, target, s);
    }
  };
  const logger = {
    level: "info",
    trace: () => {},
    debug: () => {},
    info: emit("info"),
    warn: emit("warn"),
    error: emit("error"),
    fatal: emit("error"),
    child: () => logger,
  };
  return logger;
}

function json(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  res.end(body);
}

async function readBody(req, limit = 5 * 1024 * 1024) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new Error("Request body too large.");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function readJson(req) {
  const buf = await readBody(req, 2 * 1024 * 1024);
  if (!buf.length) return {};
  try { return JSON.parse(buf.toString("utf8")); } catch { return {}; }
}

async function getBlankJpeg() {
  if (blankJpegCache) return blankJpegCache;
  blankJpegCache = await new Promise((resolve, reject) => {
    const proc = spawn(FFMPEG_BIN, [
      "-v", "quiet", "-f", "lavfi", "-i", "color=c=black:s=540x960",
      "-frames:v", "1", "-q:v", "4", "-f", "image2pipe", "-vcodec", "mjpeg", "pipe:1",
    ], { stdio: ["ignore", "pipe", "pipe"] });
    const out = [];
    proc.stdout.on("data", (d) => out.push(d));
    proc.on("error", reject);
    proc.on("close", (code) => {
      if (code === 0 && out.length) resolve(Buffer.concat(out));
      else reject(new Error("Failed to generate blank JPEG via ffmpeg."));
    });
  });
  return blankJpegCache;
}

function extractText(message) {
  if (!message) return "";
  const m = message.ephemeralMessage?.message || message.viewOnceMessage?.message || message;
  if (m.conversation) return String(m.conversation);
  if (m.extendedTextMessage?.text) return String(m.extendedTextMessage.text);
  if (m.imageMessage?.caption) return String(m.imageMessage.caption);
  if (m.videoMessage?.caption) return String(m.videoMessage.caption);
  if (m.documentWithCaptionMessage?.message) return extractText(m.documentWithCaptionMessage.message);
  if (m.imageMessage) return "Photo";
  if (m.videoMessage) return "Video";
  if (m.audioMessage) return "Voice message";
  if (m.documentMessage) return m.documentMessage.title || "Document";
  if (m.stickerMessage) return "Sticker";
  return "";
}

function jidToPhone(jid) {
  const local = String(jid || "").split("@")[0] || "";
  const user = local.split(":")[0];
  return user.replace(/\D/g, "");
}

function chatDisplayName(session, chat) {
  const c = session.contacts.get(chat.id);
  return (
    chat.name ||
    c?.name ||
    c?.notify ||
    chat.pushName ||
    (jidToPhone(chat.id) ? `+${jidToPhone(chat.id)}` : chat.id)
  );
}

function pushMessage(session, chatId, entry) {
  if (!chatId || chatId === "status@broadcast") return;
  if (!session.messages.has(chatId)) session.messages.set(chatId, []);
  const list = session.messages.get(chatId);
  if (list.some((m) => m.id === entry.id)) return;
  list.push(entry);
  list.sort((a, b) => a.timestamp - b.timestamp);
  while (list.length > 80) list.shift();

  const prev = session.chats.get(chatId) || { id: chatId };
  session.chats.set(chatId, {
    ...prev,
    lastMessage: entry.text || prev.lastMessage || "Attachment",
    lastTimestamp: Math.max(Number(prev.lastTimestamp || 0), entry.timestamp || 0),
    lastOut: Boolean(entry.fromMe),
  });
}

function mergeContacts(session, contacts) {
  if (!Array.isArray(contacts)) return;
  for (const c of contacts) {
    if (!c?.id || String(c.id).endsWith("@g.us")) continue;
    session.contacts.set(c.id, { ...session.contacts.get(c.id), ...c });
  }
}

function mergeChats(session, chats) {
  if (!Array.isArray(chats)) return;
  for (const ch of chats) {
    if (!ch?.id || ch.id === "status@broadcast" || String(ch.id).endsWith("@broadcast")) continue;
    const prev = session.chats.get(ch.id) || { id: ch.id };
    session.chats.set(ch.id, { ...prev, ...ch });
  }
}

// Matches baileys-voip reference tester backpressure threshold.
const VIDEO_INPUT_MAX = 256 * 1024;

function isIdrAccessUnit(buf) {
  try {
    return splitNalUnits(buf).some((nal) => nalType(nal) === NalUnitType.Idr);
  } catch {
    return false;
  }
}

function clearCallPumps(session) {
  const c = session.callRuntime;
  if (!c) return;
  session.callRuntime = null;
  if (c.timer) clearInterval(c.timer);
  if (c.audioTimer) clearInterval(c.audioTimer);
  try { c.videoPlayer?.stop(); } catch {}
  try { c.audioPlayer?.stop(); } catch {}
  try { c.h264Input?.destroy(); } catch {}
  try { c.jpegReadable?.destroy(); } catch {}
  try { c.audioReadable?.destroy(); } catch {}
  try { c.remoteAudioStream?.destroy?.(); } catch {}
  if (c.remoteProc) {
    try { c.remoteProc.stdin?.end(); } catch {}
    try { c.remoteProc.kill("SIGKILL"); } catch {}
  }
}

// Reference-tested backpressure + keyframe synchronization for H.264 Annex-B units:
// drops stale queued frames when over VIDEO_INPUT_MAX and refuses non-IDR frames
// until input drains and a fresh IDR arrives so the peer's decoder never desyncs.
function pushH264ToCall(session, buf) {
  if (!buf || !buf.length || buf.length > 512 * 1024) return { queued: false, idr: false };
  const input = session.callRuntime?.h264Input;
  if (!input || input.destroyed) return { queued: false, idr: false };
  const idr = isIdrAccessUnit(buf);
  if (session.videoInputFull) {
    if (input.readableLength > 0) return { queued: false, idr };
    if (!idr) return { queued: false, idr };
    session.videoInputFull = false;
  } else if (input.readableLength > VIDEO_INPUT_MAX) {
    session.videoInputFull = true;
    return { queued: false, idr };
  }
  input.push(buf);
  session.framesReceived = (session.framesReceived || 0) + 1;
  if (idr) {
    session.framesIdrReceived = (session.framesIdrReceived || 0) + 1;
    session.lastIdrAt = nowMs();
  }
  return { queued: true, idr };
}

// Backwards compatibility for older APK/web clients that POST image/jpeg instead
// of pre-encoded WebCodecs H.264. Uses mpjpeg MIME framing (never image2pipe).
function feedLegacyJpegFrame(session, raw) {
  session.latestJpeg = raw;
  session.framesReceived = (session.framesReceived || 0) + 1;
  const call = session.currentCall;
  if (!call) return;

  if (!session.callRuntime?.jpegFallback && session.callRuntime) {
    try {
      const oldInput = session.callRuntime.h264Input;
      const oldPlayer = session.callRuntime.videoPlayer;
      if (oldInput) { try { oldInput.destroy(); } catch {} }
      if (oldPlayer) { try { oldPlayer.stop(); } catch {} }

      const jpegReadable = new Readable({ read() {} });
      const timer = setInterval(() => {
        if (!session.latestJpeg || jpegReadable.destroyed) return;
        if (jpegReadable.readableLength < 400 * 1024) jpegReadable.push(mpjpegWrap(session.latestJpeg));
      }, 83);
      if (session.latestJpeg?.length) jpegReadable.push(mpjpegWrap(session.latestJpeg));

      const legacyVp = createVideoPlayer({ behaviors: { noSubscriber: "play" } });
      legacyVp.on("error", (err) => {
        session.mediaError = `Legacy JPEG video encoder error: ${cleanLogText(err?.message || err, 150)}`;
        log("legacy videoPlayer error:", session.mediaError);
      });
      call.subscribe(legacyVp);
      legacyVp.play(createVideoResource(jpegReadable, {
        width: 540,
        height: 960,
        fps: 12,
        inputType: VideoStreamType.Arbitrary,
        inputArgs: ["-f", "mpjpeg", "-r", "12"],
      }));
      session.callRuntime.videoPlayer = legacyVp;
      session.callRuntime.jpegReadable = jpegReadable;
      session.callRuntime.timer = timer;
      session.callRuntime.jpegFallback = true;
      log("switched call video to legacy JPEG fallback for old client");
    } catch (e) {
      session.mediaError = `Legacy JPEG fallback failed: ${cleanLogText(e?.message || e, 140)}`;
      log("legacy fallback setup failed:", e?.message || e);
    }
  }

  if (!session.hasLiveFrame) {
    session.hasLiveFrame = true;
    try { session.callRuntime?.videoPlayer?.requestKeyframe?.(); } catch {}
  }
}

async function endCall(session, reason = "user_end", explicitStatus = null) {
  const call = session.currentCall;
  session.currentCall = null;
  session.currentCallLocalEnd = true;
  if (call) {
    try { await call.hangup(); } catch {}
  }
  clearCallPumps(session);
  session.remoteJpeg = Buffer.alloc(0);
  const status = explicitStatus || "ended";
  session.callState = {
    status,
    chatId: session.callState?.chatId || "",
    error: status === "error" ? session.callState?.error || "" : "",
    reason,
    by: "local",
    message: status === "error" ? (session.callState?.error || "Call failed") : "Call ended",
    updatedAt: nowMs(),
  };
  session.lastCallEnd = { status, reason, by: "local", message: session.callState.message, mediaError: session.mediaError || "", at: session.callState.updatedAt };
  return { ok: true, status };
}

async function startCall(session, chatId) {
  if (!session.sock || session.status !== "open") {
    throw new Error("WhatsApp is not connected. Link your account first.");
  }
  if (session.currentCall) {
    await endCall(session, "replaced_by_new_call");
  }

  let jid = String(chatId || "").trim();
  if (!jid.includes("@")) {
    const digits = jid.replace(/\D/g, "");
    if (!digits) throw new Error("Invalid contact to call.");
    jid = `${digits}@s.whatsapp.net`;
  }

  const callManager = session.getCallManager();
  session.remoteJpeg = Buffer.alloc(0);
  session.currentCallLocalEnd = false;
  session.callState = { status: "ringing", chatId: jid, error: "", reason: "offering", message: "Ringing on WhatsApp...", updatedAt: nowMs() };

  let call;
  try {
    call = await callManager.place(jid, { video: true, fps: 15 });
  } catch (e) {
    session.callState = { status: "error", chatId: jid, error: e?.message || String(e), reason: "place_error", updatedAt: nowMs() };
    throw e;
  }
  session.currentCall = call;
  try { void Promise.resolve(call.setVideoOrientation(0)).catch(() => {}); } catch { /* optional */ }

  // Reference-tested H.264 pipeline: browser encodes avc1.42E01F Annex-B via
  // WebCodecs VideoEncoder -> pushed here as raw H.264 units -> VideoPlayer ->
  // WhatsApp engine pushVideo. No server FFmpeg encode and ~10-20x less uplink.
  session.framesReceived = 0;
  session.framesIdrReceived = 0;
  session.hasLiveFrame = false;
  session.mediaError = "";
  session.videoInputFull = false;
  session.wantClientKeyframe = true;

  const h264Input = new Readable({ read() {} });
  // Outgoing audio (16 kHz mono s16le, 60 ms = 1920 bytes): pull live mic PCM from
  // the browser WebSocket bridge (downsampled 48k -> 16k on arrival), zero-filling
  // with silence when mic muted or queue empty so WebRTC audio cadence never stalls.
  const audioReadable = new Readable({ read() {} });
  session.micSamples = [];
  audioReadable.push(Buffer.alloc(1920));
  const audioTimer = setInterval(() => {
    if (audioReadable.destroyed) return;
    if (audioReadable.readableLength < 1920 * 8) {
      const frame = Buffer.alloc(1920);
      const mic = session.micSamples || [];
      if (!session.micMuted && mic.length > 0) {
        const take = Math.min(960, mic.length);
        for (let i = 0; i < take; i++) frame.writeInt16LE(mic[i] | 0, i * 2);
        mic.splice(0, take);
      }
      audioReadable.push(frame);
    }
  }, 60);

  const videoPlayer = createVideoPlayer(); // default noSubscriber: 'pause' (reference default)
  const audioPlayer = createAudioPlayer({ behaviors: { noSubscriber: "play" } });

  videoPlayer.on("error", (err) => {
    session.mediaError = `Video player stopped: ${cleanLogText(err?.message || err, 160)}`;
    log("videoPlayer error:", session.mediaError);
  });
  audioPlayer.on("error", (err) => {
    log("audioPlayer error:", cleanLogText(err?.message || err, 140));
  });

  try {
    call.subscribe(videoPlayer);
    videoPlayer.play(createVideoResource(h264Input, {
      width: 540,
      height: 960,
      fps: 15,
      inputType: VideoStreamType.H264,
    }));
    call.subscribe(audioPlayer);
    audioPlayer.play(createAudioResource(audioReadable, { inputType: StreamType.Raw }));
  } catch (e) {
    clearInterval(audioTimer);
    try { h264Input.destroy(); } catch {}
    try { audioReadable.destroy(); } catch {}
    session.mediaError = `Media player subscribe failed: ${cleanLogText(e?.message || e, 140)}`;
    log("media player subscribe failed:", e?.message || e);
  }

  // Remote PiP video: incoming H.264 Annex-B -> ffmpeg -> JPEG frames.
  let remoteProc = null;
  try {
    remoteProc = spawn(FFMPEG_BIN, [
      "-v", "quiet", "-f", "h264", "-i", "pipe:0",
      "-vf", "scale=360:-2,fps=4", "-f", "image2pipe", "-vcodec", "mjpeg", "pipe:1",
    ], { stdio: ["pipe", "pipe", "ignore"] });
    const h264Stream = call.receiver.video();
    h264Stream.on("error", () => {});
    h264Stream.pipe(remoteProc.stdin);
    remoteProc.stdin.on("error", () => {});

    let acc = Buffer.alloc(0);
    remoteProc.stdout.on("data", (chunk) => {
      acc = Buffer.concat([acc, chunk]);
      if (acc.length > 2 * 1024 * 1024) acc = acc.subarray(-512 * 1024);
      while (true) {
        const start = acc.indexOf(Buffer.from([0xff, 0xd8]));
        if (start < 0) { acc = Buffer.alloc(0); break; }
        const end = acc.indexOf(Buffer.from([0xff, 0xd9]), start + 2);
        if (end < 0) {
          if (start > 0) acc = acc.subarray(start);
          break;
        }
        session.remoteJpeg = Buffer.from(acc.subarray(start, end + 2));
        acc = acc.subarray(end + 2);
      }
    });
    remoteProc.on("error", () => {});
  } catch (e) {
    log("remote PiP setup skipped:", e?.message || e);
  }

  // Incoming audio from recipient: decoded 16 kHz mono s16le PCM from baileys-voip
  // CallReceiver -> upsample 16k -> 48k -> forward as tagged binary WS frames to phone.
  let remoteAudioStream = null;
  try {
    remoteAudioStream = call.receiver.subscribe();
    remoteAudioStream.on("error", () => {});
    remoteAudioStream.on("data", (chunk) => {
      try {
        const pcm48 = upsamplePcm16kTo48k(Buffer.from(chunk));
        if (!pcm48.length) return;
        const msg = Buffer.concat([Buffer.from([0x02]), pcm48]);
        for (const ws of session.audioWsClients || []) {
          if (ws.readyState === WebSocket.OPEN) {
            try { ws.send(msg); } catch { /* ignore */ }
          }
        }
      } catch { /* ignore */ }
    });
  } catch (e) {
    log("remote audio subscribe skipped:", e?.message || e);
  }

  session.callRuntime = {
    h264Input,
    remoteAudioStream,
    audioTimer,
    audioReadable,
    videoPlayer,
    audioPlayer,
    remoteProc,
    timer: null,
    jpegReadable: null,
    jpegFallback: false,
  };

  call.on("keyframeNeeded", () => {
    session.wantClientKeyframe = true;
  });

  call.on("videoUpgradeRequest", () => {
    try { void call.acceptVideo({ fps: 15 }).catch(() => {}); } catch { /* ignore */ }
  });

  call.on("stateChange", (_from, to) => {
    const st = to?.status;
    // Ignore stale non-terminal events from a replaced call.
    if (session.currentCall && session.currentCall !== call && st !== CallStatus.Ended) return;
    if (st === CallStatus.Active) {
      session.wantClientKeyframe = true; // fresh IDR as soon as media goes active
      if (session.callState?.status !== "error") {
        session.callState = { status: "active", chatId: jid, error: "", reason: "active", message: "Live on WhatsApp", updatedAt: nowMs() };
      }
    } else if (st === CallStatus.Offering || st === CallStatus.Ringing || st === CallStatus.Connecting) {
      if (session.callState?.status !== "error") {
        session.callState = { status: "ringing", chatId: jid, error: "", reason: st || "ringing", updatedAt: nowMs() };
      }
    } else if (st === CallStatus.Ended) {
      const r = to.endReason || call.state?.endReason || {};
      const by = String(r.by || "");
      const code = String(r.reason || "");
      const detail = typeof r.detail === "string" ? cleanLogText(r.detail, 100) : "";
      let status = "ended";
      let reason = code || by || "ended";
      let message = "Call ended";

      if (by === "peer" && code === "declined") {
        status = "declined";
        reason = "declined";
        message = "Call declined";
      } else if (by === "peer" && code === "busy") {
        status = "busy";
        reason = "busy";
        message = "Contact is busy";
      } else if (by === "peer" && /no_answer|timeout|missed/i.test(code)) {
        status = "missed";
        reason = code || "no_answer";
        message = "No answer";
      } else if (by === "media" && !session.currentCallLocalEnd) {
        status = "error";
        reason = "media_failed";
        const mediaCause = code || detail || session.mediaError || "media relay error";
        message = `WhatsApp media link failed (${cleanLogText(mediaCause, 80)})`;
      } else if (by === "connection") {
        status = "ended";
        reason = "whatsapp_socket_closed";
        message = "WhatsApp connection dropped — try calling again";
      } else if (by === "local" || session.currentCallLocalEnd) {
        status = "ended";
        reason = "local_end";
        message = "Call ended";
      } else if (code && !/^terminate$/i.test(code)) {
        message = `Call ended (${cleanLogText(code, 60)})`;
      }

      const stateObj = { status, chatId: jid, error: status === "error" ? message : "", reason, by, endReasonCode: code, message, updatedAt: nowMs() };
      session.callState = stateObj;
      session.lastCallEnd = { status, reason, by, code, message, mediaError: session.mediaError || "", at: stateObj.updatedAt };
      log(`call ended: status=${status} by=${by} code=${code} reason=${reason} message=${message}`);
      if (session.currentCall === call) {
        session.currentCall = null;
        clearCallPumps(session);
      } else if (!session.currentCall) {
        clearCallPumps(session);
      }
    }
  });

  call.on("error", (err) => {
    session.callState = {
      status: "error",
      chatId: jid,
      error: err?.message || String(err || "WhatsApp call error"),
      reason: "call_error",
      updatedAt: nowMs(),
    };
  });

  return { ok: true, status: "ringing", chatId: jid };
}

function makeSession(token) {
  const tokenHash = crypto.createHash("sha256").update(String(token)).digest("hex").slice(0, 24);
  const authDir = path.join(DATA_DIR, tokenHash);
  const s = {
    token,
    authDir,
    sock: null,
    callManager: null,
    callManagerSock: null,
    getCallManager() {
      if (!this.callManager || this.callManagerSock !== this.sock) {
        try { this.callManager?.destroy?.(); } catch {}
        this.callManager = createCallManager(this.sock, {
          dialRelay: createNodeDatachannelDialer({ timeoutMs: 20000 }),
        });
        this.callManager.on?.("error", (err) => {
          this.mediaError = cleanLogText(err?.message || err, 160);
          log("callManager error:", this.mediaError);
        });
        this.callManagerSock = this.sock;
      }
      return this.callManager;
    },
    status: "idle",
    qrDataUrl: "",
    qrRaw: "",
    pairingCode: "",
    phone: "",
    pushName: "",
    chats: new Map(),
    contacts: new Map(),
    messages: new Map(),
    latestJpeg: Buffer.alloc(0),
    remoteJpeg: Buffer.alloc(0),
    currentCall: null,
    currentCallLocalEnd: false,
    callRuntime: null,
    callState: { status: "idle", chatId: "", error: "", reason: "", updatedAt: nowMs() },
    reconnectTimer: null,
    generation: 0,
    lastPairCodeAt: 0,
    voipLogs: [],
    mediaError: "",
    framesReceived: 0,
    hasLiveFrame: false,
    lastCallEnd: null,
    lastDisconnect: null,
    micSamples: [],
    micMuted: false,
    audioWsClients: new Set(),
  };
  return s;
}

async function closeSocketOnly(session) {
  const oldSock = session.sock;
  session.sock = null;
  session.generation += 1;
  try { session.callManager?.destroy?.(); } catch {}
  session.callManager = null;
  session.callManagerSock = null;
  if (oldSock) {
    try { oldSock.ev.removeAllListeners("connection.update"); } catch {}
    try { oldSock.ev.removeAllListeners("creds.update"); } catch {}
    try { oldSock.ws?.close?.(); } catch {}
  }
}

async function startSocket(session, { forceFresh = false } = {}) {
  clearTimeout(session.reconnectTimer);
  session.reconnectTimer = null;
  const myGen = session.generation + 1;
  await closeSocketOnly(session);
  session.generation = myGen;

  const { state, saveCreds } = await useMultiFileAuthState(session.authDir);
  if (forceFresh && state.creds.registered) {
    // Force fresh QR without deleting stored registered session keys unless logged out.
  }

  const sock = makeWASocket({
    auth: state,
    printQRInTerminal: false,
    browser: Browsers.ubuntu("Chrome"),
    markOnlineOnConnect: false,
    keepAliveIntervalMs: 20000,
    connectTimeoutMs: 60000,
    retryRequestDelayMs: 350,
    syncFullHistory: false,
    logger: makeSessionLogger(session),
  });
  session.sock = sock;
  session.status = "connecting";

  sock.ev.on("creds.update", saveCreds);

  sock.ev.on("connection.update", async (u) => {
    if (session.sock !== sock) return;
    const { connection, lastDisconnect, qr } = u || {};
    if (qr) {
      session.qrRaw = qr;
      session.status = "qr";
      session.pairingCode = "";
      try {
        session.qrDataUrl = await QRCode.toDataURL(qr, { margin: 1, width: 320 });
      } catch (e) {
        log("QR encode failed:", e?.message);
      }
    }
    if (connection === "connecting") {
      if (session.status !== "qr") session.status = "connecting";
    }
    if (connection === "open") {
      session.status = "open";
      session.qrDataUrl = "";
      session.qrRaw = "";
      session.pairingCode = "";
      const rawId = sock.user?.id || "";
      session.phone = rawId.split("@")[0].split(":")[0];
      session.pushName = sock.user?.name || sock.user?.verifiedName || session.pushName || "";
      if (!session.currentCall && !["ringing", "active", "starting"].includes(session.callState?.status)) {
        session.callState = { status: "idle", chatId: "", error: "", reason: "", updatedAt: nowMs() };
      }
      log(`WhatsApp connected for session (${session.phone || "unknown"})`);
    }
    if (connection === "close") {
      const code = lastDisconnect?.error?.output?.statusCode ?? lastDisconnect?.error?.statusCode;
      const loggedOut = code === DisconnectReason.loggedOut;
      const errMsg = cleanLogText(lastDisconnect?.error?.message || "", 120);
      session.lastDisconnect = { code: code || 0, loggedOut, error: errMsg, at: nowMs() };
      log(`WhatsApp connection closed (code=${code}, loggedOut=${loggedOut}, msg=${errMsg})`);

      // Do NOT call call.hangup() on socket drop — that would send <terminate> to the
      // peer. CallManager's own socket-close handler ends calls locally; clean up
      // local media pumps and report the real reason instead.
      if (session.currentCall || ["ringing", "active", "starting"].includes(session.callState?.status)) {
        clearCallPumps(session);
        session.currentCall = null;
        session.remoteJpeg = Buffer.alloc(0);
        session.callState = {
          status: "ended",
          chatId: session.callState?.chatId || "",
          error: "",
          reason: "whatsapp_socket_closed",
          by: "connection",
          message: `WhatsApp connection dropped (code ${code || "?"})`,
          updatedAt: nowMs(),
        };
      }

      try { session.callManager?.destroy?.(); } catch {}
      session.callManager = null;
      session.callManagerSock = null;
      if (loggedOut) {
        session.status = "logged_out";
        session.qrDataUrl = "";
        session.chats.clear();
        session.contacts.clear();
        session.messages.clear();
        session.phone = "";
        try { fs.rmSync(session.authDir, { recursive: true, force: true }); } catch {}
      } else {
        session.status = "connecting";
        clearTimeout(session.reconnectTimer);
        session.reconnectTimer = setTimeout(() => {
          if (session.status !== "open" && session.status !== "logged_out") {
            startSocket(session).catch((e) => log("reconnect failed:", e?.message));
          }
        }, 2500);
      }
    }
  });

  sock.ev.on("messaging-history.set", ({ chats, contacts, messages } = {}) => {
    mergeChats(session, chats);
    mergeContacts(session, contacts);
    if (Array.isArray(messages)) {
      for (const m of messages) {
        const chatId = m.key?.remoteJid;
        if (!chatId) continue;
        pushMessage(session, chatId, {
          id: String(m.key?.id || `${m.messageTimestamp}-${Math.random()}`),
          fromMe: Boolean(m.key?.fromMe),
          text: extractText(m.message),
          timestamp: Number(m.messageTimestamp || 0) * 1000,
        });
      }
    }
  });

  sock.ev.on("chats.upsert", (chats) => mergeChats(session, chats));
  sock.ev.on("chats.update", (updates) => {
    if (!Array.isArray(updates)) return;
    mergeChats(session, updates.map((u) => ({ ...u, id: u.id })));
  });
  sock.ev.on("contacts.upsert", (contacts) => mergeContacts(session, contacts));
  sock.ev.on("contacts.update", (contacts) => mergeContacts(session, contacts));

  sock.ev.on("messages.upsert", ({ messages, type } = {}) => {
    if (!Array.isArray(messages)) return;
    for (const m of messages) {
      const chatId = m.key?.remoteJid;
      if (!chatId || chatId === "status@broadcast") continue;
      const text = extractText(m.message);
      pushMessage(session, chatId, {
        id: String(m.key?.id || `${m.messageTimestamp}-${Math.random()}`),
        fromMe: Boolean(m.key?.fromMe),
        text: text || "Attachment",
        timestamp: Number(m.messageTimestamp || nowMs() / 1000) * 1000,
      });
      if (type === "notify" && !m.key?.fromMe) {
        const prev = session.chats.get(chatId) || { id: chatId };
        session.chats.set(chatId, { ...prev, unreadCount: Number(prev.unreadCount || 0) + 1 });
      }
      if (m.pushName) {
        const prev = session.chats.get(chatId) || { id: chatId };
        if (!prev.name && !prev.pushName) session.chats.set(chatId, { ...prev, pushName: m.pushName });
      }
    }
  });
}

function getSession(token) {
  if (!sessions.has(token)) sessions.set(token, makeSession(token));
  const s = sessions.get(token);
  if (!s.sock && s.status !== "open") {
    void startSocket(s).catch((e) => {
      s.status = "error";
      s.lastError = e?.message || String(e);
    });
  }
  return s;
}

// Multi-account safe restart helper (restarting socket without wiping auth)
async function resetSessionForQr(session) {
  clearTimeout(session.reconnectTimer);
  await closeSocketOnly(session);
  session.status = "idle";
  session.qrDataUrl = "";
  session.qrRaw = "";
  session.pairingCode = "";
  await startSocket(session);
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || "/", "http://127.0.0.1");
  const pathName = url.pathname;
  try {
    if (pathName === "/internal/health" && req.method === "GET") {
      return json(res, 200, { ok: true });
    }
    if (!SIDECAR_KEY || req.headers["x-wa-sidecar-key"] !== SIDECAR_KEY) {
      return json(res, 401, { error: "Unauthorized sidecar request." });
    }
    const token = String(req.headers["x-user-token"] || "").trim();
    if (!token) return json(res, 401, { error: "Missing user token." });

    const session = getSession(token);

    if (pathName === "/internal/status" && req.method === "GET") {
      return json(res, 200, {
        configured: true,
        connected: session.status === "open",
        status: session.status,
        phone: session.phone,
        pushName: session.pushName,
        account: session.status === "open" ? { phone: session.phone, name: session.pushName || session.phone } : null,
        qrDataUrl: session.status === "open" ? "" : session.qrDataUrl,
        pairingCode: session.pairingCode,
        error: session.lastError || "",
        audio: {
          wsClients: session.audioWsClients?.size || 0,
          micSamplesQueued: session.micSamples?.length || 0,
          micMuted: Boolean(session.micMuted),
        },
      });
    }

    if (pathName === "/internal/qr" && req.method === "POST") {
      if (session.status !== "open") await resetSessionForQr(session);
      return json(res, 200, { ok: true, status: session.status, qrDataUrl: session.qrDataUrl });
    }

    if (pathName === "/internal/pair-code" && req.method === "POST") {
      if (session.status === "open") return json(res, 400, { error: "WhatsApp is already linked on this account." });
      const b = await readJson(req);
      const digits = String(b.phone || "").replace(/\D/g, "");
      if (digits.length < 8) return json(res, 400, { error: "Enter a valid phone number with country code." });
      if (session.sock?.authState?.creds?.registered || session.status === "open") {
        // Fresh unregistered state required for pairing code flow
        try { fs.rmSync(session.authDir, { recursive: true, force: true }); } catch {}
        await resetSessionForQr(session);
      }
      session.lastError = "";
      // Wait briefly for socket to be ready to negotiate pairing code
      let code = "";
      for (let i = 0; i < 25; i++) {
        try {
          if (!session.sock || session.status === "open") break;
          if (session.sock.authState.creds.registered) {
            await new Promise((r) => setTimeout(r, 300));
            continue;
          }
          code = await session.sock.requestPairingCode(digits);
          break;
        } catch (e) {
          session.lastError = e?.message || String(e);
          await new Promise((r) => setTimeout(r, 400));
        }
      }
      if (!code) {
        return json(res, 400, { error: session.lastError || "Could not generate pairing code. Try QR instead or retry." });
      }
      session.pairingCode = code.length > 4 && !code.includes("-")
        ? `${code.slice(0, 4)}-${code.slice(4)}`
        : code;
      return json(res, 200, { ok: true, pairingCode: session.pairingCode });
    }

    if (pathName === "/internal/logout" && req.method === "POST") {
      await endCall(session, "logout");
      clearTimeout(session.reconnectTimer);
      const sock = session.sock;
      session.status = "logged_out";
      session.qrDataUrl = "";
      session.pairingCode = "";
      session.phone = "";
      session.chats.clear();
      session.contacts.clear();
      session.messages.clear();
      try { if (sock) await sock.logout(); } catch {}
      await closeSocketOnly(session);
      try { fs.rmSync(session.authDir, { recursive: true, force: true }); } catch {}
      session.status = "idle";
      return json(res, 200, { ok: true });
    }

    if (pathName === "/internal/chats" && req.method === "GET") {
      if (session.status !== "open") return json(res, 401, { error: "WhatsApp not connected." });
      const list = Array.from(session.chats.values())
        .filter((c) => c.id && (c.id.endsWith("@s.whatsapp.net") || c.id.endsWith("@lid")))
        .map((c) => ({
          id: c.id,
          name: chatDisplayName(session, c),
          lastMessage: String(c.lastMessage || ""),
          lastDate: Number(c.lastTimestamp || c.conversationTimestamp || 0) * 1000,
          lastOut: Boolean(c.lastOut),
          unreadCount: Number(c.unreadCount || 0),
        }))
        .sort((a, b) => b.lastDate - a.lastDate)
        .slice(0, 120);
      return json(res, 200, { ok: true, chats: list });
    }

    if (pathName === "/internal/messages" && req.method === "GET") {
      const chatId = String(url.searchParams.get("chatId") || "");
      if (!chatId) return json(res, 400, { error: "chatId is required." });
      const msgs = (session.messages.get(chatId) || []).slice(-50).map((m) => ({
        id: m.id,
        out: Boolean(m.fromMe),
        text: m.text || "",
        date: m.timestamp || 0,
      }));
      return json(res, 200, { ok: true, messages: msgs });
    }

    if (pathName === "/internal/send-message" && req.method === "POST") {
      if (session.status !== "open") return json(res, 401, { error: "WhatsApp not connected." });
      const b = await readJson(req);
      const chatId = String(b.chatId || "").trim();
      const message = String(b.message || "").trim();
      if (!chatId || !message) return json(res, 400, { error: "Message cannot be empty." });
      await session.sock.sendMessage(chatId, { text: message.slice(0, 4000) });
      pushMessage(session, chatId, {
        id: `local-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        fromMe: true,
        text: message.slice(0, 4000),
        timestamp: nowMs(),
      });
      return json(res, 200, { ok: true });
    }

    if (pathName === "/internal/call/start" && req.method === "POST") {
      const b = await readJson(req);
      const result = await startCall(session, b.chatId || b.toId || b.jid || "");
      return json(res, 200, result);
    }

    if (pathName === "/internal/call/end" && req.method === "POST") {
      const b = await readJson(req);
      return json(res, 200, await endCall(session, b.reason || "user_end"));
    }

    if (pathName === "/internal/call/status" && req.method === "GET") {
      const active = session.currentCall;
      return json(res, 200, {
        ok: true,
        call: session.callState,
        mediaError: session.mediaError || "",
        framesReceived: session.framesReceived || 0,
        keyframe: Boolean(session.wantClientKeyframe),
        diag: {
          hasCall: Boolean(active),
          status: active?.status || "",
          sendingVideo: Boolean(active?.videoEnabled),
          videoStates: active?.videoStates || null,
          videoDropped: Number(active?.videoFramesDropped || 0),
          videoPlayerState: session.callRuntime?.videoPlayer?.state?.status || "",
          videoInputBytes: session.callRuntime?.h264Input ? session.callRuntime.h264Input.readableLength : 0,
          videoInputFull: Boolean(session.videoInputFull),
          framesIdrReceived: Number(session.framesIdrReceived || 0),
          jpegFallback: Boolean(session.callRuntime?.jpegFallback),
          mediaStats: active ? String(active.mediaStats || "").slice(0, 400) : "",
          voipLogs: session.voipLogs.slice(-6),
        },
      });
    }

    if (pathName === "/internal/call/frame" && req.method === "POST") {
      const raw = await readBody(req, 4 * 1024 * 1024);
      if (raw.length > 0) {
        const ct = String(req.headers["content-type"] || "").toLowerCase();
        if (ct.includes("image/jpeg")) {
          feedLegacyJpegFrame(session, raw);
          return json(res, 200, { ok: true, mode: "jpeg", keyframe: false });
        }
        // Raw H.264 Annex-B access unit from WebCodecs VideoEncoder.
        const r = pushH264ToCall(session, raw);
        const needKf = !r.queued ? true : (r.idr ? (session.wantClientKeyframe = false, false) : Boolean(session.wantClientKeyframe));
        return json(res, 200, { ok: true, mode: "h264", queued: r.queued, keyframe: needKf });
      }
      return json(res, 200, { ok: true, keyframe: Boolean(session.wantClientKeyframe) });
    }

    if (pathName === "/internal/remote-frame" && req.method === "GET") {
      if (!session.remoteJpeg || !session.remoteJpeg.length) {
        res.writeHead(204);
        res.end();
        return;
      }
      res.writeHead(200, { "Content-Type": "image/jpeg", "Cache-Control": "no-store" });
      res.end(session.remoteJpeg);
      return;
    }

    return json(res, 404, { error: "Not found." });
  } catch (e) {
    log("request error:", req.url, e?.message || e);
    return json(res, 400, { error: e?.message || "WhatsApp request failed." });
  }
});

// Parent process watchdog — exit cleanly if backend dies.
async function parentWatchdog() {
  if (!PARENT_PID) return;
  await new Promise((r) => setTimeout(r, 20000));
  setInterval(() => {
    try { process.kill(PARENT_PID, 0); } catch { process.exit(0); }
  }, 5000);
}

// 3-sample boxcar downsample 48 kHz -> 16 kHz s16le mono (anti-alias + simple & fast).
function downsamplePcm48kTo16k(buf) {
  const inputFrames = Math.floor(buf.length / 6);
  if (inputFrames <= 0) return [];
  const out = new Array(inputFrames);
  for (let i = 0; i < inputFrames; i++) {
    const o = i * 6;
    const s = (buf.readInt16LE(o) + buf.readInt16LE(o + 2) + buf.readInt16LE(o + 4)) / 3;
    out[i] = Math.max(-32768, Math.min(32767, Math.round(s)));
  }
  return out;
}

// Linear-interpolation upsample 16 kHz -> 48 kHz s16le mono (smooth speech output).
function upsamplePcm16kTo48k(buf) {
  const n = buf.length >> 1;
  if (n <= 0) return Buffer.alloc(0);
  const out = Buffer.alloc(n * 6);
  for (let i = 0; i < n; i++) {
    const s0 = buf.readInt16LE(i * 2);
    const s1 = i + 1 < n ? buf.readInt16LE((i + 1) * 2) : s0;
    const d = s1 - s0;
    const o = i * 6;
    out.writeInt16LE(s0, o);
    out.writeInt16LE(Math.round(s0 + d / 3), o + 2);
    out.writeInt16LE(Math.round(s0 + (2 * d) / 3), o + 4);
  }
  return out;
}

const audioWss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });

server.on("upgrade", (req, socket, head) => {
  let url;
  try { url = new URL(req.url || "/", "http://127.0.0.1"); } catch { socket.destroy(); return; }
  if (url.pathname !== "/internal/call-audio") { socket.destroy(); return; }
  if (!SIDECAR_KEY || req.headers["x-wa-sidecar-key"] !== SIDECAR_KEY) {
    socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
    socket.destroy();
    return;
  }
  const token = String(req.headers["x-user-token"] || "").trim();
  if (!token) { socket.destroy(); return; }

  audioWss.handleUpgrade(req, socket, head, (ws) => {
    const session = getSession(token);
    session.audioWsClients = session.audioWsClients || new Set();
    session.audioWsClients.add(ws);
    try { ws.send(JSON.stringify({ type: "ready", app: "whatsapp" })); } catch { /* ignore */ }

    ws.on("message", (data, isBinary) => {
      try {
        if (isBinary) {
          const b = Buffer.isBuffer(data) ? data : Buffer.from(data);
          // Tag 0x01 = browser mic PCM at 48 kHz mono s16le.
          if (b.length > 7 && b[0] === 0x01) {
            const samples16 = downsamplePcm48kTo16k(b.subarray(1));
            session.micSamples = session.micSamples || [];
            for (let i = 0; i < samples16.length; i++) session.micSamples.push(samples16[i]);
            // Cap mic jitter buffer at ~250ms so mic never lags behind voice.
            if (session.micSamples.length > 4000) {
              session.micSamples.splice(0, session.micSamples.length - 4000);
            }
          }
        } else {
          const msg = JSON.parse(String(data || "{}"));
          if (msg.type === "mute") session.micMuted = Boolean(msg.muted);
        }
      } catch { /* ignore malformed frame */ }
    });
    ws.on("close", () => { session.audioWsClients.delete(ws); });
    ws.on("error", () => { session.audioWsClients.delete(ws); });
  });
});

if (process.env.WA_SIDECAR_NO_LISTEN !== "1") {
  server.listen(PORT, "127.0.0.1", () => {
    log(`WhatsApp sidecar listening on 127.0.0.1:${PORT}`);
    void parentWatchdog();
  });
}

export { startCall, endCall, makeSession, sessions, getSession, server, pushH264ToCall };

process.on("uncaughtException", (err) => {
  log("uncaughtException (kept alive):", err?.message || err);
});
process.on("unhandledRejection", (err) => {
  log("unhandledRejection (kept alive):", err?.message || err);
});
