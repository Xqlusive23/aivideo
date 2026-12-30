import React, { useCallback, useEffect, useRef, useState } from "react";
import { CallAppIcon } from "./CallLinkShare.jsx";
import { telegramApi } from "./telegram.js";

const PREVIEW_CHATS = [
  { name: "Family", message: "Photo", time: "14:12", unread: 3, color: "#00a884" },
  { name: "Daniel", message: "Are you live yet?", time: "13:40", unread: 1, color: "#53bdeb" },
  { name: "Work projects", message: "Sounds good, let's do it", time: "12:05", color: "#f59e42" },
  { name: "Aisha", message: "Typing…", time: "11:18", color: "#ec6b9a" },
];

const AVATAR_COLORS = ["#00a884", "#53bdeb", "#7f66ff", "#d3396d", "#efb88e", "#26a69a", "#6bcbef"];

function avatarColor(seed) {
  const s = String(seed || "a");
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return AVATAR_COLORS[h % AVATAR_COLORS.length];
}

function formatChatTime(ts, showShort = true) {
  if (!ts) return "";
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return "";
  if (showShort) return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  return d.toLocaleString([], { month: "short", day: "numeric" });
}

export default function WhatsAppWorkspace({ accessToken, onStartCall, onStatusChange, onBack }) {
  const [statusInfo, setStatusInfo] = useState(null);
  const [method, setMethod] = useState("qr"); // "qr" | "phone"
  const [phone, setPhone] = useState("");
  const [pairCode, setPairCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const [chats, setChats] = useState([]);
  const [selectedChat, setSelectedChat] = useState(null);
  const [messages, setMessages] = useState([]);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [chatSearch, setChatSearch] = useState("");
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
      const data = await telegramApi("/api/whatsapp/status", { token: accessToken });
      setStatusInfo(data);
      return data;
    } catch (e) {
      setStatusInfo({ configured: true, connected: false, error: e.message });
      setError(e.message);
      return null;
    }
  }, [accessToken]);

  useEffect(() => {
    void loadStatus();
    const id = window.setInterval(() => { void loadStatus(); }, 2500);
    return () => window.clearInterval(id);
  }, [loadStatus]);

  const loadChats = useCallback(async () => {
    if (!connected) return;
    try {
      const data = await telegramApi("/api/whatsapp/chats", { token: accessToken });
      setChats(Array.isArray(data.chats) ? data.chats : []);
    } catch { /* keep silent while syncing */ }
  }, [accessToken, connected]);

  const loadMessages = useCallback(async (chat) => {
    if (!chat?.id || !connected) return;
    try {
      const data = await telegramApi(`/api/whatsapp/messages?chatId=${encodeURIComponent(chat.id)}`, { token: accessToken });
      setMessages(Array.isArray(data.messages) ? data.messages : []);
    } catch { /* ignore transient */ }
  }, [accessToken, connected]);

  useEffect(() => {
    if (!connected) {
      setChats([]);
      setSelectedChat(null);
      setMessages([]);
      return undefined;
    }
    void loadChats();
    const id = window.setInterval(() => { void loadChats(); }, 8000);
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

  const handleQrRefresh = async () => {
    setError("");
    setBusy(true);
    try {
      const data = await telegramApi("/api/whatsapp/qr", { token: accessToken, method: "POST", body: {} });
      if (data.qrDataUrl) setStatusInfo((prev) => ({ ...prev, qrDataUrl: data.qrDataUrl, status: data.status || prev?.status }));
    } catch (e) {
      setError(e.message || "Could not refresh QR code.");
    } finally {
      setBusy(false);
    }
  };

  const handlePairCode = async () => {
    if (!phone.trim() || busy) return;
    setError("");
    setPairCode("");
    setBusy(true);
    try {
      const data = await telegramApi("/api/whatsapp/pair-code", {
        token: accessToken,
        method: "POST",
        body: { phone: phone.trim() },
      });
      if (data.pairingCode) setPairCode(data.pairingCode);
    } catch (e) {
      setError(e.message || "Could not generate pairing code.");
    } finally {
      setBusy(false);
    }
  };

  const handleLogout = async () => {
    setError("");
    try {
      await telegramApi("/api/whatsapp/logout", { token: accessToken, method: "POST", body: {} });
    } catch { /* ignore */ }
    setPairCode("");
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
      await telegramApi("/api/whatsapp/send-message", {
        token: accessToken,
        method: "POST",
        body: { chatId: selectedChat.id, message: text },
      });
      setDraft("");
      await loadMessages(selectedChat);
    } catch (err) {
      setError(err.message || "Failed to send message.");
    } finally {
      setSending(false);
    }
  };

  if (!connected) {
    const qr = statusInfo?.qrDataUrl || "";
    return (
      <div className="itc-wa-shell">
        <div className="itc-wa-topbar">
          <button type="button" className="itc-cw-icon-btn" onClick={onBack} aria-label="Back to calling apps">‹</button>
          <CallAppIcon packageName="com.whatsapp" size="xs" preferBundled />
          <div className="itc-cw-topbar-title">
            <strong>WhatsApp</strong>
            <span className="itc-wa-substatus"><span className="itc-cw-dot is-amber" /> Not linked</span>
          </div>
          <span className="itc-wa-native-tag">Native</span>
        </div>

        <div className="itc-wa-preview" aria-hidden="true">
          <div className="itc-wa-search">Search or start a new chat</div>
          {PREVIEW_CHATS.map((c) => (
            <div key={c.name} className="itc-wa-row">
              <span className="itc-wa-avatar" style={{ background: c.color }}>{c.name.charAt(0)}</span>
              <div className="itc-wa-row-body">
                <div className="itc-wa-row-top"><strong>{c.name}</strong><span className={c.unread ? "itc-wa-time-unread" : "itc-wa-time"}>{c.time}</span></div>
                <div className="itc-wa-row-bottom">
                  <span className="itc-wa-preview-text">{c.message}</span>
                  {c.unread ? <span className="itc-wa-unread">{c.unread}</span> : null}
                </div>
              </div>
            </div>
          ))}
        </div>

        <div className="itc-wa-auth-card">
          <div className="itc-wa-segment">
            <button type="button" className={method === "qr" ? "is-active" : ""} onClick={() => { setMethod("qr"); setError(""); }}>QR code</button>
            <button type="button" className={method === "phone" ? "is-active" : ""} onClick={() => { setMethod("phone"); setError(""); }}>Phone code</button>
          </div>

          {method === "qr" ? (
            <div className="cw-auth-step" key="qr">
              <h3>Link your WhatsApp</h3>
              <p className="itc-wa-auth-sub">Scan this QR from WhatsApp to open your real chats and call directly inside InspireTech.</p>
              <div className="itc-wa-qr-frame">
                {qr ? (
                  <img src={qr} alt="WhatsApp login QR code" />
                ) : (
                  <div className="itc-wa-qr-loading">
                    <span>{statusInfo?.status === "connecting" ? "Generating QR…" : "Preparing WhatsApp…"}</span>
                    <small>Keep this screen open</small>
                  </div>
                )}
              </div>
              <ol className="itc-wa-steps">
                <li>Open <b>WhatsApp</b> on your phone</li>
                <li>Go to <b>Settings → Linked devices</b></li>
                <li>Tap <b>Link a device</b> and scan the code above</li>
              </ol>
              <button type="button" className="itc-wa-secondary-btn" disabled={busy} onClick={() => void handleQrRefresh()}>
                {busy ? "Refreshing…" : "Refresh QR code"}
              </button>
            </div>
          ) : (
            <div className="cw-auth-step" key="phone">
              <h3>Link with phone number</h3>
              <p className="itc-wa-auth-sub">Best if WhatsApp is on this same phone. We'll generate a code you type into WhatsApp — no QR scanning needed.</p>
              <label className="itc-cw-field-label" htmlFor="wa-link-phone">Phone number (with country code)</label>
              <input
                id="wa-link-phone"
                type="tel"
                inputMode="tel"
                className="itc-cw-input itc-wa-input"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                placeholder="+2348012345678"
                disabled={busy}
              />
              <button
                type="button"
                className="itc-wa-primary-btn"
                disabled={busy || phone.replace(/\D/g, "").length < 8}
                onClick={() => void handlePairCode()}
              >
                {busy ? "Generating code…" : "Get pairing code"}
              </button>
              {pairCode && (
                <div className="itc-wa-pair-box">
                  <span className="itc-wa-pair-label">Your pairing code</span>
                  <strong className="itc-wa-pair-code">{pairCode}</strong>
                  <p>In WhatsApp: <b>Settings → Linked devices → Link a device → Link with phone number instead</b>, then enter <b>{pairCode}</b>.</p>
                </div>
              )}
            </div>
          )}

          {error && <div className="itc-call-share-error" style={{ marginTop: 12 }}>{error}</div>}
          {statusInfo?.error && !error && <div className="itc-call-share-error" style={{ marginTop: 12 }}>{statusInfo.error}</div>}
          <p className="itc-wa-fineprint">Linked via WhatsApp Web multi-device (unofficial client). Use a secondary number if concerned about account restrictions.</p>
        </div>
      </div>
    );
  }

  const filteredChats = chats.filter((c) => {
    const q = chatSearch.trim().toLowerCase();
    return !q || `${c.name || ""} ${c.lastMessage || ""}`.toLowerCase().includes(q);
  });

  return (
    <div className="itc-wa-shell">
      <div className="itc-wa-topbar">
        <button type="button" className="itc-cw-icon-btn" onClick={onBack} aria-label="Back to calling apps">‹</button>
        <span className="itc-wa-avatar itc-wa-avatar-sm" style={{ background: "#00a884" }}>
          {(statusInfo.pushName || statusInfo.phone || "W").charAt(0).toUpperCase()}
        </span>
        <div className="itc-cw-topbar-title">
          <strong>{selectedChat ? selectedChat.name : "WhatsApp"}</strong>
          <span className="itc-wa-substatus">
            {selectedChat
              ? (connected ? "Connected · native WhatsApp chats" : "")
              : `${statusInfo.pushName ? `${statusInfo.pushName} · ` : ""}+${statusInfo.phone || ""}`}
          </span>
        </div>
        <span className="itc-cw-dot" style={{ background: "#25d366", marginRight: 4 }} title="Connected" />
        {selectedChat ? (
          <>
            <button
              type="button"
              className="itc-wa-call-btn"
              onClick={() => onStartCall?.(selectedChat)}
              title={`Video call ${selectedChat.name}`}
            >
              <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect x="2" y="6" width="13" height="12" rx="2.5" /><path d="m15 10 7-4v12l-7-4" /></svg>
              Call
            </button>
            <button type="button" className="itc-wa-back-btn" onClick={() => { setSelectedChat(null); setMessages([]); }}>Back</button>
          </>
        ) : (
          <>
            <button type="button" className="itc-wa-link-btn" onClick={() => void loadChats()}>Refresh</button>
            <button type="button" className="itc-wa-link-btn is-muted" onClick={() => void handleLogout()}>Unlink</button>
          </>
        )}
      </div>

      {selectedChat ? (
        <>
          <div className="itc-wa-messages">
            {messages.length === 0 && (
              <div className="itc-wa-empty">No recent messages synced yet. New messages will appear here live — you can also send a message below.</div>
            )}
            {messages.map((m) => (
              <div key={m.id} className={`itc-wa-bubble-row${m.out ? " is-out" : ""}`}>
                <div className={`itc-wa-bubble${m.out ? " is-out" : ""}`}>
                  <div className="itc-wa-bubble-text">{m.text}</div>
                  <div className="itc-wa-bubble-time">{formatChatTime(m.date, true)}</div>
                </div>
              </div>
            ))}
            <div ref={bottomRef} />
          </div>
          {error && <div className="itc-call-share-error" style={{ margin: "0 12px 8px" }}>{error}</div>}
          <form className="itc-wa-composer" onSubmit={handleSend}>
            <input
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              placeholder="Type a message"
              className="itc-wa-input"
            />
            <button type="submit" className="itc-wa-send" disabled={sending || !draft.trim()}>Send</button>
          </form>
        </>
      ) : (
        <>
          <div className="itc-wa-search-wrap">
            <input value={chatSearch} onChange={(e) => setChatSearch(e.target.value)} placeholder="Search chats" className="itc-wa-input" />
          </div>
          <div className="itc-wa-chat-list">
            {filteredChats.map((chat) => (
              <button
                key={chat.id}
                type="button"
                className="itc-wa-chat-item"
                onClick={() => { setSelectedChat(chat); setError(""); }}
              >
                <span className="itc-wa-avatar" style={{ background: avatarColor(chat.name) }}>
                  {(chat.name || "?").charAt(0).toUpperCase()}
                </span>
                <div className="itc-wa-row-body">
                  <div className="itc-wa-row-top">
                    <strong>{chat.name}</strong>
                    <span className={chat.unreadCount ? "itc-wa-time-unread" : "itc-wa-time"}>{formatChatTime(chat.lastDate, false)}</span>
                  </div>
                  <div className="itc-wa-row-bottom">
                    <span className="itc-wa-preview-text">{chat.lastOut ? "You: " : ""}{chat.lastMessage || "Tap to open chat"}</span>
                    {chat.unreadCount > 0 && <span className="itc-wa-unread">{chat.unreadCount}</span>}
                  </div>
                </div>
              </button>
            ))}
            {filteredChats.length === 0 && (
              <div className="itc-wa-empty">
                {chats.length === 0
                  ? "Syncing your WhatsApp chats… recent chats appear here as WhatsApp syncs them. Tap Refresh in a moment if empty."
                  : "No chats match your search."}
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}
