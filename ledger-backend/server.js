// server.js — the real credit ledger, with per-user (per-token) accounts.
//
// Model: there's no signup form. YOU (the admin) mint an access token for a
// customer via a protected admin endpoint, hand it to them (however you like
// — email, WhatsApp, whatever), and they paste it into the app once. From
// then on, every request they make includes that token, and it's what scopes
// their balance, purchases, and usage — completely separate from anyone
// else's token.
//
// A small browser-based admin page lives at /admin.html (see ./public).
// Production URL is https://www.inspirestream.xyz/admin (Vercel serves the page
// and proxies /api to this backend). Locally: http://localhost:3002/admin.html
// or http://localhost:5173/admin while Vite is running.
//
// Run with: node server.js   (after `npm install` + setting up .env)

import express from "express";
import cors from "cors";
import multer from "multer";
import crypto from "crypto";
import path from "path";
import { fileURLToPath } from "url";
import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "crypto";
import { WebSocket, WebSocketServer } from "ws";
import { createCallRoomManager } from "./callRooms.js";
import { registerTelegramRoutes, getTelegramDiagnostics } from "./telegramBridge.js";
import { registerWhatsAppRoutes, getWhatsAppDiagnostics } from "./whatsappBridge.js";
import { registerMessengerRoutes, getMessengerDiagnostics } from "./messengerBridge.js";
import { createCallAudioBridge } from "./callAudioBridge.js";
import { registerSignalRoutes, getSignalDiagnostics } from "./signalBridge.js";
import { registerZoomRoutes } from "./zoomBridge.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Load .env even when started as `node server.js` (not just `npm start`).
// Existing process env vars (e.g. Railway) take precedence.
try {
  process.loadEnvFile(path.join(__dirname, ".env"));
} catch {
  // No .env file — rely on environment variables.
}

const PORT = process.env.PORT || 3002;
const FRONTEND_URL = process.env.FRONTEND_URL || "http://localhost:5173";
const CALL_LINK_BASE_URL =
  process.env.CALL_LINK_BASE_URL || FRONTEND_URL || "https://www.inspirestream.xyz";
const ALLOWED_ORIGINS = new Set(
  [
    FRONTEND_URL,
    "https://www.inspirestream.xyz",
    "https://inspirestream.xyz",
    "http://localhost:5173",
    "http://127.0.0.1:5173",
    // Capacitor native shells (Android WebView origin is https://localhost)
    "https://localhost",
    "http://localhost",
    "capacitor://localhost",
    "ionic://localhost",
  ].filter(Boolean)
);
const CREDITS_PER_SECOND = Number(process.env.CREDITS_PER_SECOND || 2);
// Decart API cost per second — keep in sync with src/pricing.js DECART_CREDITS_PER_SECOND.
// 500 credits = 3 min (180 s); ~39% margin vs Decart at 2/sec — keeps API cost below user credits.
const LIVE_SECONDS_PER_500_CREDITS = Math.min(
  300,
  Math.max(120, Number(process.env.LIVE_SECONDS_PER_500_CREDITS || 180))
);
// Always derive from the 500-credit anchor — a stale BILLING_MULTIPLIER env (e.g. 5 → 10 credits/s) caused overbilling.
const BILLING_MULTIPLIER = 500 / LIVE_SECONDS_PER_500_CREDITS / CREDITS_PER_SECOND;
if (process.env.BILLING_MULTIPLIER) {
  const envMultiplier = Number(process.env.BILLING_MULTIPLIER);
  if (Number.isFinite(envMultiplier) && Math.abs(envMultiplier - BILLING_MULTIPLIER) > 0.05) {
    console.warn(
      `⚠️  Ignoring BILLING_MULTIPLIER=${process.env.BILLING_MULTIPLIER} — using anchor value ${BILLING_MULTIPLIER.toFixed(3)} (${(CREDITS_PER_SECOND * BILLING_MULTIPLIER).toFixed(2)} credits/s)`
    );
  }
}
const PRESENCE_ACTIVE_SECONDS = 90; // admin "online now" window
const FLUTTERWAVE_SECRET_KEY = (process.env.FLUTTERWAVE_SECRET_KEY || "").trim();
const FLUTTERWAVE_WEBHOOK_HASH = (process.env.FLUTTERWAVE_WEBHOOK_HASH || "").trim();
const CHECKOUT_CURRENCY = String(process.env.FLUTTERWAVE_CURRENCY || "NGN").trim().toUpperCase();
const NAIRA_PER_DOLLAR = Number(process.env.NAIRA_PER_USD || 1600);
const ADMIN_SECRET = process.env.ADMIN_SECRET || "";

// --- Vidu S2-Editing (real-time video editing via AliRTC) -------------------
// The Vidu API key must stay on the server. The browser only ever receives
// the per-session AliRTC join credentials and talks to us through a WebSocket
// control proxy. Region is set with VIDU_HOST (api.vidu.cn or api.vidu.com).
const VIDU_API_KEY = (process.env.VIDU_API_KEY || "").trim().replace(/^Token\s+/i, "");
const VIDU_HOST = (process.env.VIDU_HOST || "api.vidu.cn")
  .trim()
  .replace(/^https?:\/\//i, "")
  .replace(/\/+$/, "");
const VIDU_HTTP_ORIGIN = `https://${VIDU_HOST}`;
const VIDU_WS_ORIGIN = `wss://${VIDU_HOST}`;
const VIDU_EDITING_TYPES = new Set([
  "style_transfer",
  "virtual_tryon",
  "subject_replacement",
  "background_replacement",
]);
const VIDU_MAX_SIGNAL_BYTES = 6 * 1024 * 1024; // 4 MB image -> ~5.4 MB base64
const VIDU_INIT_TIMEOUT_MS = 120000;

if (!VIDU_API_KEY) {
  console.warn(
    "\n[WARN] VIDU_API_KEY is not set. The Vidu real-time editing engine is disabled until you add it to ledger-backend/.env (get a vda_... key from platform.vidu.cn / platform.vidu.com), then restart the backend.\n"
  );
}

// --- Voice changer (ElevenLabs Speech-to-Speech / Voice Changer API) --------
// This converts recorded audio into a different voice while preserving the
// original words, timing, and delivery — NOT a conversational agent, and NOT
// the same thing as Inworld's Realtime API (which generates new LLM speech).
const ELEVENLABS_API_KEY = (process.env.ELEVENLABS_API_KEY || "").trim();
const ELEVENLABS_API_BASE = (process.env.ELEVENLABS_API_BASE || "https://api.elevenlabs.io").trim().replace(/\/+$/, "");
// Voice Changer v2 (eleven_voice_changer_v2) is ElevenLabs' current Speech-to-Speech model
// (released Dec 2026; legacy eleven_english_sts_v2 / eleven_multilingual_sts_v2 remain supported).
const ELEVENLABS_STS_MODEL_ID = (process.env.ELEVENLABS_STS_MODEL_ID || "eleven_voice_changer_v2").trim();
// Raw 16kHz PCM output skips MP3 encoding/decoding delay; falls back to mp3_24000_48 automatically
// if an ElevenLabs plan/endpoint rejects PCM output.
const ELEVENLABS_OUTPUT_FORMAT = (process.env.ELEVENLABS_OUTPUT_FORMAT || "pcm_16000").trim() || "pcm_16000";
const ELEVENLABS_PREVIEW_MODEL_ID = (process.env.ELEVENLABS_PREVIEW_MODEL_ID || "eleven_flash_v2_5").trim();
if (!ELEVENLABS_API_KEY) {
  console.warn("\n⚠️  ELEVENLABS_API_KEY is not set — the voice changer will fail until you add it to .env\n");
}

// --- Real-time voice conversion (voice-rt-server on RunPod) -----------------
// A separate GPU-backed service (see /voice-rt-server) that does continuous
// streaming voice conversion instead of the chunk-based ElevenLabs flow
// above. This backend doesn't proxy that audio at all — it only mints a
// short-lived, signed ticket that lets the browser connect DIRECTLY to
// voice-rt-server's WebSocket (lower latency than relaying audio through
// an extra hop). RTC_TICKET_SECRET must be the exact same value set on the
// voice-rt-server pod's own environment variables.
const RTC_TICKET_SECRET = process.env.RTC_TICKET_SECRET || "";
const RTC_TICKET_TTL_SECONDS = 60; // short-lived on purpose — just long enough to connect
const VOICE_RT_URL = (process.env.VOICE_RT_URL || "").replace(/\/$/, "");
if (!RTC_TICKET_SECRET) {
  console.warn("\n⚠️  RTC_TICKET_SECRET is not set — the real-time voice server integration will fail until you add it to .env\n");
}
if (!VOICE_RT_URL) {
  console.warn("\n⚠️  VOICE_RT_URL is not set — add your RunPod voice-rt-server URL to ledger-backend/.env\n");
}

function mintRtcTicket(token) {
  const payload = { token: token.slice(0, 16), exp: Math.floor(Date.now() / 1000) + RTC_TICKET_TTL_SECONDS };
  const payloadB64 = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const signature = crypto.createHmac("sha256", RTC_TICKET_SECRET).update(payloadB64).digest("hex");
  return `${payloadB64}.${signature}`;
}
// Audio chunks arrive as multipart file uploads — kept in memory only
// (never written to disk) since they're small (~2.5s clips) and immediately
// forwarded to ElevenLabs, not stored.
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } });

if (!FLUTTERWAVE_SECRET_KEY) {
  console.warn(
    "\n⚠️  FLUTTERWAVE_SECRET_KEY is not set — checkout will fail until you add it to .env\n"
  );
}
if (!ADMIN_SECRET) {
  console.warn("⚠️  ADMIN_SECRET is not set — anyone could mint themselves a token. Set this before deploying.\n");
}

const app = express();

// Serves ./public/admin.html at http://localhost:3002/admin.html.
// Production customers never use this URL — they use inspirestream.xyz/admin.
app.use(express.static(path.join(__dirname, "public")));

// --- Database setup -------------------------------------------------------
// Uses Node's built-in SQLite (node:sqlite) — requires Node 22.5+, no native
// compilation needed.
const DB_PATH = process.env.DB_PATH || "ledger.db";
const db = new DatabaseSync(DB_PATH);
db.exec("PRAGMA journal_mode = WAL;");

db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    token TEXT PRIMARY KEY,
    label TEXT,
    credits INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS transactions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    token TEXT NOT NULL,
    type TEXT NOT NULL,             -- 'purchase' | 'usage'
    credits INTEGER NOT NULL,       -- positive for purchase, negative for usage
    amount_ngn REAL,
    provider_reference TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS usage_sessions (
    id TEXT PRIMARY KEY,
    token TEXT NOT NULL,
    started_at TEXT NOT NULL,
    last_heartbeat_at TEXT NOT NULL,
    ended_at TEXT,
    credits_used INTEGER NOT NULL DEFAULT 0
  );

  CREATE TABLE IF NOT EXISTS client_presence (
    token TEXT NOT NULL,
    client_id TEXT NOT NULL,
    platform TEXT NOT NULL,
    user_agent TEXT,
    last_seen_at TEXT NOT NULL,
    is_transforming INTEGER NOT NULL DEFAULT 0,
    session_id TEXT,
    PRIMARY KEY (token, client_id)
  );
`);

// Self-healing guard: if this DB_PATH previously belonged to an OLDER
// version of this backend (single shared balance, or the email/password
// design — both used different column names), CREATE TABLE IF NOT EXISTS
// above silently does nothing to those pre-existing tables, and every insert
// then crashes with "no column named token" the moment it's used. Rather
// than fail at request time, patch any missing `token` column in at boot.
// This does NOT fix an incompatible `users` table (different primary key
// entirely) — if that's the case, point DB_PATH at a new filename instead.
function ensureColumn(table, column, definition) {
  const columns = db.prepare(`PRAGMA table_info(${table})`).all();
  const exists = columns.some((c) => c.name === column);
  if (!exists) {
    console.warn(`⚠️  ${table} table was missing column "${column}" — this DB file is from an older version. Adding it now.`);
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}
try {
  ensureColumn("transactions", "token", "TEXT DEFAULT ''");
  ensureColumn("usage_sessions", "token", "TEXT DEFAULT ''");
  ensureColumn("usage_sessions", "client_platform", "TEXT DEFAULT ''");
  ensureColumn("usage_sessions", "client_id", "TEXT DEFAULT ''");
  ensureColumn("usage_sessions", "last_decart_seconds", "REAL NOT NULL DEFAULT 0");
  // Lets you cut off a customer's access without deleting their history —
  // a revoked token keeps its balance/transactions on record, it just can't
  // be used to start sessions, buy credits, or check balance anymore.
  ensureColumn("users", "revoked", "INTEGER NOT NULL DEFAULT 0");
  ensureColumn("users", "revoked_mobile", "INTEGER NOT NULL DEFAULT 0");
  ensureColumn("users", "revoked_desktop", "INTEGER NOT NULL DEFAULT 0");
  ensureColumn("users", "customer_email", "TEXT");
  ensureColumn("users", "customer_phone", "TEXT");
  // Trial accounts can transform with starter credits but cannot self-serve checkout
  // until an admin unlocks purchase (after they contact you for a real plan).
  ensureColumn("users", "is_trial", "INTEGER NOT NULL DEFAULT 0");
  ensureColumn("users", "allow_purchase", "INTEGER NOT NULL DEFAULT 1");
} catch (err) {
  console.error("Schema self-heal failed — this DB file is likely from an incompatible older version.");
  console.error("Fix: set DB_PATH to a new filename (e.g. /data/ledger_v2.db) and redeploy.");
  console.error(err.message);
  process.exit(1);
}

function normalizeAccessToken(raw) {
  return String(raw || "")
    .trim()
    .replace(/[\u200B-\u200D\uFEFF]/g, "");
}

function getUser(token) {
  const normalized = normalizeAccessToken(token);
  if (!normalized) return undefined;
  return db.prepare("SELECT * FROM users WHERE token = ?").get(normalized);
}

const GENERIC_CHECKOUT_EMAILS = new Set([
  "customer@example.com",
  "test@example.com",
  "noreply@example.com",
]);

function normalizeCustomerEmail(raw) {
  return String(raw || "")
    .trim()
    .toLowerCase();
}

function isValidCustomerEmail(email) {
  if (!email || GENERIC_CHECKOUT_EMAILS.has(email)) return false;
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

function normalizeCustomerPhone(raw) {
  const digits = String(raw || "").replace(/\D/g, "");
  return digits.length >= 7 ? digits : "";
}

function saveCustomerContact(token, email, phone) {
  const normalizedEmail = normalizeCustomerEmail(email);
  const normalizedPhone = normalizeCustomerPhone(phone);
  if (!isValidCustomerEmail(normalizedEmail)) return false;
  db.prepare("UPDATE users SET customer_email = ?, customer_phone = ? WHERE token = ?").run(
    normalizedEmail,
    normalizedPhone || null,
    token
  );
  return true;
}

function getBalance(token) {
  const user = getUser(token);
  return user ? user.credits : 0;
}

const VOICE_MIN_PURCHASE_CREDITS = 1000;
const BACKGROUND_MIN_PURCHASE_CREDITS = 2000;
const TRIAL_CREDITS = 200;
/** Lucy-style hard cap — Decart kills the WebRTC session even if credits glitch. */
const TRIAL_MAX_SESSION_SECONDS = 60;

function userAllowsPurchase(userOrToken) {
  const user = typeof userOrToken === "string" ? getUser(userOrToken) : userOrToken;
  if (!user) return false;
  // Missing column on very old rows is treated as allowed (DEFAULT 1).
  return Number(user.allow_purchase ?? 1) !== 0;
}

function userIsTrial(userOrToken) {
  const user = typeof userOrToken === "string" ? getUser(userOrToken) : userOrToken;
  return Boolean(user && Number(user.is_trial) === 1);
}

function getMaxPurchaseCredits(token) {
  const row = db
    .prepare(
      "SELECT MAX(credits) AS maxCredits FROM transactions WHERE token = ? AND type = 'purchase' AND credits > 0"
    )
    .get(token);
  return Number(row?.maxCredits || 0);
}

function hasVoiceChangerAccess(token) {
  return getMaxPurchaseCredits(token) >= VOICE_MIN_PURCHASE_CREDITS;
}

function hasBackgroundChangerAccess(token) {
  return getMaxPurchaseCredits(token) >= BACKGROUND_MIN_PURCHASE_CREDITS;
}

function tierPayload(token) {
  const maxPurchaseCredits = getMaxPurchaseCredits(token);
  const voiceChanger = maxPurchaseCredits >= VOICE_MIN_PURCHASE_CREDITS;
  const backgroundChanger = maxPurchaseCredits >= BACKGROUND_MIN_PURCHASE_CREDITS;
  const user = getUser(token);
  const allowPurchase = userAllowsPurchase(user);
  const isTrial = userIsTrial(user);
  return {
    maxPurchaseCredits,
    voiceChanger,
    backgroundChanger,
    voiceMinPurchaseCredits: VOICE_MIN_PURCHASE_CREDITS,
    backgroundMinPurchaseCredits: BACKGROUND_MIN_PURCHASE_CREDITS,
    // Legacy field — voice tier only (frontend versions before split).
    premiumFeatures: voiceChanger,
    premiumMinPurchaseCredits: VOICE_MIN_PURCHASE_CREDITS,
    isTrial,
    allowPurchase,
    trialCredits: TRIAL_CREDITS,
  };
}

function adjustBalance(token, delta) {
  const current = getBalance(token);
  const next = Math.max(0, current + delta);
  db.prepare("UPDATE users SET credits = ? WHERE token = ?").run(next, token);
  return next;
}

function effectiveCreditsPerSecond() {
  return CREDITS_PER_SECOND * BILLING_MULTIPLIER;
}

function creditsOwedForTotalElapsed(totalElapsedSeconds) {
  return Math.round(Math.max(0, totalElapsedSeconds) * effectiveCreditsPerSecond());
}

// Bill only wall-clock time since the last heartbeat. Renderer generation seconds are
// tracked for client sync guards — using max(wall, decartDelta) overbilled when Decart's
// tick counter runs faster than real time (users saw ~10 credits/s instead of ~3).
const HEARTBEAT_MAX_CATCHUP_SECONDS = 10;
/** Intentional /end may miss a couple of ticks; never bill more than this gap. */
const SESSION_END_MAX_CATCHUP_SECONDS = 30;
/**
 * Orphaned sessions closed on the next /sessions/start must NOT bill wall-clock from
 * last heartbeat → now (that wiped balances when users restarted after a failed /end).
 */
const ORPHAN_SESSION_MAX_CATCHUP_SECONDS = 15;

function billableSecondsForTick(
  session,
  asOf = new Date(),
  { maxCatchUpSeconds = HEARTBEAT_MAX_CATCHUP_SECONDS, decartGenerationSeconds = null } = {}
) {
  const lastBeat = new Date(session.last_heartbeat_at || session.started_at);
  const wallSeconds = Math.max(0, (asOf - lastBeat) / 1000);
  const lastDecart = Number(session.last_decart_seconds || 0);
  let rawSeconds = wallSeconds;
  let nextDecartSeconds = lastDecart;

  if (Number.isFinite(decartGenerationSeconds) && decartGenerationSeconds >= 0) {
    if (decartGenerationSeconds + 0.001 < lastDecart) {
      // Decart counter reset after reconnect — realign baseline; wall clock covers this tick.
      nextDecartSeconds = decartGenerationSeconds;
    } else {
      nextDecartSeconds = decartGenerationSeconds;
    }
  }

  const billableSeconds =
    maxCatchUpSeconds === Infinity ? rawSeconds : Math.min(rawSeconds, maxCatchUpSeconds);
  return { billableSeconds, nextDecartSeconds };
}

function creditsToBillSinceLastHeartbeat(session, asOf = new Date(), options = {}) {
  const { billableSeconds } = billableSecondsForTick(session, asOf, options);
  return creditsOwedForTotalElapsed(billableSeconds);
}

function sessionLiveMetrics(session, asOf = new Date()) {
  const started = new Date(session.started_at);
  const endInstant = session.ended_at ? new Date(session.ended_at) : asOf;
  const elapsedSeconds = Math.max(0, Math.floor((endInstant - started) / 1000));
  const pending = session.ended_at
    ? 0
    : creditsToBillSinceLastHeartbeat(session, asOf, {
        maxCatchUpSeconds: SESSION_END_MAX_CATCHUP_SECONDS,
      });
  const creditsUsed = Number(session.credits_used || 0) + pending;
  return { elapsedSeconds, creditsUsed };
}

function sessionMetricsForDevice(device, liveByClientKey, asOf = new Date()) {
  const clientKey = device.client_id ? `${device.token}::${device.client_id}` : null;
  const live = clientKey ? liveByClientKey.get(clientKey) : null;
  if (live) {
    return { ...sessionLiveMetrics(live, asOf), isLive: true, sessionId: live.id };
  }
  if (device.session_id && !device.is_transforming) {
    const ended = db
      .prepare("SELECT * FROM usage_sessions WHERE id = ? AND token = ?")
      .get(device.session_id, device.token);
    if (ended?.ended_at) {
      return { ...sessionLiveMetrics(ended, asOf), isLive: false, sessionId: ended.id };
    }
  }
  return null;
}

function applySessionBilling(
  sessionId,
  token,
  asOf = new Date(),
  { endSession = false, maxCatchUpSeconds, decartGenerationSeconds = null } = {}
) {
  db.exec("BEGIN IMMEDIATE");
  try {
    const session = db
      .prepare("SELECT * FROM usage_sessions WHERE id = ? AND token = ?")
      .get(sessionId, token);
    if (!session) {
      db.exec("ROLLBACK");
      return null;
    }
    if (session.ended_at) {
      db.exec("ROLLBACK");
      return { credits: getBalance(token), alreadyEnded: true, creditsToDeduct: 0, depleted: getBalance(token) <= 0 };
    }

    const catchUp =
      maxCatchUpSeconds ??
      (endSession ? SESSION_END_MAX_CATCHUP_SECONDS : HEARTBEAT_MAX_CATCHUP_SECONDS);
    const { billableSeconds, nextDecartSeconds } = billableSecondsForTick(session, asOf, {
      maxCatchUpSeconds: catchUp,
      decartGenerationSeconds,
    });
    const creditsToDeduct = creditsOwedForTotalElapsed(billableSeconds);
    const remaining = adjustBalance(token, -creditsToDeduct);
    if (creditsToDeduct > 0) {
      recordTransaction({ token, type: "usage", credits: -creditsToDeduct });
    }

    if (endSession) {
      db.prepare(
        "UPDATE usage_sessions SET ended_at = ?, last_heartbeat_at = ?, last_decart_seconds = ?, credits_used = credits_used + ? WHERE id = ?"
      ).run(asOf.toISOString(), asOf.toISOString(), nextDecartSeconds, creditsToDeduct, sessionId);
    } else {
      db.prepare(
        "UPDATE usage_sessions SET last_heartbeat_at = ?, last_decart_seconds = ?, credits_used = credits_used + ? WHERE id = ?"
      ).run(asOf.toISOString(), nextDecartSeconds, creditsToDeduct, sessionId);
    }

    db.exec("COMMIT");
    return { credits: remaining, creditsToDeduct, depleted: remaining <= 0 };
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

function maxLiveSecondsForCredits(credits) {
  return Math.floor(Math.max(0, credits) / effectiveCreditsPerSecond());
}

function billingPayload() {
  return {
    creditsPerSecond: CREDITS_PER_SECOND,
    billingMultiplier: BILLING_MULTIPLIER,
    billingCreditsPerSecond: effectiveCreditsPerSecond(),
  };
}

function recordTransaction({ token, type, credits, amount_ngn = null, provider_reference = null }) {
  db.prepare(
    "INSERT INTO transactions (token, type, credits, amount_ngn, provider_reference) VALUES (?, ?, ?, ?, ?)"
  ).run(token, type, credits, amount_ngn, provider_reference);
}

function hasProcessedReference(reference) {
  const row = db
    .prepare("SELECT id FROM transactions WHERE provider_reference = ?")
    .get(reference);
  return Boolean(row);
}

// Credits a successful Flutterwave transaction exactly once. The token being
// credited comes from the metadata attached at checkout time, NOT from
// whoever happens to be calling this — that's what makes it safe to call
// from both the webhook and the verify-on-return endpoint.
function creditFromFlutterwaveTransaction(data) {
  const reference = data.tx_ref;
  const meta = data.meta || {};
  const token = meta.token || meta.access_token;
  const user = token ? getUser(token) : null;

  if (!user) {
    console.error(`Webhook/verify for unknown or missing token, reference ${reference}`);
    return { credits: 0, alreadyProcessed: false, error: "Unknown access token" };
  }
  if (user.revoked) {
    console.error(`Webhook/verify for a REVOKED token, reference ${reference} — not crediting.`);
    return { credits: getBalance(token), alreadyProcessed: false, error: "This access token has been revoked" };
  }
  if (!userAllowsPurchase(user)) {
    console.error(
      `Webhook/verify for trial/locked token ${token.slice(0, 8)}... ref ${reference} — purchase not allowed.`
    );
    return {
      credits: getBalance(token),
      alreadyProcessed: false,
      error: "Self-serve purchase is locked on this account. Contact admin to unlock billing.",
      ...tierPayload(token),
    };
  }
  if (hasProcessedReference(reference)) {
    return { credits: getBalance(token), alreadyProcessed: true, ...tierPayload(token) };
  }

  const credits = Number(meta.credits || 0);
  const chargedAmount = Number(data.amount || data.charged_amount || 0);
  const currency = String(data.currency || CHECKOUT_CURRENCY).toUpperCase();
  const amountNgn =
    currency === "NGN"
      ? chargedAmount
      : currency === "USD"
        ? chargedAmount * NAIRA_PER_DOLLAR
        : null;
  if (credits > 0) {
    const newBalance = adjustBalance(token, credits);
    recordTransaction({ token, type: "purchase", credits, amount_ngn: amountNgn, provider_reference: reference });
    console.log(
      `✅ Credited ${credits} credits (balance now ${newBalance}) for token ${token.slice(0, 8)}... ref ${reference}`
    );
  }
  return { credits: getBalance(token), alreadyProcessed: false, ...tierPayload(token) };
}

async function verifyFlutterwaveTransaction({ txRef, transactionId }) {
  const headers = {
    Authorization: `Bearer ${FLUTTERWAVE_SECRET_KEY}`,
    "Content-Type": "application/json",
  };
  let verifyRes;
  if (transactionId) {
    verifyRes = await fetch(`https://api.flutterwave.com/v3/transactions/${transactionId}/verify`, { headers });
  } else if (txRef) {
    verifyRes = await fetch(
      `https://api.flutterwave.com/v3/transactions/verify_by_reference?tx_ref=${encodeURIComponent(txRef)}`,
      { headers }
    );
  } else {
    throw new Error("Missing transaction reference");
  }
  const payload = await verifyRes.json();
  if (payload.status !== "success" || !payload.data) {
    throw new Error(payload.message || "Flutterwave verification failed");
  }
  if (payload.data.status !== "successful") {
    throw new Error("Payment not verified as successful");
  }
  return payload.data;
}

// --- Middleware -------------------------------------------------------------
// Allow the deployed website and Electron desktop (file:// sends Origin: null).
app.use(cors({
  origin(origin, callback) {
    if (!origin || origin === "null" || ALLOWED_ORIGINS.has(origin)) {
      callback(null, true);
      return;
    }
    callback(null, false);
  },
}));

// Flutterwave webhooks need the RAW body; register before express.json().
app.post("/api/webhooks/flutterwave", express.raw({ type: "application/json" }), async (req, res) => {
  if (FLUTTERWAVE_WEBHOOK_HASH) {
    const signature = req.headers["verif-hash"];
    if (!signature || signature !== FLUTTERWAVE_WEBHOOK_HASH) {
      console.error("Flutterwave webhook signature verification failed");
      return res.status(401).json({ error: "Invalid signature" });
    }
  }

  try {
    const event = JSON.parse(req.body.toString("utf8"));
    const eventType = String(event.event || event.type || "").toLowerCase();
    if (eventType.includes("charge") && event.data?.status === "successful") {
      const verified = await verifyFlutterwaveTransaction({
        txRef: event.data.tx_ref,
        transactionId: event.data.id,
      });
      creditFromFlutterwaveTransaction(verified);
    }
    res.status(200).json({ received: true });
  } catch (err) {
    console.error("Flutterwave webhook error:", err);
    res.status(500).json({ error: "Webhook processing failed" });
  }
});

// Vidu request bodies can carry base64 reference images (multi-MB), so give
// /api/vidu a larger JSON limit. Registered before the global parser so it
// handles the body first; the global parser then sees it already parsed.
app.use("/api/vidu", express.json({ limit: "30mb" }));

app.use("/api/telegram/call/frame", express.raw({ type: "image/jpeg", limit: "4mb" }));
app.use("/api/whatsapp/call/frame", express.raw({ type: ["image/jpeg", "application/octet-stream"], limit: "4mb" }));
app.use("/api/messenger/call/frame", express.raw({ type: "image/jpeg", limit: "4mb" }));
app.use("/api/telegram", express.json({ limit: "20mb" }));
app.use("/api/whatsapp", express.json({ limit: "20mb" }));
app.use("/api/messenger", express.json({ limit: "20mb" }));
app.use(express.json());

function normalizePlatformScope(platform) {
  if (platform === "mobile") return "mobile";
  if (platform === "desktop-web" || platform === "windows-app") return "desktop";
  return null;
}

function readClientPlatform(req) {
  const explicit = req.headers["x-client-platform"] || req.body?.platform || null;
  if (explicit) return explicit;

  const ua = req.headers["user-agent"] || "";
  if (/iPhone|iPad|iPod|Android|Mobile/i.test(ua)) return "mobile";
  if (/Electron/i.test(ua)) return "windows-app";
  if (ua) return "desktop-web";
  return null;
}

function isPlatformRevoked(user, scope) {
  if (!user) return true;
  if (Number(user.revoked) === 1) return true;
  if (scope === "mobile") return Number(user.revoked_mobile) === 1;
  if (scope === "desktop") return Number(user.revoked_desktop) === 1;
  return false;
}

function resolvePlatformScope(req) {
  const clientPlatform = readClientPlatform(req);
  return normalizePlatformScope(clientPlatform) || "desktop";
}

function platformRevokeMessage(scope) {
  if (scope === "mobile") {
    return "This access token has been revoked on mobile devices.";
  }
  if (scope === "desktop") {
    return "This access token has been revoked on desktop web and the Windows app.";
  }
  return "This access token has been revoked.";
}

// Every user-facing route (except the webhook, verify, and admin routes)
// requires a valid access token in the X-Access-Token header.
function requireToken(req, res, next) {
  const token = normalizeAccessToken(req.headers["x-access-token"]);
  if (!token) return res.status(401).json({ error: "Missing access token" });
  const user = getUser(token);
  if (!user) return res.status(401).json({ error: "Invalid access token" });

  const clientPlatform = readClientPlatform(req);
  const platformScope = resolvePlatformScope(req);
  req.clientPlatform = clientPlatform;
  req.clientPlatformScope = platformScope;

  if (Number(user.revoked) === 1) {
    return res.status(403).json({ error: "This access token has been revoked", scope: "all" });
  }
  if (isPlatformRevoked(user, platformScope)) {
    return res.status(403).json({
      error: platformRevokeMessage(platformScope),
      scope: platformScope,
    });
  }

  req.token = token;
  req.user = user;
  next();
}

const callRooms = createCallRoomManager({
  db,
  requireToken,
  callLinkBaseUrl: CALL_LINK_BASE_URL,
});
callRooms.registerRoutes(app);

registerTelegramRoutes(app, { db, requireToken });
registerWhatsAppRoutes(app, { db, requireToken });
registerMessengerRoutes(app, { db, requireToken });
registerSignalRoutes(app, { db, requireToken });
registerZoomRoutes(app, { requireToken });

function requireVoiceChangerAccess(req, res, next) {
  if (hasVoiceChangerAccess(req.token)) return next();
  return res.status(403).json({
    error: `Voice changer requires a plan of at least ${VOICE_MIN_PURCHASE_CREDITS} credits. Upgrade in Credits.`,
    ...tierPayload(req.token),
  });
}

// --- Admin: mint access tokens ------------------------------------------------
// Easiest way to call these: open /admin.html in your browser (see ./public).
// You can still call them directly if you prefer:
//
//   curl -X POST https://your-backend/api/admin/tokens \
//     -H "X-Admin-Secret: <your ADMIN_SECRET>" \
//     -H "Content-Type: application/json" \
//     -d '{"label": "customer name or note"}'
//
app.post("/api/admin/tokens", (req, res) => {
  if (!ADMIN_SECRET || req.headers["x-admin-secret"] !== ADMIN_SECRET) {
    return res.status(401).json({ error: "Unauthorized" });
  }
  const { label, token: requestedToken, credits: startingCredits, trial } = req.body || {};
  const isTrial = Boolean(trial);

  // Normally omitted — a fresh random token is minted. Passing an explicit
  // `token` is for MIGRATION: recreating a specific user's exact existing
  // token (e.g. one they already have saved in their browser from an old
  // deployment) on a new/different database, optionally with their prior
  // balance carried over via `credits`.
  const token = requestedToken || randomUUID();
  if (getUser(token)) {
    return res.status(409).json({ error: "That token already exists" });
  }

  let initialCredits = Number.isFinite(Number(startingCredits)) ? Math.max(0, Number(startingCredits)) : 0;
  let allowPurchase = 1;
  let trialFlag = 0;
  let resolvedLabel = label || null;

  if (isTrial) {
    initialCredits = Number.isFinite(Number(startingCredits)) && Number(startingCredits) > 0
      ? Math.max(0, Number(startingCredits))
      : TRIAL_CREDITS;
    allowPurchase = 0;
    trialFlag = 1;
    resolvedLabel = resolvedLabel
      ? (String(resolvedLabel).toLowerCase().startsWith("trial") ? resolvedLabel : `trial: ${resolvedLabel}`)
      : "trial";
  }

  db.prepare(
    "INSERT INTO users (token, label, credits, is_trial, allow_purchase) VALUES (?, ?, ?, ?, ?)"
  ).run(token, resolvedLabel, initialCredits, trialFlag, allowPurchase);

  if (initialCredits > 0) {
    recordTransaction({
      token,
      type: isTrial ? "trial" : "purchase",
      credits: initialCredits,
      amount_ngn: null,
      provider_reference: isTrial ? "trial_grant" : "manual_migration",
    });
  }
  res.json({
    token,
    label: resolvedLabel,
    credits: initialCredits,
    isTrial: Boolean(trialFlag),
    allowPurchase: Boolean(allowPurchase),
  });
});

// Unlock (or re-lock) Flutterwave self-serve checkout for a token.
// After a trial, keep purchase locked until the customer contacts you and you unlock.
app.post("/api/admin/tokens/:token/purchase-access", (req, res) => {
  if (!ADMIN_SECRET || req.headers["x-admin-secret"] !== ADMIN_SECRET) {
    return res.status(401).json({ error: "Unauthorized" });
  }
  const { token } = req.params;
  const user = getUser(token);
  if (!user) return res.status(404).json({ error: "Unknown token" });

  const allow = req.body?.allow !== false && req.body?.allow !== 0 && req.body?.mode !== "lock";
  db.prepare("UPDATE users SET allow_purchase = ?, is_trial = ? WHERE token = ?").run(
    allow ? 1 : 0,
    allow ? 0 : Number(user.is_trial) || 0,
    token
  );
  const updated = getUser(token);
  res.json({
    token,
    allowPurchase: userAllowsPurchase(updated),
    isTrial: userIsTrial(updated),
    credits: getBalance(token),
  });
});

// Manually add (or remove, with a negative delta) credits on an existing
// token — for migrations, comps, refunds, or correcting a mistake. This
// bypasses Flutterwave entirely, so it's protected the same way as the other
// admin routes: your ADMIN_SECRET, never exposed to customers.
app.post("/api/admin/tokens/:token/adjust-credits", (req, res) => {
  if (!ADMIN_SECRET || req.headers["x-admin-secret"] !== ADMIN_SECRET) {
    return res.status(401).json({ error: "Unauthorized" });
  }
  const { token } = req.params;
  const { delta, note } = req.body || {};
  const deltaNum = Number(delta);
  if (!getUser(token)) return res.status(404).json({ error: "Unknown token" });
  if (!Number.isFinite(deltaNum) || deltaNum === 0) {
    return res.status(400).json({ error: "Provide a non-zero numeric 'delta'" });
  }

  const remaining = adjustBalance(token, deltaNum);
  recordTransaction({
    token,
    type: deltaNum > 0 ? "purchase" : "usage",
    credits: deltaNum,
    amount_ngn: null,
    provider_reference: note ? `manual:${note}` : "manual_adjustment",
  });
  res.json({ token, credits: remaining });
});

app.get("/api/admin/users", (req, res) => {
  if (!ADMIN_SECRET || req.headers["x-admin-secret"] !== ADMIN_SECRET) {
    return res.status(401).json({ error: "Unauthorized" });
  }
  const rows = db
    .prepare(
      "SELECT token, label, credits, revoked, revoked_mobile, revoked_desktop, is_trial, allow_purchase, created_at FROM users ORDER BY created_at DESC"
    )
    .all();
  res.json({ users: rows });
});

// Shows every device currently online (mobile browser, desktop browser, Windows
// app) plus anyone actively running a transformation session.
app.get("/api/admin/active-users", (req, res) => {
  if (!ADMIN_SECRET || req.headers["x-admin-secret"] !== ADMIN_SECRET) {
    return res.status(401).json({ error: "Unauthorized" });
  }

  const cutoff = new Date(Date.now() - PRESENCE_ACTIVE_SECONDS * 1000).toISOString();

  const devices = db
    .prepare(
      `SELECT p.token, p.client_id, p.platform, p.user_agent, p.last_seen_at,
              p.is_transforming, p.session_id, u.label, u.revoked, u.revoked_mobile,
              u.revoked_desktop, u.credits
       FROM client_presence p
       JOIN users u ON u.token = p.token
       WHERE p.last_seen_at >= ?
       ORDER BY p.last_seen_at DESC`
    )
    .all(cutoff);

  const liveSessionRows = db
    .prepare(
      `SELECT s.id, s.token, s.started_at, s.last_heartbeat_at, s.credits_used, s.client_platform, s.client_id,
              u.label, u.revoked, u.revoked_mobile, u.revoked_desktop, u.credits
       FROM usage_sessions s
       JOIN users u ON u.token = s.token
       WHERE s.ended_at IS NULL AND s.last_heartbeat_at >= ?
       ORDER BY s.last_heartbeat_at DESC`
    )
    .all(cutoff);

  const now = new Date();
  const liveByClientKey = new Map();
  for (const session of liveSessionRows) {
    if (session.client_id) {
      liveByClientKey.set(`${session.token}::${session.client_id}`, session);
    }
  }

  const liveSessions = liveSessionRows.map((session) => ({
    ...session,
    ...sessionLiveMetrics(session, now),
    isLive: true,
  }));

  const devicesWithMetrics = devices.map((device) => ({
    ...device,
    sessionMetrics: sessionMetricsForDevice(device, liveByClientKey, now),
  }));

  res.json({
    activeWindowSeconds: PRESENCE_ACTIVE_SECONDS,
    creditsPerSecond: effectiveCreditsPerSecond(),
    devices: devicesWithMetrics,
    liveSessions,
  });
});

// Cuts off a customer's access on every device without deleting anything.
app.post("/api/admin/tokens/:token/revoke", (req, res) => {
  if (!ADMIN_SECRET || req.headers["x-admin-secret"] !== ADMIN_SECRET) {
    return res.status(401).json({ error: "Unauthorized" });
  }
  const { token } = req.params;
  if (!getUser(token)) return res.status(404).json({ error: "Unknown token" });
  setAllAccessRevoked(token, true);
  res.json({ token, revoked: true, scope: "all" });
});

app.post("/api/admin/tokens/:token/restore", (req, res) => {
  if (!ADMIN_SECRET || req.headers["x-admin-secret"] !== ADMIN_SECRET) {
    return res.status(401).json({ error: "Unauthorized" });
  }
  const { token } = req.params;
  if (!getUser(token)) return res.status(404).json({ error: "Unknown token" });
  setAllAccessRevoked(token, false);
  res.json({ token, revoked: false, scope: "all" });
});

function setAllAccessRevoked(token, revoked) {
  const flag = revoked ? 1 : 0;
  db.prepare("UPDATE users SET revoked = ?, revoked_mobile = ?, revoked_desktop = ? WHERE token = ?").run(
    flag,
    flag,
    flag,
    token
  );
}

function setPlatformRevoked(token, scope, revoked) {
  const column = scope === "mobile" ? "revoked_mobile" : "revoked_desktop";
  db.prepare(`UPDATE users SET ${column} = ? WHERE token = ?`).run(revoked ? 1 : 0, token);
}

app.post("/api/admin/tokens/:token/revoke-mobile", (req, res) => {
  if (!ADMIN_SECRET || req.headers["x-admin-secret"] !== ADMIN_SECRET) {
    return res.status(401).json({ error: "Unauthorized" });
  }
  const { token } = req.params;
  if (!getUser(token)) return res.status(404).json({ error: "Unknown token" });
  setPlatformRevoked(token, "mobile", true);
  res.json({ token, revoked_mobile: true, scope: "mobile" });
});

app.post("/api/admin/tokens/:token/restore-mobile", (req, res) => {
  if (!ADMIN_SECRET || req.headers["x-admin-secret"] !== ADMIN_SECRET) {
    return res.status(401).json({ error: "Unauthorized" });
  }
  const { token } = req.params;
  if (!getUser(token)) return res.status(404).json({ error: "Unknown token" });
  setPlatformRevoked(token, "mobile", false);
  res.json({ token, revoked_mobile: false, scope: "mobile" });
});

app.post("/api/admin/tokens/:token/revoke-desktop", (req, res) => {
  if (!ADMIN_SECRET || req.headers["x-admin-secret"] !== ADMIN_SECRET) {
    return res.status(401).json({ error: "Unauthorized" });
  }
  const { token } = req.params;
  if (!getUser(token)) return res.status(404).json({ error: "Unknown token" });
  setPlatformRevoked(token, "desktop", true);
  res.json({ token, revoked_desktop: true, scope: "desktop" });
});

app.post("/api/admin/tokens/:token/restore-desktop", (req, res) => {
  if (!ADMIN_SECRET || req.headers["x-admin-secret"] !== ADMIN_SECRET) {
    return res.status(401).json({ error: "Unauthorized" });
  }
  const { token } = req.params;
  if (!getUser(token)) return res.status(404).json({ error: "Unknown token" });
  setPlatformRevoked(token, "desktop", false);
  res.json({ token, revoked_desktop: false, scope: "desktop" });
});

// Unified platform access control — preferred by the admin UI.
app.post("/api/admin/tokens/:token/platform-access", (req, res) => {
  if (!ADMIN_SECRET || req.headers["x-admin-secret"] !== ADMIN_SECRET) {
    return res.status(401).json({ error: "Unauthorized" });
  }
  const { token } = req.params;
  const { scope, action } = req.body || {};
  if (!getUser(token)) return res.status(404).json({ error: "Unknown token" });

  const validScopes = new Set(["mobile", "desktop", "all"]);
  const validActions = new Set(["revoke", "restore"]);
  if (!validScopes.has(scope) || !validActions.has(action)) {
    return res.status(400).json({ error: "Provide scope (mobile|desktop|all) and action (revoke|restore)" });
  }

  const revoke = action === "revoke";
  if (scope === "all") {
    setAllAccessRevoked(token, revoke);
    return res.json({
      token,
      revoked: revoke,
      revoked_mobile: revoke,
      revoked_desktop: revoke,
      scope: "all",
    });
  }

  setPlatformRevoked(token, scope, revoke);
  const user = getUser(token);
  return res.json({
    token,
    scope,
    revoked: Number(user.revoked) === 1,
    revoked_mobile: Number(user.revoked_mobile) === 1,
    revoked_desktop: Number(user.revoked_desktop) === 1,
  });
});

// Permanently removes a token and all associated ledger rows. Unlike revoke,
// this cannot be undone — use when a customer should no longer exist in the DB.
app.delete("/api/admin/tokens/:token", (req, res) => {
  if (!ADMIN_SECRET || req.headers["x-admin-secret"] !== ADMIN_SECRET) {
    return res.status(401).json({ error: "Unauthorized" });
  }
  const { token } = req.params;
  if (!getUser(token)) return res.status(404).json({ error: "Unknown token" });

  const deleteUser = db.prepare("DELETE FROM users WHERE token = ?");
  const deleteTransactions = db.prepare("DELETE FROM transactions WHERE token = ?");
  const deleteSessions = db.prepare("DELETE FROM usage_sessions WHERE token = ?");
  const deletePresence = db.prepare("DELETE FROM client_presence WHERE token = ?");

  db.exec("BEGIN");
  try {
    deleteSessions.run(token);
    deletePresence.run(token);
    deleteTransactions.run(token);
    deleteUser.run(token);
    db.exec("COMMIT");
    res.json({ token, deleted: true });
  } catch (err) {
    db.exec("ROLLBACK");
    console.error("Failed to delete token:", err);
    res.status(500).json({ error: "Could not delete token" });
  }
});

// Lightweight access check for frequent client polling (revoke detection).
// Lightweight ping for client network checks (no auth).
app.get("/api/health", (_req, res) => {
  res.json({
    ok: true,
    elevenLabsConfigured: Boolean(ELEVENLABS_API_KEY),
    ...getTelegramDiagnostics(),
    ...getWhatsAppDiagnostics(),
    ...getMessengerDiagnostics(),
    ...getSignalDiagnostics(),
  });
});

app.get("/api/access-check", requireToken, (req, res) => {
  const user = getUser(req.token);
  res.json({
    ok: true,
    scope: req.clientPlatformScope,
    platform: req.clientPlatform,
    credits: getBalance(req.token),
    customerEmail: user?.customer_email || null,
    customerPhone: user?.customer_phone || null,
    ...tierPayload(req.token),
    ...billingPayload(),
  });
});

// --- Balance ----------------------------------------------------------------
app.get("/api/credits", requireToken, (req, res) => {
  res.json({ credits: getBalance(req.token), ...tierPayload(req.token), ...billingPayload() });
});

app.get("/api/transactions", requireToken, (req, res) => {
  const rows = db
    .prepare("SELECT * FROM transactions WHERE token = ? ORDER BY created_at DESC LIMIT 50")
    .all(req.token);
  res.json({ transactions: rows });
});

// --- Voice changer -----------------------------------------------------------
// List available ElevenLabs voices, so the frontend can populate a dropdown
// without ever holding the real API key itself.
app.get("/api/voice/voices", requireToken, requireVoiceChangerAccess, async (req, res) => {
  try {
    if (!ELEVENLABS_API_KEY) return res.status(500).json({ error: "Voice changer is not configured on the server" });
    const elevenRes = await fetch(`${ELEVENLABS_API_BASE}/v1/voices`, {
      headers: { "xi-api-key": ELEVENLABS_API_KEY },
    });
    const data = await elevenRes.json();
    if (!elevenRes.ok) {
      return res.status(elevenRes.status).json({ error: data.detail?.message || "Failed to fetch voices" });
    }
    const voices = (data.voices || []).map((v) => ({
      voice_id: v.voice_id,
      name: v.name,
      category: v.category,
      preview_url: v.preview_url || null,
    }));
    res.json({ voices });
  } catch (err) {
    console.error("Fetching ElevenLabs voices failed:", err);
    res.status(500).json({ error: "Could not reach ElevenLabs" });
  }
});

// Converts one short audio clip (a rolling ~2.5s chunk from the frontend)
// into the chosen target voice, preserving the original words/delivery, and
// streams the converted audio straight back. Gated behind requireToken so
// your ElevenLabs key/quota can't be hit by anyone without a valid access token.
app.post("/api/voice/convert", requireToken, requireVoiceChangerAccess, upload.single("audio"), async (req, res) => {
  try {
    if (!ELEVENLABS_API_KEY) return res.status(500).json({ error: "Voice changer is not configured on the server" });
    const voiceId = req.body?.voice_id;
    if (!voiceId) return res.status(400).json({ error: "voice_id is required" });
    if (!req.file) return res.status(400).json({ error: "audio file is required" });

    const form = new FormData();
    form.append("audio", new Blob([req.file.buffer], { type: req.file.mimetype || "audio/webm" }), "chunk.webm");
    form.append("model_id", ELEVENLABS_STS_MODEL_ID);

    // /stream (not the plain endpoint) + optimize_streaming_latency=4 asks
    // ElevenLabs itself to generate as fast as possible (some quality
    // tradeoff). Piping the response straight through below — rather than
    // buffering the whole clip into memory first — removes a second,
    // avoidable delay on top of that.
    const elevenRes = await fetch(
      `${ELEVENLABS_API_BASE}/v1/speech-to-speech/${encodeURIComponent(voiceId)}/stream?output_format=mp3_44100_128&optimize_streaming_latency=4`,
      {
        method: "POST",
        headers: { "xi-api-key": ELEVENLABS_API_KEY },
        body: form,
      }
    );

    if (!elevenRes.ok) {
      const errText = await elevenRes.text();
      console.error("ElevenLabs speech-to-speech failed:", elevenRes.status, errText);
      // Never forward ElevenLabs 401/403 — the browser treats those as app token rejection and logs the user out.
      return res.status(502).json({
        error: "Voice conversion failed",
        detail: errText.slice(0, 240),
        upstreamStatus: elevenRes.status,
      });
    }

    res.setHeader("Content-Type", "audio/mpeg");
    // Stream bytes to the browser as they arrive from ElevenLabs, instead of
    // waiting for the entire clip to finish generating first.
    const { Readable } = await import("node:stream");
    Readable.fromWeb(elevenRes.body).pipe(res);
  } catch (err) {
    console.error("Voice conversion error:", err);
    res.status(500).json({ error: err.message || "Voice conversion failed" });
  }
});

// --- Low-latency ElevenLabs Voice Changer helpers (mobile live pipeline) ------
function formatElevenErrorDetail(payload, fallback = "ElevenLabs request failed") {
  const d = payload?.detail ?? payload?.error ?? payload?.message;
  if (typeof d === "string" && d.trim()) return d;
  if (Array.isArray(d)) {
    const parts = d.map((item) => (typeof item === "string" ? item : item?.msg || JSON.stringify(item))).filter(Boolean);
    if (parts.length) return parts.slice(0, 4).join("; ");
  }
  if (d && typeof d === "object" && d.message) return String(d.message);
  if (typeof payload === "string" && payload.trim()) return payload.trim().slice(0, 240);
  return fallback;
}

function safeElevenFilename(name, fallback = "audio.wav") {
  const clean = String(name || fallback).replace(/["\\\r\n]/g, "").trim();
  return clean.slice(0, 80) || fallback;
}

// Calls the current Voice Changer stream endpoint (/v1/voice-changer/.../stream)
// and falls back to legacy /v1/speech-to-speech/.../stream on 404/410. Also falls
// back from raw PCM output to mp3_24000_48 if an ElevenLabs plan rejects PCM output.
async function fetchElevenVoiceChangerStream({ voiceId, audioBuffer, fileFormat, removeBackgroundNoise, signal }) {
  const encVoice = encodeURIComponent(voiceId);
  const attempt = async (basePath, outputFormat) => {
    const form = new FormData();
    form.append("audio", new Blob([audioBuffer], { type: "application/octet-stream" }), fileFormat === "pcm_s16le_16" ? "clip.pcm" : "clip.webm");
    form.append("model_id", ELEVENLABS_STS_MODEL_ID);
    if (fileFormat) form.append("file_format", fileFormat);
    // Official Voice Changer v2 rules:
    // - pitch_shift_semitones is SINGING-ONLY (returns an error in speech mode) -> never sent on speech calls.
    // - Explicitly pin voice_changer_mode="speech" so background music/sounds never switch to singing model.
    // - remove_background_noise=true cleans room fan/street noise from live mic before conversion (per docs).
    if (ELEVENLABS_STS_MODEL_ID.includes("voice_changer_v2")) {
      form.append("voice_changer_mode", "speech");
    }
    if (removeBackgroundNoise !== undefined && removeBackgroundNoise !== null) {
      form.append("remove_background_noise", removeBackgroundNoise ? "true" : "false");
    }
    const qs = new URLSearchParams({
      output_format: outputFormat,
      optimize_streaming_latency: "4",
    });
    return fetch(`${ELEVENLABS_API_BASE}${basePath}/${encVoice}/stream?${qs.toString()}`, {
      method: "POST",
      headers: { "xi-api-key": ELEVENLABS_API_KEY },
      body: form,
      signal,
    });
  };

  let outFormat = ELEVENLABS_OUTPUT_FORMAT;
  let resp = await attempt("/v1/voice-changer", outFormat);
  if (resp.status === 404 || resp.status === 410) {
    await resp.arrayBuffer().catch(() => {});
    resp = await attempt("/v1/speech-to-speech", outFormat);
  }
  if (!resp.ok && (outFormat.startsWith("pcm_") || outFormat.startsWith("ulaw_"))) {
    const errText = await resp.text().catch(() => "");
    if (resp.status === 400 || resp.status === 403 || /output_format|pcm|subscription|tier/i.test(errText)) {
      outFormat = "mp3_24000_48";
      resp = await attempt("/v1/voice-changer", outFormat);
      if (resp.status === 404 || resp.status === 410) {
        await resp.arrayBuffer().catch(() => {});
        resp = await attempt("/v1/speech-to-speech", outFormat);
      }
    } else {
      return { resp, outFormat, errText };
    }
  }
  if (!resp.ok) {
    const errText = await resp.text().catch(() => "");
    return { resp, outFormat, errText };
  }
  return { resp, outFormat, errText: "" };
}

async function streamElevenAudioToExpress(req, res, resp, outFormat) {
  const isPcm = outFormat.startsWith("pcm_");
  if (isPcm) {
    const sr = Number(outFormat.split("_")[1]) || 16000;
    res.setHeader("Content-Type", `audio/L16; rate=${sr}; channels=1`);
  } else {
    res.setHeader("Content-Type", "audio/mpeg");
  }
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Accel-Buffering", "no");

  const { Readable } = await import("node:stream");
  const stream = Readable.fromWeb(resp.body);
  stream.on("error", () => {
    try { res.destroy(); } catch { /* ignore */ }
  });
  res.on("close", () => {
    if (!res.writableEnded) {
      try { stream.destroy(); } catch { /* ignore */ }
    }
  });
  stream.pipe(res);
}

// Lightweight status for mobile ElevenLabs voice card — never leaks the API key.
app.get("/api/voice/status", requireToken, (req, res) => {
  res.json({
    engine: "elevenlabs",
    configured: Boolean(ELEVENLABS_API_KEY),
    modelId: ELEVENLABS_STS_MODEL_ID,
    outputFormat: ELEVENLABS_OUTPUT_FORMAT,
    voiceChangerAccess: hasVoiceChangerAccess(req.token),
    credits: getBalance(req.token),
    upgradeMessage: `Voice changer requires a plan of at least ${VOICE_MIN_PURCHASE_CREDITS.toLocaleString()} credits.`,
  });
});

const pcmBodyParser = express.raw({
  type: ["application/octet-stream", "audio/pcm", "audio/L16", "audio/l16"],
  limit: "256kb",
});

// Converts a raw 16kHz Int16 LE mono PCM chunk via ElevenLabs Voice Changer.
// Streams converted audio back progressively so the browser can schedule PCM
// samples immediately without waiting for MP3 encoding or whole-file buffering.
app.post("/api/voice/convert-pcm", requireToken, requireVoiceChangerAccess, pcmBodyParser, async (req, res) => {
  if (!ELEVENLABS_API_KEY) {
    return res.status(503).json({ error: "Voice changer is not configured on the server (missing ELEVENLABS_API_KEY)." });
  }
  const voiceId = String(req.query.voice_id || req.query.voiceId || "").trim();
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(voiceId)) {
    return res.status(400).json({ error: "A valid voice_id query parameter is required." });
  }
  const rawBody = Buffer.isBuffer(req.body) ? req.body : Buffer.from(req.body || []);
  if (rawBody.length < 640) {
    return res.status(400).json({ error: "PCM audio body is too short." });
  }
  const pcmBuffer = rawBody.length % 2 ? rawBody.subarray(0, rawBody.length - 1) : rawBody;
  // Per-chunk noise isolation adds ~600ms per phrase (measured on Starter plan) — off by default because
  // mic capture already uses echoCancellation + noiseSuppression + VAD. Enable via ELEVENLABS_REMOVE_BG_NOISE=true
  // or per-request remove_bg_noise=1 for noisy rooms.
  const envBgNoise = String(process.env.ELEVENLABS_REMOVE_BG_NOISE ?? "false").toLowerCase() === "true";
  const removeBackgroundNoise = req.query.remove_bg_noise !== undefined
    ? (req.query.remove_bg_noise === "1" || req.query.remove_bg_noise === "true")
    : envBgNoise;

  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(new Error("ElevenLabs timeout")), 25000);
  res.on("close", () => {
    if (!res.writableEnded) ac.abort();
  });
  req.on("aborted", () => ac.abort());

  try {
    const { resp, outFormat, errText } = await fetchElevenVoiceChangerStream({
      voiceId,
      audioBuffer: pcmBuffer,
      fileFormat: "pcm_s16le_16",
      removeBackgroundNoise,
      signal: ac.signal,
    });
    if (!resp.ok) {
      console.error("ElevenLabs convert-pcm failed:", resp.status, errText.slice(0, 200));
      let parsed = null;
      try { parsed = JSON.parse(errText); } catch { /* plain text */ }
      // Never forward ElevenLabs 401/403 as app 401/403 (that would log the user out).
      const status = resp.status === 400 || resp.status === 422 || resp.status === 429 ? resp.status : 502;
      return res.status(status).json({
        error: resp.status === 429 ? "ElevenLabs rate/concurrency limit reached — slow down briefly." : "Voice conversion failed",
        detail: formatElevenErrorDetail(parsed, errText.slice(0, 200) || "ElevenLabs rejected the audio clip."),
        upstreamStatus: resp.status,
      });
    }
    res.on("finish", () => clearTimeout(timer));
    await streamElevenAudioToExpress(req, res, resp, outFormat);
  } catch (err) {
    clearTimeout(timer);
    if (res.headersSent || res.writableEnded) {
      try { res.destroy(); } catch { /* ignore */ }
      return;
    }
    const isAbort = err?.name === "AbortError" || ac.signal.aborted;
    res.status(isAbort ? 504 : 500).json({ error: isAbort ? "Voice conversion timed out." : (err?.message || "Voice conversion failed") });
  }
});

const cloneUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 30 * 1024 * 1024 } });

// Creates an Instant Voice Clone from an uploaded audio sample and adds it to
// the ElevenLabs account's voices. Requires a paid ElevenLabs plan with IVC access.
app.post("/api/voice/clone", requireToken, requireVoiceChangerAccess, cloneUpload.single("audio"), async (req, res) => {
  if (!ELEVENLABS_API_KEY) {
    return res.status(503).json({ error: "Voice changer is not configured on the server (missing ELEVENLABS_API_KEY)." });
  }
  if (!req.file || !req.file.buffer?.length) {
    return res.status(400).json({ error: "Please choose an audio recording file first." });
  }
  const name = String(req.body?.name || "").trim().slice(0, 60) || `Voice ${new Date().toISOString().slice(0, 10)}`;
  const removeBgNoise = req.body?.remove_background_noise === "true" || req.body?.remove_background_noise === true;
  const description = String(req.body?.description || "Added from InspireTech mobile voice changer").trim().slice(0, 200);

  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(new Error("Voice cloning timed out")), 180000);
  try {
    const form = new FormData();
    form.append("name", name);
    form.append("description", description);
    form.append("files", new Blob([req.file.buffer], { type: req.file.mimetype || "audio/wav" }), safeElevenFilename(req.file.originalname, "sample.wav"));
    form.append("remove_background_noise", removeBgNoise ? "true" : "false");

    const elRes = await fetch(`${ELEVENLABS_API_BASE}/v1/voices/add`, {
      method: "POST",
      headers: { "xi-api-key": ELEVENLABS_API_KEY },
      body: form,
      signal: ac.signal,
    });
    clearTimeout(timer);
    const data = await elRes.json().catch(() => ({}));
    if (!elRes.ok) {
      const detail = formatElevenErrorDetail(data, `ElevenLabs voice clone failed (HTTP ${elRes.status}).`);
      // Never return 401/403 to our app client — those mean "app token rejected" in App.jsx.
      const status = elRes.status === 400 || elRes.status === 422 ? elRes.status : 502;
      const friendly = elRes.status === 403
        ? `Instant voice cloning via API requires a paid ElevenLabs plan (Starter or higher). ${detail}`
        : detail;
      return res.status(status).json({ error: friendly, detail: friendly, upstreamStatus: elRes.status });
    }
    const requiresVerification = Boolean(data?.requires_verification);
    return res.json({
      voice_id: data?.voice_id || "",
      name,
      requiresVerification,
      warning: requiresVerification
        ? "ElevenLabs flagged this clone for verification (it may match a protected library voice). Verify it in ElevenLabs dashboard before use, or add the suggested library voice."
        : "",
    });
  } catch (err) {
    clearTimeout(timer);
    return res.status(502).json({ error: err?.message || "Could not reach ElevenLabs to create voice clone." });
  }
});

// Short spoken preview of any ElevenLabs voice (works for cloned voices that
// do not have a pre-generated preview_url). Only runs on explicit Preview click.
app.post("/api/voice/preview-tts", requireToken, requireVoiceChangerAccess, async (req, res) => {
  if (!ELEVENLABS_API_KEY) {
    return res.status(503).json({ error: "Voice changer is not configured on the server (missing ELEVENLABS_API_KEY)." });
  }
  const voiceId = String(req.body?.voice_id || "").trim();
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(voiceId)) return res.status(400).json({ error: "A valid voice_id is required." });
  const text = String(req.body?.text || "Hello! This is how my voice sounds on your call.").trim().slice(0, 200) || "Hello!";

  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 30000);
  try {
    const elRes = await fetch(`${ELEVENLABS_API_BASE}/v1/text-to-speech/${encodeURIComponent(voiceId)}/stream?output_format=mp3_24000_48`, {
      method: "POST",
      headers: { "xi-api-key": ELEVENLABS_API_KEY, "Content-Type": "application/json" },
      body: JSON.stringify({ text, model_id: ELEVENLABS_PREVIEW_MODEL_ID }),
      signal: ac.signal,
    });
    clearTimeout(timer);
    if (!elRes.ok) {
      const data = await elRes.json().catch(() => ({}));
      const status = elRes.status === 400 || elRes.status === 422 ? elRes.status : 502;
      return res.status(status).json({ error: formatElevenErrorDetail(data, "Could not generate voice preview.") });
    }
    res.setHeader("Content-Type", "audio/mpeg");
    res.setHeader("Cache-Control", "no-store");
    const { Readable } = await import("node:stream");
    Readable.fromWeb(elRes.body).pipe(res);
  } catch (err) {
    clearTimeout(timer);
    if (!res.headersSent) res.status(502).json({ error: err?.message || "Could not generate voice preview." });
  }
});

// Mints a short-lived ticket for the browser to connect DIRECTLY to
// voice-rt-server's WebSocket (see /voice-rt-server). Same credit check as
// starting a renderer session, since using the real-time voice server is just
// as much "real usage" as the video transformation is.
app.post("/api/voice/rtc-ticket", requireToken, requireVoiceChangerAccess, (req, res) => {
  if (!RTC_TICKET_SECRET) return res.status(500).json({ error: "Real-time voice server is not configured" });
  const credits = getBalance(req.token);
  if (credits <= 0) return res.status(402).json({ error: "Out of credits", credits });
  const ticket = mintRtcTicket(req.token);
  res.json({ ticket, expiresInSeconds: RTC_TICKET_TTL_SECONDS, voiceRtUrl: VOICE_RT_URL || null });
});

// Proxies voice-rt-server's /voices through ledger-backend so the browser
// doesn't hit RunPod directly (avoids CORS) and gets clearer errors when
// the pod is stopped or the URL is stale.
app.get("/api/voice/rtc-voices", requireToken, requireVoiceChangerAccess, async (req, res) => {
  if (!RTC_TICKET_SECRET) {
    return res.status(500).json({ error: "RTC_TICKET_SECRET is not set in ledger-backend/.env" });
  }
  if (!VOICE_RT_URL) {
    return res.status(500).json({
      error: "VOICE_RT_URL is not set in ledger-backend/.env — copy your RunPod URL there (same value as VITE_VOICE_RT_URL).",
    });
  }
  const credits = getBalance(req.token);
  if (credits <= 0) return res.status(402).json({ error: "Out of credits", credits });

  const ticket = mintRtcTicket(req.token);
  try {
    const rtRes = await fetch(`${VOICE_RT_URL}/voices?ticket=${encodeURIComponent(ticket)}`);
    const data = await rtRes.json().catch(() => ({}));

    if (!rtRes.ok) {
      const message =
        rtRes.status === 404
          ? `voice-rt-server returned 404 at ${VOICE_RT_URL} — the RunPod pod is probably stopped or the URL changed. Start the pod and update VOICE_RT_URL / VITE_VOICE_RT_URL.`
          : data.error || `voice-rt-server responded ${rtRes.status}`;
      return res.status(502).json({ error: message, voiceRtUrl: VOICE_RT_URL, status: rtRes.status });
    }

    res.json({ ...data, voiceRtUrl: VOICE_RT_URL });
  } catch (err) {
    res.status(502).json({
      error: `Cannot reach voice-rt-server at ${VOICE_RT_URL}. Is the RunPod pod running?`,
      detail: err.message,
      voiceRtUrl: VOICE_RT_URL,
    });
  }
});

// Proxies voice-rt-server /preview — returns a WAV sample for the selected RVC voice.
app.get("/api/voice/rtc-preview/:voiceId", requireToken, requireVoiceChangerAccess, async (req, res) => {
  if (!RTC_TICKET_SECRET) {
    return res.status(500).json({ error: "RTC_TICKET_SECRET is not set in ledger-backend/.env" });
  }
  if (!VOICE_RT_URL) {
    return res.status(500).json({ error: "VOICE_RT_URL is not set in ledger-backend/.env" });
  }
  const credits = getBalance(req.token);
  if (credits <= 0) return res.status(402).json({ error: "Out of credits", credits });

  const voiceId = req.params.voiceId;
  if (!voiceId) return res.status(400).json({ error: "voiceId is required" });

  const ticket = mintRtcTicket(req.token);
  try {
    const rtRes = await fetch(
      `${VOICE_RT_URL}/preview?voice_id=${encodeURIComponent(voiceId)}&ticket=${encodeURIComponent(ticket)}`
    );
    if (!rtRes.ok) {
      const data = await rtRes.json().catch(() => ({}));
      const message = data.detail || data.error || `voice-rt-server preview failed (${rtRes.status})`;
      return res.status(rtRes.status === 404 ? 404 : 502).json({ error: message });
    }
    res.setHeader("Content-Type", "audio/wav");
    const { Readable } = await import("node:stream");
    Readable.fromWeb(rtRes.body).pipe(res);
  } catch (err) {
    res.status(502).json({
      error: `Cannot reach voice-rt-server at ${VOICE_RT_URL}`,
      detail: err.message,
    });
  }
});

// --- Checkout (purchases) ----------------------------------------------------
// Charge in NGN by default so Flutterwave can offer bank transfer / USSD.
// Keep USD amounts as a fallback when FLUTTERWAVE_CURRENCY=USD.
// NGN tiers must stay in sync with src/pricing.js TOP_UP_OPTIONS.
const TIERS_USD = {
  500: 7,
  1000: 14,
  2000: 28,
  5000: 70,
  10000: 140,
  50000: 700,
};
const TIERS_NGN = {
  500: 11200,
  1000: 22400,
  2000: 44800,
  5000: 112000,
  10000: 224000,
  50000: 1120000,
};

function checkoutAmountForCredits(credits) {
  if (CHECKOUT_CURRENCY === "NGN") return TIERS_NGN[credits];
  if (CHECKOUT_CURRENCY === "USD") return TIERS_USD[credits];
  // Unknown currency: convert from USD list at the configured FX rate.
  const usd = TIERS_USD[credits];
  return usd == null ? undefined : Math.round(usd * NAIRA_PER_DOLLAR);
}

function flutterwavePaymentOptions(currency) {
  switch (String(currency || "").toUpperCase()) {
    case "NGN":
      return "card,ussd,banktransfer,account";
    case "KES":
      return "card,mpesa";
    case "GHS":
      return "card,mobilemoneyghana";
    case "UGX":
      return "card,mobilemoneyuganda";
    case "RWF":
      return "card,mobilemoneyrwanda";
    case "ZAR":
      return "card,account";
    default:
      return "card";
  }
}

app.post("/api/checkout", requireToken, async (req, res) => {
  try {
    if (!FLUTTERWAVE_SECRET_KEY) {
      return res.status(503).json({ error: "Payment provider is not configured on the server." });
    }

    const user = getUser(req.token);
    if (!userAllowsPurchase(user)) {
      return res.status(403).json({
        error:
          "Self-serve top-up is locked on this trial account. Message us on WhatsApp to purchase a real plan — an admin will unlock checkout.",
        ...tierPayload(req.token),
      });
    }

    const { credits, email, phone } = req.body || {};
    const amount = checkoutAmountForCredits(credits);
    if (amount == null) {
      return res.status(400).json({ error: "Invalid credit tier" });
    }

    const checkoutEmail = normalizeCustomerEmail(email || user?.customer_email);
    const checkoutPhone = normalizeCustomerPhone(phone || user?.customer_phone);
    if (!isValidCustomerEmail(checkoutEmail)) {
      return res.status(400).json({
        error: "A valid customer email address is required before checkout.",
      });
    }
    if (!checkoutPhone) {
      return res.status(400).json({
        error: "A customer phone number is required before checkout.",
      });
    }
    saveCustomerContact(req.token, checkoutEmail, checkoutPhone);

    const txRef = `credits_${credits}_${randomUUID()}`;
    const paymentOptions = flutterwavePaymentOptions(CHECKOUT_CURRENCY);

    const flutterwaveRes = await fetch("https://api.flutterwave.com/v3/payments", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${FLUTTERWAVE_SECRET_KEY}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        tx_ref: txRef,
        amount: String(amount),
        currency: CHECKOUT_CURRENCY,
        payment_options: paymentOptions,
        redirect_url: `${FRONTEND_URL}/?checkout=success`,
        customer: {
          email: checkoutEmail,
          phonenumber: checkoutPhone,
        },
        meta: {
          credits: String(credits),
          token: req.token,
          customer_email: checkoutEmail,
          customer_phone: checkoutPhone,
          list_amount: String(amount),
          list_currency: CHECKOUT_CURRENCY,
        },
        customizations: {
          title: "InspireTech Credits",
          description: `${Number(credits).toLocaleString()} live transformation credits`,
          logo: `${FRONTEND_URL}/logo.png`,
        },
      }),
    });

    const data = await flutterwaveRes.json();
    if (data.status !== "success" || !data.data?.link) {
      throw new Error(data.message || "Flutterwave initialization failed");
    }

    console.log(
      `[checkout] ${credits} credits → ${amount} ${CHECKOUT_CURRENCY} (options: ${paymentOptions}) ref ${txRef}`
    );
    res.json({ url: data.data.link, reference: txRef, currency: CHECKOUT_CURRENCY, amount });
  } catch (err) {
    console.error("Checkout initialization failed:", err);
    res.status(500).json({ error: err.message || "Checkout failed" });
  }
});

// Verify-on-return doesn't require the token header — the token travels
// inside the Flutterwave transaction meta instead, since this is
// called right after a redirect where custom headers aren't practical.
app.get("/api/verify/:reference", async (req, res) => {
  try {
    const { reference } = req.params;
    const transactionId = req.query.transaction_id;
    const verified = await verifyFlutterwaveTransaction({ txRef: reference, transactionId });
    const result = creditFromFlutterwaveTransaction(verified);
    res.json(result);
  } catch (err) {
    console.error("Verification failed:", err);
    res.status(500).json({ error: err.message || "Verification failed" });
  }
});

// --- Client presence (online devices for admin dashboard) --------------------
function upsertClientPresence({ token, clientId, platform, userAgent, isTransforming, sessionId }) {
  if (!clientId || !platform) return;
  const now = new Date().toISOString();
  const existing = db
    .prepare("SELECT session_id FROM client_presence WHERE token = ? AND client_id = ?")
    .get(token, clientId);

  // Keep the last ended session id on presence until a new transformation starts —
  // admin can still read final live time / session credits after Stop.
  let resolvedSessionId = null;
  if (isTransforming && sessionId) {
    resolvedSessionId = sessionId;
  } else if (sessionId) {
    resolvedSessionId = sessionId;
  } else if (existing?.session_id) {
    resolvedSessionId = existing.session_id;
  }

  db.prepare(
    `INSERT INTO client_presence (token, client_id, platform, user_agent, last_seen_at, is_transforming, session_id)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(token, client_id) DO UPDATE SET
       platform = excluded.platform,
       user_agent = excluded.user_agent,
       last_seen_at = excluded.last_seen_at,
       is_transforming = excluded.is_transforming,
       session_id = excluded.session_id`
  ).run(
    token,
    clientId,
    platform,
    userAgent ? String(userAgent).slice(0, 240) : null,
    now,
    isTransforming ? 1 : 0,
    resolvedSessionId
  );
}

app.post("/api/presence", requireToken, (req, res) => {
  const { clientId, platform, isTransforming, sessionId } = req.body || {};
  const userAgent = req.headers["user-agent"] || "";
  upsertClientPresence({
    token: req.token,
    clientId,
    platform,
    userAgent,
    isTransforming: Boolean(isTransforming),
    sessionId,
  });
  res.json({ ok: true });
});

// --- Usage sessions (server-authoritative metering) --------------------------
app.post("/api/sessions/start", requireToken, (req, res) => {
  const credits = getBalance(req.token);
  if (credits <= 0) {
    return res.status(402).json({ error: "Out of credits", credits });
  }

  // Defense in depth: if this token somehow already has an active (unended)
  // session — a double-clicked Start button, a tab that closed before
  // calling /end, whatever — close it out properly first.
  // IMPORTANT: cap catch-up. Uncapped wall-clock from last_heartbeat → now
  // wiped entire balances when users started a second transformation.
  const orphaned = db
    .prepare("SELECT * FROM usage_sessions WHERE token = ? AND ended_at IS NULL")
    .all(req.token);
  for (const session of orphaned) {
    const result = applySessionBilling(session.id, req.token, new Date(), {
      endSession: true,
      maxCatchUpSeconds: ORPHAN_SESSION_MAX_CATCHUP_SECONDS,
    });
    console.warn(
      `⚠️  Auto-closed orphaned session (${session.id}) for token ${req.token.slice(0, 8)}...` +
        ` deducted ${result?.creditsToDeduct ?? 0} credits (cap ${ORPHAN_SESSION_MAX_CATCHUP_SECONDS}s).`
    );
  }

  const freshCredits = getBalance(req.token);
  if (freshCredits <= 0) {
    return res.status(402).json({ error: "Out of credits", credits: freshCredits });
  }

  const id = randomUUID();
  const now = new Date().toISOString();
  const { clientId, platform, decartBaselineSeconds } = req.body || {};
  const decartBaseline = Number.isFinite(Number(decartBaselineSeconds))
    ? Math.max(0, Number(decartBaselineSeconds))
    : 0;
  const userAgent = req.headers["user-agent"] || "";
  db.prepare(
    "INSERT INTO usage_sessions (id, token, started_at, last_heartbeat_at, client_platform, client_id, last_decart_seconds) VALUES (?, ?, ?, ?, ?, ?, ?)"
  ).run(id, req.token, now, now, platform || null, clientId || null, decartBaseline);
  upsertClientPresence({
    token: req.token,
    clientId,
    platform,
    userAgent,
    isTransforming: true,
    sessionId: id,
  });
  res.json({ sessionId: id, credits: freshCredits });
});

app.post("/api/sessions/:id/heartbeat", requireToken, (req, res) => {
  const now = new Date();
  const { decartGenerationSeconds } = req.body || {};
  const decartSeconds = Number.isFinite(Number(decartGenerationSeconds))
    ? Math.max(0, Number(decartGenerationSeconds))
    : null;
  const result = applySessionBilling(req.params.id, req.token, now, { decartGenerationSeconds: decartSeconds });
  if (!result) {
    return res.status(404).json({ error: "Session not found or already ended" });
  }
  if (result.alreadyEnded) {
    return res.json({ credits: result.credits, depleted: result.depleted });
  }

  const { clientId, platform } = req.body || {};
  upsertClientPresence({
    token: req.token,
    clientId,
    platform,
    userAgent: req.headers["user-agent"] || "",
    isTransforming: true,
    sessionId: req.params.id,
  });

  res.json({ credits: result.credits, depleted: result.depleted });
});

app.post("/api/sessions/:id/end", requireToken, (req, res) => {
  const now = new Date();
  const { decartGenerationSeconds } = req.body || {};
  const decartSeconds = Number.isFinite(Number(decartGenerationSeconds))
    ? Math.max(0, Number(decartGenerationSeconds))
    : null;
  const result = applySessionBilling(req.params.id, req.token, now, {
    endSession: true,
    decartGenerationSeconds: decartSeconds,
  });
  if (!result) return res.status(404).json({ error: "Session not found" });
  if (result.alreadyEnded) return res.json({ credits: result.credits });

  const { clientId, platform } = req.body || {};
  if (clientId) {
    upsertClientPresence({
      token: req.token,
      clientId,
      platform,
      userAgent: req.headers["user-agent"] || "",
      isTransforming: false,
      sessionId: req.params.id,
    });
  }

  res.json({ credits: result.credits });
});

// --- Vidu S2-Editing: session creation + control WebSocket proxy ------------
const viduSessions = new Map();
const viduWss = new WebSocketServer({ noServer: true, maxPayload: VIDU_MAX_SIGNAL_BYTES });

function viduAuthorization() {
  if (!VIDU_API_KEY) {
    throw Object.assign(new Error("Vidu is not configured on this server."), { statusCode: 503 });
  }
  return `Token ${VIDU_API_KEY}`;
}

function isValidViduImage(value) {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  return (
    /^https?:\/\/\S+$/i.test(trimmed) ||
    /^data:image\/[\w.+-]+;base64,[A-Za-z0-9+/=\s]+$/.test(trimmed) ||
    /^ssupload:\?id=\S+/.test(trimmed)
  );
}

async function viduFetch(route, options = {}) {
  const response = await fetch(`${VIDU_HTTP_ORIGIN}${route}`, {
    ...options,
    signal: AbortSignal.timeout(60000),
    headers: {
      Authorization: viduAuthorization(),
      "Content-Type": "application/json",
      Accept: "application/json",
    },
  });
  const text = await response.text();
  let data = null;
  try {
    data = JSON.parse(text);
  } catch {
    data = null;
  }
  if (!response.ok) {
    const message =
      data?.error?.message || data?.message || data?.reason || `Vidu API returned HTTP ${response.status}.`;
    console.error("Vidu API error:", response.status, message);
    throw Object.assign(new Error(message), { statusCode: response.status });
  }
  if (!data) {
    throw Object.assign(new Error("Vidu API returned invalid JSON."), { statusCode: 502 });
  }
  return data;
}

app.get("/api/vidu/config", requireToken, (_req, res) => {
  res.json({
    has_api_key: Boolean(VIDU_API_KEY),
    host: VIDU_HOST,
    editing_types: [...VIDU_EDITING_TYPES],
  });
});

app.post("/api/vidu/editing/lives", requireToken, async (req, res) => {
  if (!VIDU_API_KEY) {
    return res.status(503).json({ error: "Vidu is not configured on this server." });
  }
  const credits = getBalance(req.token);
  if (credits <= 0) {
    return res.status(402).json({ error: "Out of credits", credits });
  }

  const imageUrl = typeof req.body?.image_url === "string" ? req.body.image_url.trim() : "";
  const editingType = String(req.body?.editing_type || "style_transfer").trim();
  if (!isValidViduImage(imageUrl)) {
    return res.status(400).json({ error: "Provide an image URL or base64 image data URI." });
  }
  if (!VIDU_EDITING_TYPES.has(editingType)) {
    return res
      .status(400)
      .json({ error: `editing_type must be one of: ${[...VIDU_EDITING_TYPES].join(", ")}.` });
  }

  try {
    const data = await viduFetch("/live/s_editing/realtime", {
      method: "POST",
      body: JSON.stringify({ image_url: imageUrl, editing_type: editingType }),
    });
    const liveId = data?.live?.id;
    if (typeof liveId !== "string" || !liveId || !data?.rtc?.token || !data?.render_uid) {
      return res
        .status(502)
        .json({ error: "Vidu response is missing live.id, RTC credentials, or render_uid." });
    }
    const duration = Number(data.live?.live_duration);
    const session = {
      id: liveId,
      renderUid: data.render_uid,
      clientSecret: data.client_secret || null,
      token: req.token,
      proxy: null,
      timer: null,
    };
    session.timer = setTimeout(
      () => {
        try {
          session.proxy?.shutdown(true, true);
        } catch {
          /* ignore */
        }
        viduSessions.delete(liveId);
      },
      ((duration > 0 ? duration : 7200) + 120) * 1000
    );
    session.timer.unref?.();
    viduSessions.set(liveId, session);

    res.json({
      live: data.live,
      rtc: data.rtc,
      render_uid: data.render_uid,
      host: VIDU_HOST,
    });
  } catch (err) {
    res
      .status(err.statusCode || 500)
      .json({ error: err.message || "Could not create the Vidu session." });
  }
});

class ViduControlProxy {
  constructor(client, session) {
    this.client = client;
    this.session = session;
    this.connId = randomUUID();
    this.seqId = 0;
    this.ready = false;
    this.closed = false;
    this.hangupSent = false;
  }

  start() {
    const query = new URLSearchParams({ live_id: this.session.id, conn_id: this.connId });
    if (this.session.clientSecret) query.set("client_secret", this.session.clientSecret);
    this.remote = new WebSocket(`${VIDU_WS_ORIGIN}/live/ws/live/connect?${query}`, {
      headers: { Authorization: viduAuthorization() },
      handshakeTimeout: 15000,
      maxPayload: VIDU_MAX_SIGNAL_BYTES,
    });
    this.client.on("message", (data) => this.handleClientMessage(data));
    this.client.on("close", () => this.shutdown());
    this.client.on("error", () => this.shutdown());
    this.initTimer = setTimeout(
      () => this.fail("Vidu initialization timed out. Create a new session."),
      VIDU_INIT_TIMEOUT_MS
    );
    this.remote.on("open", () => {
      if (this.closed) return;
      this.sendClient({ event: "remote_open" });
      this.sendSignal(1, { conn_init: { version: 1 } });
    });
    this.remote.on("message", (data) => {
      if (this.closed) return;
      const message = safeViduJson(data.toString());
      if (!message) return;
      this.sendClient({ event: "vidu_message", message });
      const ack = message.payload?.conn_init_ack;
      if (message.type === 2 && ack) {
        if (ack.success === true) {
          clearTimeout(this.initTimer);
          this.ready = true;
          this.sendClient({
            event: "on_live",
            live_id: this.session.id,
            render_uid: this.session.renderUid,
          });
        } else if (ack.error_code === "NOT_READY") {
          this.sendClient({ event: "not_ready" });
        } else {
          this.fail(ack.error_msg || ack.error_code || "Vidu initialization failed.");
        }
      }
      if (message.type === 14) {
        this.sendClient({
          event: "switch_error",
          ack: message.payload?.switch_prompt_ack || null,
        });
      }
      if (message.type === 6) {
        this.sendClient({
          event: "server_hangup",
          reason: message.payload?.hangup?.hangup_reason || "unknown",
        });
        this.shutdown(true, false);
      }
    });
    this.remote.on("error", () =>
      this.fail("Vidu WebSocket connection failed. Check the API key, region, and connection.")
    );
    this.remote.on("close", (code) => {
      if (!this.closed) {
        this.sendClient({ event: "remote_closed", code });
        this.shutdown(true, false);
      }
    });
  }

  handleClientMessage(data) {
    if (this.closed) return;
    try {
      const message = safeViduJson(data.toString());
      if (message?.action === "hangup") {
        this.shutdown(true, true);
        return;
      }
      if (!this.ready) {
        throw Object.assign(new Error("Wait for the session to become ready."), { statusCode: 409 });
      }
      if (message?.action === "switch_prompt") {
        const prompt = {};
        if (message.image_url) {
          if (!isValidViduImage(message.image_url)) {
            throw Object.assign(new Error("Provide a valid reference image."), { statusCode: 400 });
          }
          prompt.prompts = [{ type: "image", content: message.image_url }];
        }
        if (message.editing_type !== undefined) {
          const type = String(message.editing_type);
          if (!VIDU_EDITING_TYPES.has(type)) {
            throw Object.assign(new Error("Invalid editing_type."), { statusCode: 400 });
          }
          prompt.editing_type = type;
        }
        if (!Object.keys(prompt).length) {
          throw Object.assign(new Error("Provide a new image or editing type."), {
            statusCode: 400,
          });
        }
        this.sendSignal(13, { switch_prompt: prompt });
        this.sendClient({ event: "switch_prompt_sent" });
        return;
      }
      throw Object.assign(new Error("Unsupported action."), { statusCode: 400 });
    } catch (error) {
      this.sendClient({ event: "action_error", message: error.message });
    }
  }

  sendSignal(type, payload) {
    if (this.remote?.readyState === WebSocket.OPEN) {
      this.remote.send(
        JSON.stringify({
          type,
          live_id: this.session.id,
          conn_id: this.connId,
          seq_id: ++this.seqId,
          payload,
        })
      );
    }
  }

  sendClient(message) {
    if (this.client.readyState === WebSocket.OPEN) this.client.send(JSON.stringify(message));
  }

  fail(message) {
    if (this.closed) return;
    this.sendClient({ event: "fatal", message });
    this.shutdown(true, true);
  }

  shutdown(closeClient = false, hangup = true) {
    if (this.closed) return;
    if (hangup && !this.hangupSent) {
      this.sendSignal(5, { hangup: { hangup_reason: "user_end" } });
      this.hangupSent = true;
    }
    this.closed = true;
    clearTimeout(this.initTimer);
    if (this.remote?.readyState < WebSocket.CLOSING) {
      try {
        this.remote.close(1000, "session ended");
      } catch {
        /* ignore */
      }
    }
    if (closeClient && this.client.readyState < WebSocket.CLOSING) {
      try {
        this.client.close(1000, "session ended");
      } catch {
        /* ignore */
      }
    }
    clearTimeout(this.session.timer);
    viduSessions.delete(this.session.id);
  }
}

function safeViduJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

const callAudioBridge = createCallAudioBridge({
  getUser,
  normalizeAccessToken,
  isPlatformRevoked,
});

function handleViduUpgrade(request, socket, head) {
  if (callRooms.handleUpgrade(request, socket, head)) return;
  if (callAudioBridge.handleUpgrade(request, socket, head)) return;
  let url;
  try {
    url = new URL(request.url, "http://localhost");
  } catch {
    socket.destroy();
    return;
  }
  if (url.pathname !== "/api/vidu/ws/live") {
    socket.destroy();
    return;
  }
  // Browsers cannot set headers on WebSocket, so the access token travels as a
  // query param. The privileged Vidu key + client_secret stay server-side.
  const liveId = url.searchParams.get("live_id") || "";
  const token = normalizeAccessToken(url.searchParams.get("token"));
  const session = viduSessions.get(liveId);
  const user = token ? getUser(token) : null;
  if (!session || !user || Number(user.revoked) === 1 || session.token !== token || session.proxy) {
    socket.end("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
    return;
  }
  viduWss.handleUpgrade(request, socket, head, (client) => {
    const proxy = new ViduControlProxy(client, session);
    session.proxy = proxy;
    proxy.start();
  });
}

const httpServer = app.listen(PORT, () => {
  console.log(`Credit ledger backend listening on http://localhost:${PORT}`);
  console.log(`Admin page: http://localhost:${PORT}/admin.html`);
  console.log(
    `Billing: ${effectiveCreditsPerSecond().toFixed(2)} credits/s (500 credits ≈ ${Math.round(LIVE_SECONDS_PER_500_CREDITS / 60)} min live)`
  );
  console.log(
    `Checkout currency: ${CHECKOUT_CURRENCY}` +
      (CHECKOUT_CURRENCY === "NGN"
        ? " (card / USSD / bank transfer)"
        : " — set FLUTTERWAVE_CURRENCY=NGN for Nigerian bank transfer")
  );
  console.log(
    VIDU_API_KEY
      ? `Vidu editing engine: enabled (${VIDU_HOST})`
      : `Vidu editing engine: disabled (set VIDU_API_KEY + VIDU_HOST)`
  );
});

httpServer.on("upgrade", handleViduUpgrade);


