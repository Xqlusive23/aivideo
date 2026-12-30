import React, { useCallback, useEffect, useRef, useState } from "react";
import { CallAppIcon } from "./CallLinkShare.jsx";
import { telegramApi } from "./telegram.js";
import { openWithApp } from "./callApps.js";

const SIGNAL_VARS = {
  "--app-bg": "#16181b",
  "--app-panel": "#1f2226",
  "--app-elev": "#2b2f36",
  "--app-accent": "#3a76f0",
  "--app-bubble-out": "#2c6bed",
  "--app-bubble-in": "#2a2e36",
  "--app-unread": "#3a76f0",
};

const AVATAR_COLORS = ["#3a76f0", "#8b5cf6", "#2ead6b", "#d95f9a", "#e08a3c", "#26a69a"];

function avatarColor(seed) {
  const s = String(seed || "s");
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return AVATAR_COLORS[h % AVATAR_COLORS.length];
}

function formatTime(ts, full = true) {
  if (!ts) return "";
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return "";
  return full
    ? d.toLocaleString([], { month: "short", day: "numeric" })
    : d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

const PREVIEW_CHATS = [
  { name: "Design circle", message: "Shared a secure note", time: "15:02", unread: 2 },
  { name: "Sam", message: "See you on Signal", time: "13:22" },
  { name: "Private group", message: "New member joined", time: "Yesterday" },
];

export default function SignalWorkspace({ accessToken, onStatusChange, onBack }) {
  const [statusInfo, setStatusInfo] = useState(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [chats, setChats] = useState([]);
  const [selectedChat, setSelectedChat] = useState(null);
  const [messages, setMessages] = useState([]);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [chatSearch, setChatSearch] = useState("");
  const [callHint, setCallHint] = useState("");
  const autoLinkRef = useRef(false);
  const bottomRef = useRef(null);

  const connected = Boolean(statusInfo?.connected);
  const onStatusChangeRef = useRef(onStatusChange);
  onStatusChangeRef.current = onStatusChange;

  const isConnected = Boolean(statusInfo?.connected);
  const phoneNumber = statusInfo?.phone || "";

  useEffect(() => {
    onStatusChangeRef.current?.({ connected: isConnected, phone: phoneNumber });
  }, [isConnected, phoneNumber]);

  const loadStatus = useCallback(async () => {
    try {
      const data = await telegramApi("/api/signal/status", { token: accessToken });
      setStatusInfo(data);
      return data;
    } catch (e) {
      setStatusInfo((prev) => ({ ...(prev || {}), connected: false, error: e.message }));
      return null;
    }
  }, [accessToken]);

  const startLink = useCallback(async () => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const data = await telegramApi("/api/signal/link/start", { token: accessToken, method: "POST", body: {} });
      if (data.qrDataUrl) {
        setStatusInfo((prev) => ({ ...(prev || {}), qrDataUrl: data.qrDataUrl, linkStatus: "waiting" }));
      }
    } catch (e) {
      setError(e.message || "Could not start Signal pairing.");
    } finally {
      setBusy(false);
    }
  }, [accessToken, busy]);

  useEffect(() => {
    void loadStatus();
    const id = window.setInterval(() => { void loadStatus(); }, 2500);
    return () => window.clearInterval(id);
  }, [loadStatus]);

  // Auto-start a QR session once signal-cli daemon is up so QR is ready immediately.
  useEffect(() => {
    if (connected || autoLinkRef.current) return;
    if (statusInfo?.runtime === "ready" && !statusInfo?.qrDataUrl && statusInfo?.linkStatus !== "waiting") {
      autoLinkRef.current = true;
      void startLink();
    }
  }, [connected, statusInfo?.runtime, statusInfo?.qrDataUrl, statusInfo?.linkStatus, startLink]);

  const loadChats = useCallback(async () => {
    if (!connected) return;
    try {
      const data = await telegramApi("/api/signal/chats", { token: accessToken });
      setChats(Array.isArray(data.chats) ? data.chats : []);
    } catch { /* transient */ }
  }, [accessToken, connected]);

  const loadMessages = useCallback(async (chat) => {
    if (!chat?.id || !connected) return;
    try {
      const data = await telegramApi(`/api/signal/messages?chatId=${encodeURIComponent(chat.id)}`, { token: accessToken });
      setMessages(Array.isArray(data.messages) ? data.messages : []);
    } catch { /* ignore */ }
  }, [accessToken, connected]);

  useEffect(() => {
    if (!connected) {
      setChats([]);
      setSelectedChat(null);
      setMessages([]);
      autoLinkRef.current = false;
      return undefined;
    }
    void loadChats();
    const id = window.setInterval(() => { void loadChats(); }, 7000);
    return () => window.clearInterval(id);
  }, [connected, loadChats]);

  const selectedChatId = selectedChat?.id || "";
  useEffect(() => {
    if (!selectedChatId || !connected) return undefined;
    void loadMessages({ id: selectedChatId });
    const id = window.setInterval(() => { void loadMessages({ id: selectedChatId }); }, 3500);
    return () => window.clearInterval(id);
  }, [selectedChatId, connected, loadMessages]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView?.({ behavior: "auto", block: "end" });
  }, [messages.length, selectedChat?.id]);

  const handleDisconnect = async () => {
    setError("");
    try { await telegramApi("/api/signal/unlink", { token: accessToken, method: "POST", body: {} }); } catch { /* ignore */ }
    setSelectedChat(null);
    setChats([]);
    setMessages([]);
    await loadStatus();
  };

  const handleSend = async (e) => {
    e?.preventDefault?.();
    const text = draft.trim();
    if (!text || !selectedChat?.id || sending) return;
    setSending(true);
    setError("");
    try {
      await telegramApi("/api/signal/send-message", {
        token: accessToken,
        method: "POST",
        body: { chatId: selectedChat.id, message: text, isGroup: Boolean(selectedChat.isGroup) },
      });
      setDraft("");
      await loadMessages(selectedChat);
    } catch (err) {
      setError(err.message || "Could not send Signal message.");
    } finally {
      setSending(false);
    }
  };

  const handleNativeCallHandoff = async () => {
    setCallHint("");
    if (!selectedChat) return;
    const phone = String(selectedChat.id || "").startsWith("+") ? selectedChat.id : "";
    const res = await openWithApp({ packageName: "org.thoughtcrime.securesms", mode: "dial", phone: phone || "" });
    if (res && res.launched === false && res.error) setCallHint(res.error);
    else setCallHint("Opened Signal app for the native call (Signal custom video streams aren't exposed to third parties).");
  };

  if (!connected) {
    const qr = statusInfo?.qrDataUrl || "";
    const linkStatus = statusInfo?.linkStatus || "";
    const linkError = statusInfo?.error || "";
    return (
      <div className="itc-wa-shell" style={{ ...SIGNAL_VARS, background: SIGNAL_VARS["--app-bg"] }}>
        <div className="itc-wa-topbar">
          <button type="button" className="itc-cw-icon-btn" onClick={onBack} aria-label="Back to calling apps">‹</button>
          <CallAppIcon packageName="org.thoughtcrime.securesms" size="xs" preferBundled />
          <div className="itc-cw-topbar-title">
            <strong>Signal</strong>
            <span className="itc-wa-substatus"><span className="itc-cw-dot is-amber" /> Linked-device pairing</span>
          </div>
          <span className="itc-sg-badge">QR pairing</span>
        </div>

        <div className="itc-wa-preview" aria-hidden="true">
          <div className="itc-wa-search">Search messages or contacts</div>
          {PREVIEW_CHATS.map((c) => (
            <div key={c.name} className="itc-wa-row">
              <span className="itc-wa-avatar" style={{ background: avatarColor(c.name) }}>{c.name.charAt(0)}</span>
              <div className="itc-wa-row-body">
                <div className="itc-wa-row-top"><strong>{c.name}</strong><span className="itc-wa-time">{c.time}</span></div>
                <div className="itc-wa-row-bottom"><span className="itc-wa-preview-text">{c.message}</span>{c.unread ? <span className="itc-wa-unread">{c.unread}</span> : null}</div>
              </div>
            </div>
          ))}
        </div>

        <div className="itc-wa-auth-card">
          <h3>Link Signal account</h3>
          <p className="itc-wa-auth-sub">
            Uses Signal's official <b>Linked Devices</b> flow — scan the QR in Signal. No SMS code needed and your real E2EE messages sync here.
          </p>

          <div className="itc-wa-qr-frame">
            {qr ? (
              <img src={qr} alt="Signal linked device QR code" />
            ) : (
              <div className="itc-wa-qr-loading">
                <span>
                  {statusInfo?.runtime === "external_required"
                    ? "Cloud sidecar setup needed"
                    : statusInfo?.runtime === "installing" || !statusInfo?.runtime
                    ? "Starting Signal runtime…"
                    : busy
                    ? "Generating QR…"
                    : "Preparing QR…"}
                </span>
                <small>
                  {statusInfo?.runtime === "external_required"
                    ? "Set SIGNAL_EXTERNAL_URL on backend"
                    : statusInfo?.runtime === "installing"
                    ? "First start downloads signal-cli (~30s)"
                    : "One moment"}
                </small>
              </div>
            )}
          </div>

          <ol className="itc-wa-steps">
            <li>Open <b>Signal</b> on your phone</li>
            <li>Go to <b>Settings → Linked devices</b></li>
            <li>Tap <b>+</b> / <b>Link new device</b> and scan</li>
          </ol>

          {linkStatus === "waiting" && (
            <p className="itc-sg-waiting-note">Waiting for QR scan… it will connect automatically once scanned.</p>
          )}

          {linkStatus === "error" && linkError && (
            <div className="itc-call-share-error" style={{ marginBottom: 10 }}>{linkError}</div>
          )}

          <div className="itc-sg-btn-row">
            <button type="button" className="itc-wa-secondary-btn" disabled={busy || statusInfo?.runtime !== "ready"} onClick={() => { autoLinkRef.current = true; void startLink(); }}>
              {busy ? "Generating…" : qr ? "Refresh QR" : "Show QR code"}
            </button>
            <button type="button" className="itc-wa-secondary-btn" onClick={() => void loadStatus()}>Retry status</button>
          </div>

          {error && <div className="itc-call-share-error" style={{ marginTop: 12 }}>{error}</div>}
          <p className="itc-wa-fineprint">Signal text messaging works natively here. Signal voice/video calls stay inside the official Signal app.</p>
        </div>
      </div>
    );
  }

  const filtered = chats.filter((c) => {
    const q = chatSearch.trim().toLowerCase();
    return !q || `${c.name || ""}`.toLowerCase().includes(q);
  });

  return (
    <div className="itc-wa-shell" style={{ ...SIGNAL_VARS, background: SIGNAL_VARS["--app-bg"] }}>
      <div className="itc-wa-topbar">
        <button type="button" className="itc-cw-icon-btn" onClick={onBack} aria-label="Back to calling apps">‹</button>
        <CallAppIcon packageName="org.thoughtcrime.securesms" size="xs" preferBundled />
        <div className="itc-cw-topbar-title">
          <strong>{selectedChat ? selectedChat.name : "Signal"}</strong>
          <span className="itc-wa-substatus">
            {statusInfo.phone || statusInfo.label || "Linked account"} · E2EE messages
          </span>
        </div>
        {selectedChat ? (
          <>
            <button type="button" className="itc-wa-call-btn" onClick={() => void handleNativeCallHandoff()}>Call</button>
            <button type="button" className="itc-wa-back-btn" onClick={() => { setSelectedChat(null); setMessages([]); setCallHint(""); }}>Back</button>
          </>
        ) : (
          <>
            <button type="button" className="itc-wa-link-btn" onClick={() => void loadChats()}>Refresh</button>
            <button type="button" className="itc-wa-link-btn is-muted" onClick={() => void handleDisconnect()}>Disconnect</button>
          </>
        )}
      </div>

      {selectedChat ? (
        <>
          {callHint && <div className="itc-sg-call-hint">{callHint}</div>}
          <div className="itc-wa-messages">
            {messages.length === 0 && (
              <div className="itc-wa-empty">Messages appear here live as they arrive (and messages you send here).</div>
            )}
            {messages.map((m) => (
              <div key={m.id} className={`itc-wa-bubble-row${m.out ? " is-out" : ""}`}>
                <div className={`itc-wa-bubble${m.out ? " is-out" : ""}`}>
                  <div className="itc-wa-bubble-text">{m.text}</div>
                  <div className="itc-wa-bubble-time">{formatTime(m.date, false)}</div>
                </div>
              </div>
            ))}
            <div ref={bottomRef} />
          </div>
          {error && <div className="itc-call-share-error" style={{ margin: "0 12px 8px" }}>{error}</div>}
          <form className="itc-wa-composer" onSubmit={handleSend}>
            <input value={draft} onChange={(e) => setDraft(e.target.value)} placeholder="Message" className="itc-wa-input" />
            <button type="submit" className="itc-wa-send" disabled={sending || !draft.trim()}>Send</button>
          </form>
        </>
      ) : (
        <>
          <div className="itc-wa-search-wrap">
            <input value={chatSearch} onChange={(e) => setChatSearch(e.target.value)} placeholder="Search contacts or groups" className="itc-wa-input" />
          </div>
          <div className="itc-wa-chat-list">
            {filtered.map((chat) => (
              <button key={chat.id} type="button" className="itc-wa-chat-item" onClick={() => { setSelectedChat(chat); setError(""); setCallHint(""); }}>
                <span className="itc-wa-avatar" style={{ background: avatarColor(chat.name) }}>
                  {(chat.name || "?").charAt(0).toUpperCase()}
                </span>
                <div className="itc-wa-row-body">
                  <div className="itc-wa-row-top">
                    <strong>{chat.isGroup ? `${chat.name} (Group)` : chat.name}</strong>
                    {chat.lastDate ? <span className="itc-wa-time">{formatTime(chat.lastDate)}</span> : null}
                  </div>
                  <div className="itc-wa-row-bottom">
                    <span className="itc-wa-preview-text">{chat.lastMessage || (chat.isGroup ? "Group chat" : "Tap to message")}</span>
                    {chat.unreadCount > 0 && <span className="itc-wa-unread">{chat.unreadCount}</span>}
                  </div>
                </div>
              </button>
            ))}
            {filtered.length === 0 && (
              <div className="itc-wa-empty">
                {chats.length === 0
                  ? "Loading Signal contacts & groups… contacts appear from Signal's synced contact list. Tap Refresh in a few seconds."
                  : "No conversations match your search."}
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}
