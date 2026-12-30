// signalBridge.js — native Signal account + messaging bridge using signal-cli daemon.
// - Bootstraps signal-cli 0.14.11 and a Java 25 JRE when no local Java 25 exists.
// - Runs `signal-cli daemon --tcp 127.0.0.1:<port>` in multi-account mode.
// - Linked-Device QR pairing (official Signal linked devices flow, startLink/finishLink).
// - Real contacts/groups + live E2EE message notifications cached per linked account.

import { spawn, execFile } from "node:child_process";
import { promisify } from "node:util";
import fs from "node:fs";
import path from "node:path";
import net from "node:net";
import { fileURLToPath } from "node:url";
import QRCode from "qrcode";
import { APP_RUNTIMES_DIR, extractTarGzUrl, getFreeMb } from "./runtimePaths.js";

const runFile = promisify(execFile);
const ROOT_DIR = path.dirname(fileURLToPath(import.meta.url));
const IS_WIN = process.platform === "win32";

const RUNTIME_DIR = process.env.SIGNAL_RUNTIME_DIR || path.join(APP_RUNTIMES_DIR, "signal");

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

const linkJobs = new Map(); // token -> { status, qrDataUrl, error }
const messageCache = new Map(); // `${identifier}|${chatId}` -> [ { id, out, text, date } ]
const chatMetaCache = new Map(); // `${identifier}|${chatId}` -> { lastMessage, lastDate, unreadCount, name }

function log(...args) {
  console.log("[signal]", ...args);
}

function cacheKey(identifier, chatId) {
  return `${identifier}|${chatId}`;
}

function asArray(res, keys = []) {
  if (Array.isArray(res)) return res;
  if (res && typeof res === "object") {
    for (const k of [...keys, "results", "items", "data"]) {
      if (Array.isArray(res[k])) return res[k];
    }
  }
  return [];
}

function pushCachedMessage(identifier, chatId, entry, nameHint) {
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
    lastMessage: entry.text,
    lastDate: entry.date,
    unreadCount: entry.out ? (prev.unreadCount || 0) : (prev.unreadCount || 0) + 1,
  });
}

function extractEnvelopeFromNotification(msg) {
  const p = msg?.params || {};
  const env = p.envelope || p.result?.envelope || p.result?.result?.envelope || (p.dataMessage ? p : null);
  const acct = p.account || p.result?.account || p.result?.result?.account || p.accountIdentifier || "";
  return { env, acct };
}

function handleReceiveNotification(msg) {
  const { env, acct } = extractEnvelopeFromNotification(msg);
  if (!env || !acct) return;
  const identifier = String(acct);

  const groupId = env.groupInfo?.groupId || env.dataMessage?.groupInfo?.groupId || null;
  const dm = env.dataMessage;
  const sent = env.syncMessage?.sentMessage;

  if (dm && (dm.message || dm.attachments?.length)) {
    const sender = env.sourceNumber || env.source || env.sourceUuid || "Unknown";
    const chatId = groupId ? String(groupId) : String(sender);
    const nameHint = groupId ? "" : (env.sourceName || "");
    pushCachedMessage(identifier, chatId, {
      id: `${env.timestamp || Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      out: false,
      text: dm.message || "Attachment",
      date: Number(env.timestamp || Date.now()),
    }, nameHint);
  } else if (sent && (sent.message || sent.attachments?.length)) {
    const dest = sent.destination || sent.destinationNumber || sent.destinationUuid || "";
    const chatId = groupId ? String(groupId) : String(dest);
    pushCachedMessage(identifier, chatId, {
      id: `${env.timestamp || Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      out: true,
      text: sent.message || "Attachment",
      date: Number(sent.timestamp || env.timestamp || Date.now()),
    });
  }
}

function connectRpc() {
  if (socket || socketConnecting) return;
  socketConnecting = true;
  const s = net.createConnection({ host: "127.0.0.1", port: TCP_PORT });
  let buf = "";

  s.on("connect", () => {
    socketConnecting = false;
    socket = s;
    log(`Connected to signal-cli JSON-RPC on port ${TCP_PORT}`);
  });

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
        const { resolve, reject, timer } = pending.get(msg.id);
        clearTimeout(timer);
        pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message || `Signal RPC error ${msg.error.code}`));
        else resolve(msg.result);
      } else if (msg.method) {
        handleReceiveNotification(msg);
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
    setTimeout(connectRpc, 2000);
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

function parseJavaMajor(output) {
  const m = String(output).match(/version\s+"(\d+)/i);
  return m ? Number(m[1]) : 0;
}

async function isJava25OrNewer(javaBin) {
  try {
    const r = await runFile(javaBin, ["-version"], { timeout: 10000 });
    const out = `${r.stdout || ""} ${r.stderr || ""}`;
    return parseJavaMajor(out) >= 25;
  } catch (e) {
    const out = `${e?.stdout || ""} ${e?.stderr || ""}`;
    return parseJavaMajor(out) >= 25;
  }
}

async function findLocalJava25() {
  const candidates = [];
  if (process.env.JAVA_HOME) candidates.push(path.join(process.env.JAVA_HOME, "bin", IS_WIN ? "java.exe" : "java"));
  if (IS_WIN) {
    candidates.push("C:\\Program Files\\Android\\Android Studio\\jbr\\bin\\java.exe");
    for (const rootDir of ["C:\\Program Files\\Eclipse Adoptium", "C:\\Program Files\\Java", "C:\\Program Files\\Microsoft"]) {
      try {
        for (const sub of fs.readdirSync(rootDir)) {
          candidates.push(path.join(rootDir, sub, "bin", "java.exe"));
        }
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

  // Clean stale partial archive files left over from any prior failed download to free space immediately.
  try {
    const legacyDir = path.join(ROOT_DIR, "signal-runtime");
    for (const f of ["jre25.tar.gz", "signal-cli.tar.gz"]) {
      try { fs.rmSync(path.join(legacyDir, f), { force: true }); } catch { /* ignore */ }
    }
    fs.rmSync(path.join(ROOT_DIR, "app-runtimes", "signal", "jre25.tar.gz"), { force: true });
  } catch { /* ignore */ }

  fs.mkdirSync(RUNTIME_DIR, { recursive: true });
  const jreDir = path.join(RUNTIME_DIR, "jre25");
  const bundledJava = path.join(jreDir, "bin", IS_WIN ? "java.exe" : "java");
  if (fs.existsSync(bundledJava) && (await isJava25OrNewer(bundledJava))) return bundledJava;

  log("Downloading Temurin JRE 25 for Signal runtime...");
  // Direct release download URLs (never use api.github.com unauthenticated on shared
  // cloud egress IPs — GitHub API rate limits cause spurious 403 failures).
  const archSlug = process.arch === "arm64" ? "aarch64" : "x64";
  const jre25Base = "https://github.com/adoptium/temurin25-binaries/releases/download/jdk-25.0.5.1%2B2";
  const jreUrl = IS_WIN
    ? null
    : `${jre25Base}/OpenJDK25U-jre_${archSlug}_linux_hotspot_25.0.5.1_2.tar.gz`;

  const archivePath = path.join(RUNTIME_DIR, IS_WIN ? "jre25.zip" : "jre25.tar.gz");
  let downloadUrl = jreUrl;
  if (!downloadUrl) {
    // Windows fallback (rare — local machines normally already have Java 25)
    const rel = await fetch("https://api.github.com/repos/adoptium/temurin25-binaries/releases/tags/jdk-25.0.5.1%2B2", {
      headers: { "User-Agent": "InspireTech-Studio" },
      signal: AbortSignal.timeout(30000),
    }).then((r) => r.json());
    const asset = (rel.assets || []).find((a) => a.name.startsWith(`OpenJDK25U-jre_${archSlug}_windows_hotspot_`) && a.name.endsWith(".zip"));
    downloadUrl = asset?.browser_download_url;
  }
  if (!downloadUrl) throw new Error("Could not resolve Temurin JRE 25 download URL.");
  fs.mkdirSync(jreDir, { recursive: true });
  if (!IS_WIN) {
    // Stream directly from network into tar on the Volume — no archive file written to disk.
    await extractTarGzUrl(downloadUrl, jreDir, 1);
  } else {
    const dl = await fetch(downloadUrl, { redirect: "follow", signal: AbortSignal.timeout(240000) });
    if (!dl.ok) throw new Error(`JRE download failed (HTTP ${dl.status}).`);
    fs.writeFileSync(archivePath, Buffer.from(await dl.arrayBuffer()));
    try {
      await runFile("tar", ["-xf", archivePath, "-C", jreDir], { timeout: 120000 });
    } finally {
      try { fs.unlinkSync(archivePath); } catch { /* ignore */ }
    }
    // Windows zip unpacks into a jdk-25* subfolder — move its contents to jreDir/bin/java.exe root
    if (!fs.existsSync(bundledJava)) {
      const inner = fs.readdirSync(jreDir).find((d) => fs.existsSync(path.join(jreDir, d, "bin", "java.exe")));
      if (inner) {
        for (const entry of fs.readdirSync(path.join(jreDir, inner))) {
          fs.renameSync(path.join(jreDir, inner, entry), path.join(jreDir, entry));
        }
      }
    }
  }

  if (!(await isJava25OrNewer(bundledJava))) throw new Error("Bundled JRE 25 failed verification.");
  return bundledJava;
}

async function ensureSignalCli() {
  fs.mkdirSync(RUNTIME_DIR, { recursive: true });
  let cliHome = fs.readdirSync(RUNTIME_DIR).find((d) =>
    d.startsWith("signal-cli-") && fs.existsSync(path.join(RUNTIME_DIR, d, "lib"))
  );
  if (cliHome) return path.join(RUNTIME_DIR, cliHome, "lib", "*");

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
  const logPath = path.join(ROOT_DIR, "signal-sidecar.log");
  const logStream = fs.createWriteStream(logPath, { flags: "a" });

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

  // Wait for TCP listener to accept connections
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
  if (daemonReady && daemonChild && daemonChild.exitCode === null) return;
  if (ensurePromise) return ensurePromise;
  ensurePromise = (async () => {
    const javaBin = await ensureJava25();
    const classpath = await ensureSignalCli();
    await startDaemon(javaBin, classpath);
  })().finally(() => {
    ensurePromise = null;
  });
  return ensurePromise;
}

function dbRowForToken(db, token) {
  return db.prepare("SELECT identifier, label FROM signal_sessions WHERE token = ?").get(token);
}

function getLinkState(token) {
  return linkJobs.get(token) || null;
}

export function registerSignalRoutes(app, { db, requireToken }) {
  db.exec(`CREATE TABLE IF NOT EXISTS signal_sessions (
    token TEXT PRIMARY KEY,
    identifier TEXT NOT NULL,
    label TEXT DEFAULT '',
    created_at INTEGER NOT NULL
  )`);

  const warmupAttempt = (n) => {
    void ensureDaemon().then(() => { lastDaemonError = ""; }).catch((e) => {
      lastDaemonError = e?.message || String(e);
      console.warn(`[signal] Daemon warmup attempt ${n} failed:`, lastDaemonError);
      if (n < 3) setTimeout(() => warmupAttempt(n + 1), 20000);
    });
  };
  warmupAttempt(1);

  const getLinkedIdentifier = async (token) => {
    await ensureDaemon();
    const row = dbRowForToken(db, token);
    if (!row?.identifier) return null;
    try {
      const accounts = asArray(await rpc("listAccounts", {}, 15000), ["accounts"]);
      const exists = accounts.some((a) =>
        (a.aci && a.aci === row.identifier) || (a.number && a.number === row.identifier)
      );
      if (!exists) {
        db.prepare("DELETE FROM signal_sessions WHERE token = ?").run(token);
        return null;
      }
      return row.identifier;
    } catch {
      return row.identifier;
    }
  };

  app.get("/api/signal/status", requireToken, async (req, res) => {
    try {
      const linkJob = getLinkState(req.token);
      let identifier = null;
      try {
        identifier = await getLinkedIdentifier(req.token);
      } catch {
        identifier = null;
      }
      const runtimeState = daemonReady ? "ready" : (ensurePromise ? "installing" : "stopped");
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
      if (existing?.status === "waiting") {
        return res.json({ ok: true, qrDataUrl: existing.qrDataUrl });
      }
      const linkRes = await rpc("startLink", { deviceName: "InspireTech" }, 30000);
      const uri = linkRes?.deviceLinkUri;
      if (!uri) throw new Error("signal-cli did not return a link URI.");
      const qrDataUrl = await QRCode.toDataURL(uri, { width: 320, margin: 1 });
      linkJobs.set(req.token, { status: "waiting", qrDataUrl, uri, error: "" });

      // Complete provisioning asynchronously once user scans with Signal mobile app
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
          linkJobs.set(req.token, { status: "linked", qrDataUrl: "", uri: "", error: "" });
          try { await rpc("sendSyncRequest", { account: identifier }, 20000); } catch { /* ignore */ }
          log(`Signal linked for user (${identifier.startsWith("+") ? "phone" : "ACI"})`);
        } catch (e) {
          linkJobs.set(req.token, { status: "error", qrDataUrl: "", uri: "", error: e.message || "Signal linking failed or timed out." });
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
        for (const k of Array.from(messageCache.keys())) {
          if (k.startsWith(`${row.identifier}|`)) messageCache.delete(k);
        }
        for (const k of Array.from(chatMetaCache.keys())) {
          if (k.startsWith(`${row.identifier}|`)) chatMetaCache.delete(k);
        }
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

      try {
        const contactsRes = await rpc("listContacts", { account: identifier }, 30000);
        const contacts = asArray(contactsRes, ["contacts"]);
        for (const c of contacts) {
          const id = String(c.number || c.aci || c.id || "");
          if (!id) continue;
          seen.add(id);
          const k = cacheKey(identifier, id);
          const meta = chatMetaCache.get(k) || {};
          const fullName = [c.givenName, c.familyName].filter(Boolean).join(" ");
          const name = c.name || meta.name || fullName || c.nickname || c.pushName || (c.number ? `+${String(c.number).replace(/^\+/, "")}` : "Contact");
          if (c.number) {
            const keyM = cacheKey(identifier, c.number);
            if (!chatMetaCache.has(keyM) && meta.lastMessage) {
              chatMetaCache.set(keyM, meta);
            }
          }
          out.push({
            id,
            name,
            isGroup: false,
            lastMessage: meta.lastMessage || "",
            lastDate: meta.lastDate || 0,
            unreadCount: meta.unreadCount || 0,
          });
        }
      } catch (e) {
        log("listContacts failed:", e.message);
      }

      try {
        const groupsRes = await rpc("listGroups", { account: identifier }, 30000);
        const groups = asArray(groupsRes, ["groups"]);
        for (const g of groups) {
          const gid = String(g.id || g.groupId || "");
          if (!gid || seen.has(gid)) continue;
          seen.add(gid);
          const k = cacheKey(identifier, gid);
          const meta = chatMetaCache.get(k) || {};
          out.push({
            id: gid,
            name: g.name || meta.name || "Signal group",
            isGroup: true,
            lastMessage: meta.lastMessage || "",
            lastDate: meta.lastDate || 0,
            unreadCount: meta.unreadCount || 0,
          });
        }
      } catch (e) {
        log("listGroups failed:", e.message);
      }

      // Include any live message chats not in contact list (e.g. unknown numbers messaging us)
      for (const [k, meta] of chatMetaCache.entries()) {
        if (!k.startsWith(`${identifier}|`)) continue;
        const cid = k.slice(identifier.length + 1);
        if (!seen.has(cid)) {
          seen.add(cid);
          out.push({
            id: cid,
            name: meta.name || (cid.startsWith("+") ? cid : "Conversation"),
            isGroup: false,
            lastMessage: meta.lastMessage || "",
            lastDate: meta.lastDate || 0,
            unreadCount: meta.unreadCount || 0,
          });
        }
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
    return res.json({
      ok: true,
      messages: list.slice(-50).map((m) => ({ id: m.id, out: m.out, text: m.text, date: m.date })),
    });
  });

  app.post("/api/signal/send-message", requireToken, async (req, res) => {
    try {
      const identifier = await getLinkedIdentifier(req.token);
      if (!identifier) return res.status(401).json({ error: "Signal not linked." });
      const chatId = String(req.body?.chatId || "").trim();
      const message = String(req.body?.message || "").trim();
      const isGroup = Boolean(req.body?.isGroup);
      if (!chatId || !message) return res.status(400).json({ error: "Message cannot be empty." });

      const params = { account: identifier, message: message.slice(0, 4000) };
      if (isGroup) params.groupId = chatId;
      else params.recipient = chatId;

      await rpc("send", params, 35000);
      pushCachedMessage(identifier, chatId, {
        id: `local-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        out: true,
        text: message.slice(0, 4000),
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

export function getSignalBridgeState() {
  if (daemonReady && daemonChild && daemonChild.exitCode === null) return "ready";
  if (ensurePromise) return "installing";
  return "stopped";
}

export function getSignalDiagnostics() {
  return {
    signalDaemon: getSignalBridgeState(),
    signalLastError: String(lastDaemonError || "").slice(0, 240),
    runtimeFreeMb: getFreeMb(APP_RUNTIMES_DIR),
  };
}

function rowLabel(db, token) {
  try { return dbRowForToken(db, token)?.label || ""; } catch { return ""; }
}
