import React, { useCallback, useEffect, useRef, useState } from "react";
import { CallAppIcon } from "./CallLinkShare.jsx";
import { telegramApi } from "./telegram.js";

const MSN_VARS = {
  "--app-bg": "#18191a",
  "--app-panel": "#242526",
  "--app-elev": "#3a3b3c",
  "--app-accent": "#0084ff",
  "--app-bubble-out": "#0084ff",
  "--app-bubble-in": "#303133",
  "--app-unread": "#0084ff",
};

const AVATAR_COLORS = ["#0084ff", "#00b2ff", "#7b61ff", "#e1306c", "#00a884", "#f59e0b", "#2ead6b"];

function avatarColor(seed) {
  const s = String(seed || "m");
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return AVATAR_COLORS[h % AVATAR_COLORS.length];
}

function formatTime(ts) {
  if (!ts) return "";
  const d = new Date(ts);
  if (Number.isNaN(d.getTime()) || d.getFullYear() < 2020) return "";
  return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

const PREVIEW_CHATS = [
  { name: "Close friends", message: "Video call later?", time: "14:22", unread: 2, color: "#0084ff" },
  { name: "Maya", message: "That character looks so real", time: "13:10", unread: 1, color: "#7b61ff" },
  { name: "Project group", message: "Let's hop on Messenger", time: "Yesterday", color: "#00b2ff" },
];

function MessengerBrandMark() {
  return (
    <div className="itc-msn-brand-mark" aria-hidden="true">
      <svg width="30" height="30" viewBox="0 0 36 36" fill="none">
        <defs>
          <linearGradient id="msn-grad" x1="0" y1="36" x2="36" y2="0" gradientUnits="userSpaceOnUse">
            <stop offset="0" stopColor="#00b2ff" />
            <stop offset="1" stopColor="#006aff" />
          </linearGradient>
        </defs>
        <path
          d="M18 3C9.72 3 3 9.03 3 16.58c0 4.27 2.13 8.07 5.45 10.56.3.22.48.56.49.92l.09 3.14c.03.88.95 1.45 1.73 1.06l3.56-1.65c.25-.11.52-.14.78-.09 1.24.32 2.56.5 3.91.5 8.28 0 15-6.03 15-13.58S26.28 3 18 3Z"
          fill="url(#msn-grad)"
        />
        <path
          d="m9.8 20.8 4.6-4.9c.63-.67 1.68-.72 2.39-.11l2.3 1.91 4.4-4.7c.56-.6 1.5-.62 2.09-.04 1.06 1.03-.94 2.95-1.87 3.96l-3.43 3.68c-.63.68-1.68.74-2.4.13l-2.3-1.9-4.4 4.7c-.56.6-1.5.62-2.09.04-1.06-1.03.94-2.95 1.87-3.96Z"
          fill="#fff"
          transform="translate(-1.5 -0.8)"
        />
      </svg>
    </div>
  );
}

function CheckpointInteractor({ screenshot, busy, onAction, onRefresh }) {
  const [typeText, setTypeText] = useState("");
  const imgRef = useRef(null);

  const handleImgClick = (e) => {
    if (busy || !imgRef.current) return;
    const rect = imgRef.current.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const nx = (e.clientX - rect.left) / rect.width;
    const ny = (e.clientY - rect.top) / rect.height;
    onAction({ action: "click", nx, ny });
  };

  return (
    <div className="cw-auth-step" key="checkpoint">
      <div className="itc-cw-brand-mark" aria-hidden="true">
        <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z" /><path d="M12 8v4M12 15h.01" /></svg>
      </div>
      <h3>Verify on Messenger</h3>
      <p className="itc-wa-auth-sub">
        Meta is showing a security check on <b>messenger.com</b>. Click buttons or boxes directly on the real screen below — or approve the login on your phone, then tap Refresh.
      </p>

      {screenshot ? (
        <div className="itc-msn-screen-frame">
          <img
            ref={imgRef}
            src={screenshot}
            alt="Live messenger.com verification screen"
            onClick={handleImgClick}
          />
          <span className="itc-msn-screen-hint">Click anywhere on the screen to interact</span>
        </div>
      ) : (
        <div className="itc-msn-screen-empty">Loading live screen…</div>
      )}

      <div className="itc-msn-interact-row">
        <input
          className="itc-wa-input"
          value={typeText}
          onChange={(e) => setTypeText(e.target.value)}
          placeholder="Type text into focused field…"
          disabled={busy}
          onKeyDown={(e) => {
            if (e.key === "Enter" && typeText.trim() && !busy) {
              onAction({ action: "type", text: typeText });
              setTypeText("");
            }
          }}
        />
        <button
          type="button"
          className="itc-wa-secondary-btn itc-msn-inline-btn"
          disabled={busy || !typeText.trim()}
          onClick={() => { onAction({ action: "type", text: typeText }); setTypeText(""); }}
        >
          Type
        </button>
      </div>

      <div className="itc-msn-screen-actions">
        <button type="button" className="itc-wa-link-btn" disabled={busy} onClick={() => onAction({ action: "key", key: "Enter" })}>Press Enter</button>
        <button type="button" className="itc-wa-link-btn" disabled={busy} onClick={() => onAction({ action: "key", key: "Tab" })}>Tab</button>
        <button type="button" className="itc-wa-link-btn" disabled={busy} onClick={() => onAction({ action: "key", key: "Backspace" })}>Backspace</button>
        <button type="button" className="itc-wa-link-btn" disabled={busy} onClick={onRefresh}>Refresh</button>
      </div>
    </div>
  );
}

export default function MessengerWorkspace({ accessToken, onStartCall, onStatusChange, callAppError = "", onBack }) {
  const [statusInfo, setStatusInfo] = useState(null);
  const [identifier, setIdentifier] = useState("");
  const [password, setPassword] = useState("");
  const [twoFaCode, setTwoFaCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [forceForm, setForceForm] = useState(false);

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

  useEffect(() => {
    onStatusChangeRef.current?.({ connected, accountName: statusInfo?.accountName || "" });
  }, [connected, statusInfo?.accountName]);

  const loadStatus = useCallback(async () => {
    try {
      const data = await telegramApi("/api/messenger/status", { token: accessToken });
      setStatusInfo(data);
      return data;
    } catch (e) {
      setStatusInfo((prev) => ({ ...(prev || {}), connected: false, error: e.message }));
      return null;
    }
  }, [accessToken]);

  useEffect(() => {
    void loadStatus();
    const id = window.setInterval(() => {
      if (!busy) void loadStatus();
    }, 4000);
    return () => window.clearInterval(id);
  }, [loadStatus, busy]);

  const loadChats = useCallback(async () => {
    if (!connected) return;
    try {
      const data = await telegramApi("/api/messenger/chats", { token: accessToken });
      if (Array.isArray(data.chats)) setChats(data.chats);
    } catch { /* keep last known list while loading */ }
  }, [accessToken, connected]);

  const loadMessages = useCallback(async (chat) => {
    if (!chat?.id || !connected) return;
    try {
      const data = await telegramApi(`/api/messenger/messages?threadId=${encodeURIComponent(chat.id)}`, { token: accessToken });
      if (Array.isArray(data.messages)) setMessages(data.messages);
    } catch { /* transient */ }
  }, [accessToken, connected]);

  useEffect(() => {
    if (!connected) {
      setChats([]);
      setSelectedChat(null);
      setMessages([]);
      return undefined;
    }
    void loadChats();
    const id = window.setInterval(() => { void loadChats(); }, 9000);
    return () => window.clearInterval(id);
  }, [connected, loadChats]);

  const selectedChatId = selectedChat?.id || "";
  useEffect(() => {
    if (!selectedChatId || !connected) return undefined;
    void loadMessages({ id: selectedChatId });
    const id = window.setInterval(() => { void loadMessages({ id: selectedChatId }); }, 5000);
    return () => window.clearInterval(id);
  }, [selectedChatId, connected, loadMessages]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView?.({ behavior: "auto", block: "end" });
  }, [messages.length, selectedChat?.id]);

  const handleLogin = async (e) => {
    e?.preventDefault?.();
    if (!identifier.trim() || !password || busy) return;
    setBusy(true);
    setError("");
    try {
      const data = await telegramApi("/api/messenger/login", {
        token: accessToken,
        method: "POST",
        body: { identifier: identifier.trim(), password },
      });
      password && setPassword("");
      if (data.connected) {
        setForceForm(false);
        await loadStatus();
      } else {
        setStatusInfo((prev) => ({ ...(prev || {}), ...data }));
        if (data.error) setError(data.error);
      }
    } catch (err) {
      setPassword("");
      if (err?.data) {
        setStatusInfo((prev) => ({ ...(prev || {}), ...err.data }));
        if (err.data.screenshotDataUrl) setForceForm(false);
      }
      setError(err?.message || "Could not sign in to Messenger.");
    } finally {
      setBusy(false);
    }
  };

  const handle2fa = async (e) => {
    e?.preventDefault?.();
    if (!twoFaCode.trim() || busy) return;
    setBusy(true);
    setError("");
    try {
      const data = await telegramApi("/api/messenger/login/2fa", {
        token: accessToken,
        method: "POST",
        body: { code: twoFaCode.trim() },
      });
      setTwoFaCode("");
      setStatusInfo((prev) => ({ ...(prev || {}), ...data }));
      if (data.connected) {
        setForceForm(false);
        await loadStatus();
      } else if (data.error) {
        setError(data.error);
      }
    } catch (err) {
      if (err?.data) setStatusInfo((prev) => ({ ...(prev || {}), ...err.data }));
      setError(err?.message || "Could not verify code.");
    } finally {
      setBusy(false);
    }
  };

  const handleInteract = async (payload) => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const data = await telegramApi("/api/messenger/session/interact", {
        token: accessToken,
        method: "POST",
        body: payload,
      });
      setStatusInfo((prev) => ({ ...(prev || {}), ...data }));
      if (data.connected) {
        setForceForm(false);
        setError("");
      }
    } catch (e) {
      setError(e?.message || "Interaction failed.");
    } finally {
      setBusy(false);
    }
  };

  const handleLogout = async () => {
    setBusy(true);
    setError("");
    try {
      await telegramApi("/api/messenger/logout", { token: accessToken, method: "POST", body: {} });
    } catch { /* ignore */ }
    setSelectedChat(null);
    setChats([]);
    setMessages([]);
    setForceForm(false);
    setBusy(false);
    await loadStatus();
  };

  const handleSend = async (e) => {
    e?.preventDefault?.();
    const text = draft.trim();
    if (!text || !selectedChat?.id || sending) return;
    setSending(true);
    setError("");
    try {
      await telegramApi("/api/messenger/send-message", {
        token: accessToken,
        method: "POST",
        body: { threadId: selectedChat.id, message: text },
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
    const showCheckpoint = !forceForm && (Boolean(statusInfo?.checkpoint) || (Boolean(statusInfo?.needs2fa) && !statusInfo?.screenshotDataUrl)) && Boolean(statusInfo?.screenshotDataUrl);
    const show2fa = !forceForm && !showCheckpoint && Boolean(statusInfo?.needs2fa);
    const showScreenError = error || statusInfo?.error || "";

    return (
      <div className="itc-wa-shell" style={{ ...MSN_VARS, background: MSN_VARS["--app-bg"] }}>
        <div className="itc-wa-topbar">
          <button type="button" className="itc-cw-icon-btn" onClick={onBack} aria-label="Back to calling apps">‹</button>
          <CallAppIcon packageName="com.facebook.orca" size="xs" preferBundled />
          <div className="itc-cw-topbar-title">
            <strong>Messenger</strong>
            <span className="itc-wa-substatus">
              <span className="itc-cw-dot is-amber" /> {statusInfo?.checkpoint ? "Verification needed" : "Not signed in"}
            </span>
          </div>
          <span className="itc-msn-badge">messenger.com</span>
        </div>

        <div className="itc-wa-preview" aria-hidden="true">
          <div className="itc-wa-search">Search Messenger</div>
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
          {showCheckpoint ? (
            <CheckpointInteractor
              screenshot={statusInfo?.screenshotDataUrl}
              busy={busy}
              onAction={handleInteract}
              onRefresh={() => void loadStatus()}
            />
          ) : show2fa ? (
            <form className="cw-auth-step" key="2fa" onSubmit={handle2fa}>
              <MessengerBrandMark />
              <h3>Two-factor authentication</h3>
              <p className="itc-wa-auth-sub">Enter the 6-digit code from your authenticator app (or SMS) to finish signing in to Messenger.</p>
              <input
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                className="itc-cw-input itc-wa-input itc-msn-code-input"
                value={twoFaCode}
                onChange={(e) => setTwoFaCode(e.target.value)}
                placeholder="123456"
                disabled={busy}
                autoFocus
              />
              <button type="submit" className="itc-wa-primary-btn" disabled={busy || !twoFaCode.trim()}>
                {busy ? "Verifying…" : "Verify code"}
              </button>
              {statusInfo?.screenshotDataUrl && (
                <div className="itc-msn-screen-frame is-small">
                  <img src={statusInfo.screenshotDataUrl} alt="Messenger verification screen" />
                </div>
              )}
              <div className="itc-wa-inline-row">
                <button type="button" className="itc-wa-link-btn" disabled={busy} onClick={() => { setForceForm(true); setStatusInfo((p) => ({ ...(p || {}), needs2fa: false })); }}>
                  Use a different login
                </button>
              </div>
            </form>
          ) : (
            <form className="cw-auth-step" key="login" onSubmit={handleLogin}>
              <MessengerBrandMark />
              <h3>Log in to Messenger</h3>
              <p className="itc-wa-auth-sub">Sign in on Meta's official messenger.com to sync your real chats and place native Messenger video calls with your live character.</p>

              <label className="itc-cw-field-label" htmlFor="msn-login-id">Email address or phone number</label>
              <input
                id="msn-login-id"
                type="text"
                autoComplete="username"
                className="itc-cw-input itc-wa-input"
                value={identifier}
                onChange={(e) => setIdentifier(e.target.value)}
                placeholder="you@example.com or +234..."
                disabled={busy}
              />

              <label className="itc-cw-field-label" htmlFor="msn-login-pw" style={{ marginTop: 10 }}>Password</label>
              <input
                id="msn-login-pw"
                type="password"
                autoComplete="current-password"
                className="itc-cw-input itc-wa-input"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Your Messenger / Facebook password"
                disabled={busy}
              />

              <button type="submit" className="itc-wa-primary-btn" style={{ marginTop: 14 }} disabled={busy || !identifier.trim() || !password}>
                {busy ? "Signing in on messenger.com…" : "Log in to Messenger"}
              </button>

              <p className="itc-wa-fineprint">
                Your password is typed directly into messenger.com in an isolated browser session and is never stored by InspireTech. Session cookies stay only on this browser profile so you stay signed in.
              </p>
            </form>
          )}

          {showScreenError && <div className="itc-call-share-error" style={{ marginTop: 12 }}>{showScreenError}</div>}

          {showCheckpoint && (
            <button type="button" className="itc-wa-link-btn is-muted" style={{ marginTop: 10 }} disabled={busy} onClick={() => { setForceForm(true); setError(""); }}>
              Back to password login
            </button>
          )}

          <p className="itc-wa-fineprint" style={{ opacity: 0.85 }}>
            Unofficial browser session — Meta may occasionally request a security check and automated logins carry account checkpoint risk. Consider a secondary account.
          </p>
        </div>
      </div>
    );
  }

  const filteredChats = chats.filter((c) => {
    const q = chatSearch.trim().toLowerCase();
    return !q || `${c.name || ""} ${c.lastMessage || c.preview || ""}`.toLowerCase().includes(q);
  });

  return (
    <div className="itc-wa-shell" style={{ ...MSN_VARS, background: MSN_VARS["--app-bg"] }}>
      <div className="itc-wa-topbar">
        <button
          type="button"
          className="itc-cw-icon-btn"
          onClick={() => {
            if (selectedChat) { setSelectedChat(null); setMessages([]); }
            else onBack();
          }}
          aria-label={selectedChat ? "Back to chats" : "Back to calling apps"}
        >
          ‹
        </button>
        <span className="itc-wa-avatar itc-wa-avatar-sm" style={{ background: avatarColor(selectedChat ? selectedChat.name : statusInfo.accountName || "M") }}>
          {(selectedChat ? selectedChat.name : statusInfo.accountName || "M").charAt(0).toUpperCase()}
        </span>
        <div className="itc-cw-topbar-title">
          <strong>{selectedChat ? selectedChat.name : "Messenger"}</strong>
          <span className="itc-wa-substatus">
            {selectedChat
              ? "Signed in · native Messenger chat"
              : `${statusInfo.accountName ? `${statusInfo.accountName} · ` : ""}Connected`}
          </span>
        </div>
        <span className="itc-cw-dot" style={{ background: "#0084ff", marginRight: 4 }} title="Connected" />
        {selectedChat ? (
          <>
            <button
              type="button"
              className="itc-wa-call-btn"
              onClick={() => onStartCall?.({ id: selectedChat.id, name: selectedChat.name })}
              title={`Video call ${selectedChat.name} on Messenger`}
            >
              <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect x="2" y="6" width="13" height="12" rx="2.5" /><path d="m15 10 7-4v12l-7-4" /></svg>
              Call
            </button>
            <button type="button" className="itc-wa-back-btn" onClick={() => { setSelectedChat(null); setMessages([]); }}>Back</button>
          </>
        ) : (
          <>
            <button type="button" className="itc-wa-link-btn" onClick={() => void loadChats()}>Refresh</button>
            <button type="button" className="itc-wa-link-btn is-muted" onClick={() => void handleLogout()}>Sign out</button>
          </>
        )}
      </div>

      {selectedChat ? (
        <>
          {callAppError && <div className="itc-call-share-error" style={{ margin: "8px 12px 0" }}>{callAppError}</div>}
          <div className="itc-wa-messages">
            {messages.length === 0 && (
              <div className="itc-wa-empty">Loading messages from Messenger… recent bubbles appear here once Messenger renders them.</div>
            )}
            {messages.map((m) => (
              <div key={m.id} className={`itc-wa-bubble-row${m.out ? " is-out" : ""}`}>
                <div className={`itc-wa-bubble${m.out ? " is-out" : ""}`}>
                  <div className="itc-wa-bubble-text">{m.text}</div>
                  {m.date ? <div className="itc-wa-bubble-time">{formatTime(m.date)}</div> : null}
                </div>
              </div>
            ))}
            <div ref={bottomRef} />
          </div>
          {error && <div className="itc-call-share-error" style={{ margin: "0 12px 8px" }}>{error}</div>}
          <form className="itc-wa-composer" onSubmit={handleSend}>
            <input value={draft} onChange={(e) => setDraft(e.target.value)} placeholder={`Message ${selectedChat.name}`} className="itc-wa-input" />
            <button type="submit" className="itc-wa-send" disabled={sending || !draft.trim()}>{sending ? "…" : "Send"}</button>
          </form>
        </>
      ) : (
        <>
          <div className="itc-wa-search-wrap">
            <input value={chatSearch} onChange={(e) => setChatSearch(e.target.value)} placeholder="Search Messenger chats" className="itc-wa-input" />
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
                  </div>
                  <div className="itc-wa-row-bottom">
                    <span className="itc-wa-preview-text">{chat.lastOut ? "You: " : ""}{chat.lastMessage || "Open chat"}</span>
                    {chat.unreadCount > 0 && <span className="itc-wa-unread">{chat.unreadCount}</span>}
                  </div>
                </div>
              </button>
            ))}
            {filteredChats.length === 0 && (
              <div className="itc-wa-empty">
                {chats.length === 0
                  ? "Loading your Messenger chats from messenger.com… tap Refresh in a few seconds once the page finishes syncing."
                  : "No chats match your search."}
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}
