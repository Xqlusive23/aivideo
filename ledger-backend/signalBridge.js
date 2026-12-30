// signalBridge.js — native Signal account + messaging bridge.
// Two supported modes:
//  A) External mode (SIGNAL_EXTERNAL_URL set): talks to a `signal-cli-rest-api`
//     instance (separate container/host with its own disk & storage) via REST.
//  B) Local daemon mode: runs `signal-cli` Java daemon locally via JSON-RPC TCP.
//     Auto-bootstraps Java 25 + signal-cli on local machines (budget-guarded on Linux
//     cloud so it never exhausts the container's ephemeral disk).

import { spawn, execFile } from "node:child_process";
import { promisify } from "node:util";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import { fileURLToPath } from "node:url";
import QRCode from "qrcode";
import { APP_RUNTIMES_DIR, extractTarGzUrl, getFreeMb, attachSafeLogStream } from "./runtimePaths.js";

const runFile = promisify(execFile);
const ROOT_DIR = path.dirname(fileURLToPath(import.meta.url));
const IS_WIN = process.platform === "win32";

const EXTERNAL_BASE = String(process.env.SIGNAL_EXTERNAL_URL || "").replace(/\/$/, "");
const RUNTIME_DIR = process.env.SIGNAL_RUNTIME_DIR || (IS_WIN
  ? path.join(ROOT_DIR, "signal-runtime")
  : path.join(APP_RUNTIMES_DIR, "signal"));

const DB_ABS_PATH = path.resolve(process.cwd(), process.env.DB_PATH || "ledger.db");
const CONFIG_DIR = process.env.SIGNAL_CONFIG_DIR || path.join(path.dirname(DB_ABS_PATH), "signal_data");

const TCP_PORT = Number(process.env.SIGNAL_CLI_TCP_PORT || 17888);
const SIGNAL_CLI_VERSION = "0.14.11";

let daemonChild = null;
let ensurePromise = null;
let daemonReady = false;
let lastDaemonError = "";

let socket = null;
let socketConnecting = false;
let reqSeq = 1;
const pending = new Map();

const linkJobs = new Map(); // token -> { status, qrDataUrl, error, knownAccounts, startedAt }
const messageCache = new Map(); // `${identifier}|${chatId}` -> [ { id, out, text, date } ]
const chatMetaCache = new Map(); // `${identifier}|${chatId}` -> { lastMessage, lastDate, unreadCount, name }
const externalPollers = new Set(); // identifiers with an active receive poller

function log(...args) {
  console.log("[signal]", ...args);
}

function cacheKey(identifier, chatId) {
  return `${identifier}|${chatId}`;
}

function asArray(res, keys = []) {
  if (Array.isArray(res)) return res;
  if (res && typeof res === "object") {
    for (const k of [...keys, "results", "items", "data", "messages"]) {
      if (Array.isArray(res[k])) return res[k];
    }
  }
  return [];
}

function pushCachedMessage(identifier, chatId, entry, nameHint, groupId) {
  if (!chatId || !entry.text) return;
  const k = cacheKey(identifier, chatId);
  if (!messageCache.has(k)) messageCache.set(k, []);
  const list = messageCache.get(k);
  if (list.some((m) => m.id === entry.id)) return;
  list.push(entry);
  list.sort((a, b) => a.date - b.date);
  while (list.length > 60) list.shift();
  const prev = chatMetaCache.get(k) || {};
  chatMetaCache.set(k, {
    ...prev,
    name: prev.name || nameHint || "",
    isGroup: Boolean(groupId) || prev.isGroup || false,
    groupId: groupId || prev.groupId || "",
    lastMessage: entry.text,
    lastDate: entry.date,
    unreadCount: entry.out ? (prev.unreadCount || 0) : (prev.unreadCount || 0) + 1,
  });
}

function ingestEnvelope(identifier, env) {
  if (!identifier || !env) return;
  const dm = env.dataMessage;
  const sent = env.syncMessage?.sentMessage;
  const groupId = dm?.groupInfo?.groupId || dm?.groupV1?.groupId || sent?.groupInfo?.groupId || env.groupInfo?.groupId || null;

  if (dm && (dm.message || dm.attachments?.length)) {
    const sender = env.sourceNumber || env.source || env.sourceUuid || "Unknown";
    const chatId = groupId ? String(groupId) : String(sender);
    pushCachedMessage(identifier, chatId, {
      id: `${env.timestamp || Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      out: false,
      text: dm.message || "Attachment",
      date: Number(env.timestamp || Date.now()),
    }, env.sourceName || "", groupId);
  } else if (sent && (sent.message || sent.attachments?.length)) {
    const dest = sent.destination || sent.destinationNumber || sent.destinationUuid || "";
    const chatId = groupId ? String(groupId) : String(dest);
    pushCachedMessage(identifier, chatId, {
      id: `${env.timestamp || Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      out: true,
      text: sent.message || "Attachment",
      date: Number(sent.timestamp || env.timestamp || Date.now()),
    }, "", groupId);
  }
}

function handleRpcNotification(msg) {
  const p = msg?.params || {};
  const env = p.envelope || p.result?.envelope || p.result?.result?.envelope;
  const acct = p.account || p.result?.account || p.result?.result?.account || "";
  if (env && acct) ingestEnvelope(String(acct), env);
}

// === Local TCP JSON-RPC client (local daemon mode) ===
function connectRpc() {
  if (socket || socketConnecting || EXTERNAL_BASE) return;
  socketConnecting = true;
  const s = net.createConnection({ host: "127.0.0.1", port: TCP_PORT });
  let buf = "";
  s.on("connect", () => { socketConnecting = false; socket = s; });
  s.on("data", (chunk) => {
    buf += chunk.toString("utf8");
    const lines = buf.split("\n");
    buf = lines.pop() || "";
    if (buf.length > 5 * 1024 * 1024) buf = "";
    for (const line of lines) {
      if (!line.trim()) continue;
      let msg;
      try { msg = JSON.parse(line); } catch { continue; }
      if (msg.id && pending.has(msg.id)) {
        const p = pending.get(msg.id);
        clearTimeout(p.timer);
        pending.delete(msg.id);
        if (msg.error) p.reject(new Error(msg.error.message || `Signal RPC error ${msg.error.code}`));
        else p.resolve(msg.result);
      } else if (msg.method) {
        handleRpcNotification(msg);
      }
    }
  });
  const onEnd = () => {
    if (socket === s) socket = null;
    socketConnecting = false;
    for (const [id, p] of pending.entries()) {
      clearTimeout(p.timer);
      p.reject(new Error("signal-cli daemon connection closed."));
      pending.delete(id);
    }
    if (daemonChild && daemonChild.exitCode === null) setTimeout(connectRpc, 2000);
  };
  s.on("error", () => {});
  s.on("close", onEnd);
}

function rpc(method, params = {}, timeoutMs = 45000) {
  return new Promise((resolve, reject) => {
    if (!socket) {
      connectRpc();
      return reject(new Error("Signal daemon is connecting, please try again in a moment."));
    }
    const id = String(reqSeq++);
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error(`Signal ${method} timed out.`));
    }, timeoutMs);
    pending.set(id, { resolve, reject, timer });
    try {
      socket.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    } catch (e) {
      clearTimeout(timer);
      pending.delete(id);
      reject(e);
    }
  });
}

// === Runtime bootstrap (local daemon mode only) ===
function parseJavaMajor(output) {
  const m = String(output).match(/version\s+"(\d+)/i);
  return m ? Number(m[1]) : 0;
}

async function isJava25OrNewer(javaBin) {
  try {
    const r = await runFile(javaBin, ["-version"], { timeout: 10000 });
    return parseJavaMajor(`${r.stdout || ""} ${r.stderr || ""}`) >= 25;
  } catch (e) {
    return parseJavaMajor(`${e?.stdout || ""} ${e?.stderr || ""}`) >= 25;
  }
}

async function findLocalJava25() {
  const candidates = [];
  if (process.env.JAVA_HOME) candidates.push(path.join(process.env.JAVA_HOME, "bin", IS_WIN ? "java.exe" : "java"));
  if (IS_WIN) {
    candidates.push("C:\\Program Files\\Android\\Android Studio\\jbr\\bin\\java.exe");
    for (const rootDir of ["C:\\Program Files\\Eclipse Adoptium", "C:\\Program Files\\Java", "C:\\Program Files\\Microsoft"]) {
      try {
        for (const sub of fs.readdirSync(rootDir)) candidates.push(path.join(rootDir, sub, "bin", "java.exe"));
      } catch { /* ignore */ }
    }
  }
  candidates.push("java");
  for (const c of candidates) {
    if (c !== "java" && !fs.existsSync(c)) continue;
    if (await isJava25OrNewer(c)) return c;
  }
  return null;
}

async function ensureJava25() {
  const local = await findLocalJava25();
  if (local) return local;

  fs.mkdirSync(RUNTIME_DIR, { recursive: true });
  const jreDir = path.join(RUNTIME_DIR, "jre25");
  const bundledJava = path.join(jreDir, "bin", IS_WIN ? "java.exe" : "java");
  if (fs.existsSync(bundledJava) && (await isJava25OrNewer(bundledJava))) return bundledJava;

  const freeBefore = getFreeMb(RUNTIME_DIR);
  if (freeBefore >= 0 && freeBefore < 600) {
    throw new Error(`Not enough free disk for Signal Java runtime (${freeBefore}MB). Set SIGNAL_EXTERNAL_URL to a signal-cli-rest-api service.`);
  }

  log("Downloading Temurin JRE 25 for Signal runtime...");
  const archSlug = process.arch === "arm64" ? "aarch64" : "x64";
  const jreUrl = `https://github.com/adoptium/temurin25-binaries/releases/download/jdk-25.0.5.1%2B2/OpenJDK25U-jre_${archSlug}_linux_hotspot_25.0.5.1_2.tar.gz`;
  await extractTarGzUrl(jreUrl, jreDir, 1);
  if (!(await isJava25OrNewer(bundledJava))) throw new Error("Bundled JRE 25 failed verification.");
  return bundledJava;
}

async function ensureSignalCli() {
  fs.mkdirSync(RUNTIME_DIR, { recursive: true });
  let cliHome = fs.readdirSync(RUNTIME_DIR).find((d) =>
    d.startsWith("signal-cli-") && fs.existsSync(path.join(RUNTIME_DIR, d, "lib"))
  );
  if (cliHome) return path.join(RUNTIME_DIR, cliHome, "lib", "*");

  const freeBefore = getFreeMb(RUNTIME_DIR);
  if (freeBefore >= 0 && freeBefore < 450) {
    throw new Error(`Not enough free disk for signal-cli (${freeBefore}MB). Set SIGNAL_EXTERNAL_URL to a signal-cli-rest-api service.`);
  }
  log(`Downloading signal-cli ${SIGNAL_CLI_VERSION} runtime...`);
  const url = `https://github.com/AsamK/signal-cli/releases/download/v${SIGNAL_CLI_VERSION}/signal-cli-${SIGNAL_CLI_VERSION}.tar.gz`;
  await extractTarGzUrl(url, RUNTIME_DIR, 0);
  cliHome = fs.readdirSync(RUNTIME_DIR).find((d) =>
    d.startsWith("signal-cli-") && fs.existsSync(path.join(RUNTIME_DIR, d, "lib"))
  );
  if (!cliHome) throw new Error("signal-cli did not unpack correctly.");
  return path.join(RUNTIME_DIR, cliHome, "lib", "*");
}

async function startDaemon(javaBin, classpath) {
  daemonReady = false;
  fs.mkdirSync(CONFIG_DIR, { recursive: true });
  const logPath = path.join(os.tmpdir(), "signal-sidecar.log");
  const logStream = attachSafeLogStream(fs.createWriteStream(logPath, { flags: "a" }));

  daemonChild = spawn(javaBin, [
    "-cp", classpath,
    "org.asamk.signal.Main",
    "--config", CONFIG_DIR,
    "daemon",
    "--tcp", `127.0.0.1:${TCP_PORT}`,
    "--receive-mode", "on-start",
  ], {
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
    env: { ...process.env },
  });
  daemonChild.stdout?.pipe(logStream);
  daemonChild.stderr?.pipe(logStream);
  daemonChild.on("exit", (code) => {
    daemonReady = false;
    log(`signal-cli daemon exited (code ${code}).`);
  });

  for (let i = 0; i < 120; i++) {
    await new Promise((r) => setTimeout(r, 500));
    if (!daemonChild || daemonChild.exitCode !== null) {
      throw new Error("signal-cli daemon exited during startup. Check signal-sidecar.log.");
    }
    const ok = await new Promise((resolve) => {
      const s = net.createConnection({ host: "127.0.0.1", port: TCP_PORT });
      s.once("connect", () => { s.destroy(); resolve(true); });
      s.once("error", () => { resolve(false); });
    });
    if (ok) {
      daemonReady = true;
      connectRpc();
      log(`signal-cli daemon running on 127.0.0.1:${TCP_PORT}`);
      return;
    }
  }
  throw new Error("signal-cli daemon did not start listening in time.");
}

async function ensureDaemon() {
  if (EXTERNAL_BASE) {
    // External mode — verify reachability only
    const r = await fetch(`${EXTERNAL_BASE}/v1/health`, { signal: AbortSignal.timeout(8000) }).catch(() => null);
    daemonReady = Boolean(r && r.ok);
    lastDaemonError = daemonReady ? "" : `External Signal REST service at ${EXTERNAL_BASE} is unreachable.`;
    if (!daemonReady) throw new Error(lastDaemonError);
    return;
  }
  if (daemonReady && daemonChild && daemonChild.exitCode === null) return;
  if (ensurePromise) return ensurePromise;
  ensurePromise = (async () => {
    if (!IS_WIN) {
      const freeTmp = getFreeMb(os.tmpdir());
      if (freeTmp >= 0 && freeTmp < 800) {
        throw new Error(`Ephemeral disk budget too small for local Signal runtime (${freeTmp}MB free). Deploy bbernhard/signal-cli-rest-api separately and set SIGNAL_EXTERNAL_URL.`);
      }
    }
    const javaBin = await ensureJava25();
    const classpath = await ensureSignalCli();
    await startDaemon(javaBin, classpath);
  })().finally(() => {
    ensurePromise = null;
  });
  return ensurePromise;
}

export function getSignalBridgeState() {
  if (daemonReady) return EXTERNAL_BASE ? "external_ready" : "ready";
  if (ensurePromise) return "installing";
  if (!IS_WIN && !EXTERNAL_BASE && lastDaemonError.includes("SIGNAL_EXTERNAL_URL")) return "external_required";
  return "stopped";
}

export function getSignalDiagnostics() {
  return {
    signalDaemon: getSignalBridgeState(),
    signalLastError: String(lastDaemonError || "").slice(0, 240),
    runtimeFreeMb: getFreeMb(IS_WIN ? ROOT_DIR : APP_RUNTIMES_DIR),
    dbDiskFreeMb: getFreeMb(path.dirname(DB_ABS_PATH)),
  };
}

// === Shared helpers for both modes ===
function dbRowForToken(db, token) {
  return db.prepare("SELECT identifier, label FROM signal_sessions WHERE token = ?").get(token);
}

function rowLabel(db, token) {
  try { return dbRowForToken(db, token)?.label || ""; } catch { return ""; }
}

function startExternalReceivePoller(identifier) {
  if (!EXTERNAL_BASE || !identifier || externalPollers.has(identifier)) return;
  externalPollers.add(identifier);
  const tick = async () => {
    try {
      const r = await fetch(
        `${EXTERNAL_BASE}/v1/receive/${encodeURIComponent(identifier)}?timeout=1&ignore_attachments=true`,
        { signal: AbortSignal.timeout(10000) }
      );
      if (r.ok) {
        const data = await r.json().catch(() => null);
        const list = Array.isArray(data) ? data : data && (data.envelope || data.dataMessage || data.syncMessage) ? [data] : asArray(data, ["messages"]);
        for (const item of list) {
          const env = item?.envelope || item;
          if (env) ingestEnvelope(identifier, env);
        }
      }
    } catch { /* transient */ }
  };
  void tick();
  const id = setInterval(tick, 4000);
  id.unref?.();
}

export function registerSignalRoutes(app, { db, requireToken }) {
  db.exec(`CREATE TABLE IF NOT EXISTS signal_sessions (
    token TEXT PRIMARY KEY,
    identifier TEXT NOT NULL,
    label TEXT DEFAULT '',
    created_at INTEGER NOT NULL
  )`);

  const warmupAttempt = (n) => {
    void ensureDaemon().then(() => { if (!EXTERNAL_BASE) lastDaemonError = ""; }).catch((e) => {
      lastDaemonError = e?.message || String(e);
      console.warn(`[signal] Warmup attempt ${n} failed:`, lastDaemonError);
      if (n < 3 && !lastDaemonError.includes("SIGNAL_EXTERNAL_URL")) {
        setTimeout(() => warmupAttempt(n + 1), 20000);
      }
    });
  };
  warmupAttempt(1);

  const getLinkedIdentifier = async (token) => {
    await ensureDaemon();
    const row = dbRowForToken(db, token);
    if (!row?.identifier) return null;
    if (EXTERNAL_BASE) {
      const r = await fetch(`${EXTERNAL_BASE}/v1/accounts`, { signal: AbortSignal.timeout(12000) });
      const list = r.ok ? asArray(await r.json().catch(() => []), ["accounts"]) : [];
      const ids = list.map((a) => String(a.number || a.aci || a));
      if (!ids.includes(row.identifier)) {
        db.prepare("DELETE FROM signal_sessions WHERE token = ?").run(token);
        return null;
      }
      startExternalReceivePoller(row.identifier);
      return row.identifier;
    }
    const accounts = asArray(await rpc("listAccounts", {}, 15000), ["accounts"]);
    const exists = accounts.some((a) => (a.aci && a.aci === row.identifier) || (a.number && a.number === row.identifier));
    if (!exists) {
      db.prepare("DELETE FROM signal_sessions WHERE token = ?").run(token);
      return null;
    }
    return row.identifier;
  };

  app.get("/api/signal/status", requireToken, async (req, res) => {
    try {
      const linkJob = linkJobs.get(req.token);
      const identifier = await getLinkedIdentifier(req.token).catch(() => null);
      const runtimeState = getSignalBridgeState();
      if (!identifier) {
        return res.json({
          configured: true,
          connected: false,
          runtime: runtimeState,
          linkStatus: linkJob?.status || "",
          qrDataUrl: linkJob?.status === "waiting" ? linkJob.qrDataUrl : "",
          error: linkJob?.status === "error" ? linkJob.error : (!daemonReady ? lastDaemonError : ""),
        });
      }
      return res.json({
        configured: true,
        connected: true,
        runtime: runtimeState,
        phone: identifier.startsWith("+") ? identifier : "",
        identifier,
        label: rowLabel(db, req.token),
        linkStatus: "linked",
      });
    } catch (e) {
      return res.status(502).json({ error: e.message || "Signal status check failed." });
    }
  });

  app.post("/api/signal/link/start", requireToken, async (req, res) => {
    try {
      await ensureDaemon();
      const existing = linkJobs.get(req.token);
      if (existing?.status === "waiting" && Date.now() - existing.startedAt < 90000) {
        return res.json({ ok: true, qrDataUrl: existing.qrDataUrl });
      }

      if (EXTERNAL_BASE) {
        const beforeRes = await fetch(`${EXTERNAL_BASE}/v1/accounts`, { signal: AbortSignal.timeout(12000) });
        const beforeList = beforeRes.ok ? asArray(await beforeRes.json().catch(() => []), ["accounts"]) : [];
        const knownAccounts = new Set(beforeList.map((a) => String(a.number || a.aci || a)));
        const r = await fetch(`${EXTERNAL_BASE}/v1/qrcodelink/raw?device_name=InspireTech`, {
          signal: AbortSignal.timeout(30000),
        });
        const rawText = (await r.text()).trim();
        if (!r.ok) throw new Error(rawText || `QR link failed (HTTP ${r.status}).`);
        let uri = rawText;
        try { const j = JSON.parse(rawText); uri = typeof j === "string" ? j : (j?.deviceLinkUri || rawText); } catch { /* plain text uri */ }
        const qrDataUrl = await QRCode.toDataURL(uri, { width: 320, margin: 1 });
        linkJobs.set(req.token, { status: "waiting", qrDataUrl, error: "", knownAccounts, startedAt: Date.now() });

        void (async () => {
          for (let i = 0; i < 50; i++) {
            await new Promise((s) => setTimeout(s, 2500));
            const job = linkJobs.get(req.token);
            if (!job || job.status !== "waiting" || job.knownAccounts !== knownAccounts) return;
            try {
              const ar = await fetch(`${EXTERNAL_BASE}/v1/accounts`, { signal: AbortSignal.timeout(10000) });
              const list = ar.ok ? asArray(await ar.json().catch(() => []), ["accounts"]) : [];
              const fresh = list.map((a) => String(a.number || a.aci || a)).find((id) => id && !knownAccounts.has(id));
              if (fresh) {
                db.prepare(
                  "INSERT INTO signal_sessions (token, identifier, label, created_at) VALUES (?,?,?,?) " +
                  "ON CONFLICT(token) DO UPDATE SET identifier=excluded.identifier, label=excluded.label"
                ).run(req.token, fresh, fresh, Date.now());
                linkJobs.set(req.token, { status: "linked", qrDataUrl: "", error: "", startedAt: Date.now() });
                startExternalReceivePoller(fresh);
                return;
              }
            } catch { /* keep polling */ }
          }
          const job = linkJobs.get(req.token);
          if (job && job.status === "waiting" && job.knownAccounts === knownAccounts) {
            linkJobs.set(req.token, { status: "error", qrDataUrl: "", error: "Signal QR expired or was not scanned in time. Tap Refresh QR.", startedAt: Date.now() });
          }
        })();
        return res.json({ ok: true, qrDataUrl });
      }

      const linkRes = await rpc("startLink", { deviceName: "InspireTech" }, 30000);
      const uri = linkRes?.deviceLinkUri;
      if (!uri) throw new Error("signal-cli did not return a link URI.");
      const qrDataUrl = await QRCode.toDataURL(uri, { width: 320, margin: 1 });
      const jobTag = { status: "waiting", qrDataUrl, uri, error: "", startedAt: Date.now() };
      linkJobs.set(req.token, jobTag);

      void (async () => {
        try {
          const fin = await rpc("finishLink", { deviceLinkUri: uri, deviceName: "InspireTech" }, 165000);
          const identifier = String(fin?.number || fin?.aci || "");
          if (!identifier) throw new Error("Linked account identifier missing.");
          const label = fin?.number ? String(fin.number) : "Signal account";
          db.prepare(
            "INSERT INTO signal_sessions (token, identifier, label, created_at) VALUES (?,?,?,?) " +
            "ON CONFLICT(token) DO UPDATE SET identifier=excluded.identifier, label=excluded.label"
          ).run(req.token, identifier, label, Date.now());
          if (linkJobs.get(req.token) === jobTag) linkJobs.set(req.token, { status: "linked", qrDataUrl: "", uri: "", error: "", startedAt: Date.now() });
          try { await rpc("sendSyncRequest", { account: identifier }, 20000); } catch { /* optional sync */ }
        } catch (e) {
          if (linkJobs.get(req.token) === jobTag) {
            linkJobs.set(req.token, { status: "error", qrDataUrl: "", uri: "", error: e.message || "Signal linking failed or timed out.", startedAt: Date.now() });
          }
        }
      })();

      return res.json({ ok: true, qrDataUrl });
    } catch (e) {
      return res.status(500).json({ error: e.message || "Could not start Signal linking." });
    }
  });

  app.post("/api/signal/unlink", requireToken, async (req, res) => {
    try {
      const row = dbRowForToken(db, req.token);
      if (row?.identifier) {
        for (const k of Array.from(messageCache.keys())) if (k.startsWith(`${row.identifier}|`)) messageCache.delete(k);
        for (const k of Array.from(chatMetaCache.keys())) if (k.startsWith(`${row.identifier}|`)) chatMetaCache.delete(k);
      }
      db.prepare("DELETE FROM signal_sessions WHERE token = ?").run(req.token);
      linkJobs.delete(req.token);
      return res.json({ ok: true });
    } catch (e) {
      return res.status(500).json({ error: e.message || "Could not disconnect Signal." });
    }
  });

  app.get("/api/signal/chats", requireToken, async (req, res) => {
    try {
      const identifier = await getLinkedIdentifier(req.token);
      if (!identifier) return res.status(401).json({ error: "Signal account not linked." });

      const out = [];
      const seen = new Set();
      if (EXTERNAL_BASE) {
        const cr = await fetch(`${EXTERNAL_BASE}/v1/contacts/${encodeURIComponent(identifier)}`, { signal: AbortSignal.timeout(20000) });
        const contacts = cr.ok ? asArray(await cr.json().catch(() => []), ["contacts"]) : [];
        for (const c of contacts) {
          const id = String(c.number || c.uuid || "");
          if (!id || seen.has(id)) continue;
          seen.add(id);
          const meta = chatMetaCache.get(cacheKey(identifier, id)) || {};
          const name = c.name || meta.name || c.profile_name || [c.given_name, c.lastname].filter(Boolean).join(" ") || c.nickname || (c.number ? `+${String(c.number).replace(/^\+/, "")}` : "Contact");
          out.push({ id, name, isGroup: false, lastMessage: meta.lastMessage || "", lastDate: meta.lastDate || 0, unreadCount: meta.unreadCount || 0 });
        }
        const gr = await fetch(`${EXTERNAL_BASE}/v1/groups/${encodeURIComponent(identifier)}`, { signal: AbortSignal.timeout(20000) });
        const groups = gr.ok ? asArray(await gr.json().catch(() => []), ["groups"]) : [];
        for (const g of groups) {
          const gid = String(g.id || "");
          if (!gid || seen.has(gid)) continue;
          seen.add(gid);
          const meta = chatMetaCache.get(cacheKey(identifier, gid)) || {};
          out.push({ id: gid, name: g.name || "Signal group", isGroup: true, lastMessage: meta.lastMessage || "", lastDate: meta.lastDate || 0, unreadCount: meta.unreadCount || 0 });
        }
      } else {
        const contactsRes = await rpc("listContacts", { account: identifier }, 30000).catch(() => []);
        for (const c of asArray(contactsRes, ["contacts"])) {
          const id = String(c.number || c.aci || c.id || "");
          if (!id || seen.has(id)) continue;
          seen.add(id);
          const meta = chatMetaCache.get(cacheKey(identifier, id)) || {};
          const fullName = [c.givenName, c.familyName].filter(Boolean).join(" ");
          const name = c.name || meta.name || fullName || c.nickname || (c.number ? `+${String(c.number).replace(/^\+/, "")}` : "Contact");
          out.push({ id, name, isGroup: false, lastMessage: meta.lastMessage || "", lastDate: meta.lastDate || 0, unreadCount: meta.unreadCount || 0 });
        }
        const groupsRes = await rpc("listGroups", { account: identifier }, 30000).catch(() => []);
        for (const g of asArray(groupsRes, ["groups"])) {
          const gid = String(g.id || g.groupId || "");
          if (!gid || seen.has(gid)) continue;
          seen.add(gid);
          const meta = chatMetaCache.get(cacheKey(identifier, gid)) || {};
          out.push({ id: gid, name: g.name || meta.name || "Signal group", isGroup: true, lastMessage: meta.lastMessage || "", lastDate: meta.lastDate || 0, unreadCount: meta.unreadCount || 0 });
        }
      }

      for (const [k, meta] of chatMetaCache.entries()) {
        if (!k.startsWith(`${identifier}|`)) continue;
        const cid = k.slice(identifier.length + 1);
        if (seen.has(cid)) continue;
        seen.add(cid);
        out.push({ id: cid, name: meta.name || (cid.startsWith("+") ? cid : meta.isGroup ? "Group" : "Conversation"), isGroup: Boolean(meta.isGroup), lastMessage: meta.lastMessage || "", lastDate: meta.lastDate || 0, unreadCount: meta.unreadCount || 0 });
      }

      out.sort((a, b) => (b.lastDate || 0) - (a.lastDate || 0));
      return res.json({ ok: true, chats: out.slice(0, 150) });
    } catch (e) {
      return res.status(502).json({ error: e.message || "Could not load Signal chats." });
    }
  });

  app.get("/api/signal/messages", requireToken, async (req, res) => {
    const identifier = dbRowForToken(db, req.token)?.identifier;
    const chatId = String(req.query.chatId || "");
    if (!identifier) return res.status(401).json({ error: "Signal not linked." });
    const list = messageCache.get(cacheKey(identifier, chatId)) || [];
    return res.json({ ok: true, messages: list.slice(-50).map((m) => ({ id: m.id, out: m.out, text: m.text, date: m.date })) });
  });

  app.post("/api/signal/send-message", requireToken, async (req, res) => {
    try {
      const identifier = await getLinkedIdentifier(req.token);
      if (!identifier) return res.status(401).json({ error: "Signal not linked." });
      const chatId = String(req.body?.chatId || "").trim();
      const message = String(req.body?.message || "").trim();
      const isGroup = Boolean(req.body?.isGroup);
      if (!chatId || !message) return res.status(400).json({ error: "Message cannot be empty." });
      const text = message.slice(0, 4000);

      if (EXTERNAL_BASE) {
        const r = await fetch(`${EXTERNAL_BASE}/v2/send`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            number: identifier,
            message: text,
            recipients: [isGroup ? `group.${chatId}` : chatId],
          }),
          signal: AbortSignal.timeout(35000),
        });
        if (!r.ok) {
          const body = await r.json().catch(() => ({}));
          throw new Error(body.error || body.message || `Signal send failed (HTTP ${r.status}).`);
        }
      } else {
        const params = { account: identifier, message: text };
        if (isGroup) params.groupId = chatId;
        else params.recipient = chatId;
        await rpc("send", params, 35000);
      }

      pushCachedMessage(identifier, chatId, {
        id: `local-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        out: true,
        text,
        date: Date.now(),
      });
      return res.json({ ok: true });
    } catch (e) {
      return res.status(502).json({ error: e.message || "Failed to send Signal message." });
    }
  });

  process.once("exit", () => {
    try { if (daemonChild) daemonChild.kill(); } catch { /* ignore */ }
  });
}
