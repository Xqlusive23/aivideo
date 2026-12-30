import React, { useEffect, useState } from "react";
import { CallAppIcon } from "./CallLinkShare.jsx";
import {
  getCallWorkspaceMeta,
  TELEGRAM_PREVIEW_CHATS,
} from "./callWorkspaceMeta.js";
import {
  pickContact,
  openWithApp,
  isNativeAndroid,
} from "./callApps.js";

function WsIcon({ name, size = 18 }) {
  const common = {
    width: size,
    height: size,
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 1.9,
    strokeLinecap: "round",
    strokeLinejoin: "round",
    "aria-hidden": true,
  };
  switch (name) {
    case "back":
      return <svg {...common}><path d="m15 18-6-6 6-6" /></svg>;
    case "chevron":
      return <svg {...common}><path d="m9 6 6 6-6 6" /></svg>;
    case "phone":
      return <svg {...common}><path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6A19.79 19.79 0 0 1 2.12 4.18 2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72c.12.9.34 1.79.65 2.64a2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.44-1.22a2 2 0 0 1 2.11-.45c.85.31 1.74.53 2.64.65A2 2 0 0 1 22 16.92z" /></svg>;
    case "video":
      return <svg {...common}><rect x="2" y="6" width="13" height="12" rx="2.5" /><path d="m15 10 7-4v12l-7-4" /></svg>;
    case "lock":
      return <svg {...common}><rect x="4" y="11" width="16" height="10" rx="2.5" /><path d="M8 11V7a4 4 0 0 1 8 0v4" /></svg>;
    case "shield":
      return <svg {...common}><path d="M12 3 4 6v6c0 5 3.4 8.2 8 9 4.6-.8 8-4 8-9V6l-8-3Z" /><path d="m9 12 2 2 4-4" /></svg>;
    case "check":
      return <svg {...common}><path d="m5 12 4.5 4.5L19 7" /></svg>;
    case "message":
      return <svg {...common}><path d="M21 12a8 8 0 0 1-8 8H7l-4 3 1.2-4.5A8 8 0 1 1 21 12Z" /></svg>;
    case "users":
      return <svg {...common}><circle cx="9" cy="8" r="3.5" /><path d="M2.5 20a6.5 6.5 0 0 1 13 0" /><path d="M16 4.5a3.5 3.5 0 0 1 0 7M17.5 14.5a6.5 6.5 0 0 1 4 5.5" /></svg>;
    case "search":
      return <svg {...common}><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></svg>;
    case "contacts":
      return <svg {...common}><rect x="3" y="4" width="18" height="16" rx="2.5" /><circle cx="10" cy="10.5" r="2.5" /><path d="M5.5 17a4.5 4.5 0 0 1 9 0M16 9h3M16 13h3" /></svg>;
    case "link":
      return <svg {...common}><path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.5 1.5" /><path d="M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.5-1.5" /></svg>;
    default:
      return <svg {...common}><circle cx="12" cy="12" r="8" /></svg>;
  }
}

export function CallAppsDirectory({
  apps,
  telegramConnected,
  whatsappConnected = false,
  signalConnected = false,
  messengerConnected = false,
  isRunning,
  selectedFile,
  onSelectApp,
}) {
  const nativePkgs = new Set(["org.telegram.messenger", "com.whatsapp", "org.thoughtcrime.securesms", "com.facebook.orca"]);
  return (
    <div className="itc-cdir-page">
      <div className="itc-cdir-head">
        <div>
          <span className="itc-workspace-eyebrow">Workspace</span>
          <h2>Calling apps</h2>
          <p className="itc-cdir-sub">
            Connect an account to message and call inside InspireTech, or open an external app directly on your contact.
          </p>
        </div>
        <span className={`itc-cdir-live-pill${isRunning ? " is-live" : ""}`}>
          <span className="itc-cdir-dot" aria-hidden="true" />
          {isRunning ? "Character live" : selectedFile ? "Reference ready" : "Studio ready"}
        </span>
      </div>

      <div className="itc-cdir-section-label">Native account integration</div>
      {apps.filter((a) => a.packageName === "org.telegram.messenger").map((app) => {
        const meta = getCallWorkspaceMeta(app);
        return (
          <button
            key={app.packageName}
            type="button"
            className="itc-cdir-featured"
            style={{ "--cw-brand": meta.brand, "--cw-soft": meta.brandSoft }}
            onClick={() => onSelectApp(app)}
          >
            <div className="itc-cdir-featured-top">
              <CallAppIcon app={app} size="md" preferBundled />
              <div className="itc-cdir-featured-info">
                <div className="itc-cdir-featured-name-row">
                  <strong>{app.label}</strong>
                  <span className="itc-cdir-tag is-native">Native workspace</span>
                </div>
                <span className={`itc-cdir-status${telegramConnected ? " is-connected" : ""}`}>
                  <span className="itc-cdir-dot" />
                  {telegramConnected ? "Account connected · Chats & calls ready" : "Not connected · Sign in with phone"}
                </span>
              </div>
              <span className="itc-cdir-arrow" aria-hidden="true"><WsIcon name="chevron" size={18} /></span>
            </div>
            <p className="itc-cdir-featured-desc">{meta.hubTagline}</p>
            <div className="itc-cdir-featured-foot">
              <span><WsIcon name="message" size={14} /> Real chats</span>
              <span><WsIcon name="video" size={14} /> Native P2P calls</span>
              <span><WsIcon name="check" size={14} /> No links</span>
            </div>
          </button>
        );
      })}

      <div className="itc-cdir-section-label">More native accounts</div>
      <div className="itc-cdir-grid">
        {apps.filter((a) => a.packageName === "com.whatsapp" || a.packageName === "org.thoughtcrime.securesms" || a.packageName === "com.facebook.orca").map((app) => {
          const meta = getCallWorkspaceMeta(app);
          const isWa = app.packageName === "com.whatsapp";
          const isSignal = app.packageName === "org.thoughtcrime.securesms";
          const connected = isWa ? whatsappConnected : (isSignal ? signalConnected : messengerConnected);
          const connectedLabel = isWa
            ? "Linked · chats & calls ready"
            : isSignal
            ? "Linked · E2EE chats ready"
            : "Signed in · chats & video calls ready";
          return (
            <button
              key={app.packageName}
              type="button"
              className="itc-cdir-card"
              style={{ "--cw-brand": meta.brand, "--cw-soft": meta.brandSoft }}
              onClick={() => onSelectApp(app)}
            >
              <div className="itc-cdir-card-top">
                <CallAppIcon app={app} size="sm" preferBundled />
                <span className="itc-cdir-card-chevron" aria-hidden="true"><WsIcon name="chevron" size={15} /></span>
              </div>
              <strong className="itc-cdir-card-name">{app.label}</strong>
              <span className={`itc-cdir-status${connected ? " is-connected" : ""}`}>
                <span className="itc-cdir-dot" />
                {connected ? connectedLabel : meta.capabilityLabel}
              </span>
              <p className="itc-cdir-card-desc">{meta.hubTagline}</p>
            </button>
          );
        })}
      </div>

      <div className="itc-cdir-section-label">Other calling apps & SDKs</div>
      <div className="itc-cdir-grid">
        {apps.filter((a) => !nativePkgs.has(a.packageName)).map((app) => {
          const meta = getCallWorkspaceMeta(app);
          return (
            <button
              key={app.packageName}
              type="button"
              className="itc-cdir-card"
              style={{ "--cw-brand": meta.brand, "--cw-soft": meta.brandSoft }}
              onClick={() => onSelectApp(app)}
            >
              <div className="itc-cdir-card-top">
                <CallAppIcon app={app} size="sm" preferBundled />
                <span className="itc-cdir-card-chevron" aria-hidden="true"><WsIcon name="chevron" size={15} /></span>
              </div>
              <strong className="itc-cdir-card-name">{app.label}</strong>
              <span className="itc-cdir-tag">{meta.capabilityLabel}</span>
              <p className="itc-cdir-card-desc">{meta.hubTagline}</p>
            </button>
          );
        })}
      </div>

      <div className="itc-cdir-note">
        <span className="itc-cdir-note-icon"><WsIcon name="shield" size={18} /></span>
        <div>
          <strong>Why some apps connect differently</strong>
          <p>
            Telegram and WhatsApp run native chats and video calls directly inside InspireTech. Messenger runs Meta's official web client for real chats and native video calls. Signal links as an official Linked Device for E2EE chats. Zoom uses the official Zoom SDK. Zangi and Viber launch their official mobile apps directly without links, or share private room invites.
          </p>
        </div>
      </div>
    </div>
  );
}

export function TelegramConnectWorkspace({
  handle,
  setHandle,
  code,
  setCode,
  password,
  setPassword,
  busy,
  needsPassword,
  statusInfo,
  callAppError,
  onSendCode,
  onSignIn,
  onRetryStatus,
  onBack,
}) {
  const [step, setStep] = useState("phone"); // "phone" | "code" | "password"
  const [localError, setLocalError] = useState("");

  useEffect(() => {
    void onRetryStatus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (needsPassword) setStep("password");
  }, [needsPassword]);

  const showServerConfigIssue = statusInfo && statusInfo.configured === false;
  const serverIssueText = statusInfo?.error || "";

  const submitPhone = async (forceSms = false) => {
    if (!handle.trim() || busy) return;
    setLocalError("");
    const ok = await onSendCode(forceSms);
    if (ok) setStep("code");
  };

  const submitCode = async () => {
    if (!code.trim() || busy) return;
    setLocalError("");
    const ok = await onSignIn();
    if (ok) setStep("phone");
  };

  const submitPassword = async () => {
    if (!password.trim() || busy) return;
    setLocalError("");
    const ok = await onSignIn();
    if (ok) {
      setCode("");
      setPassword("");
      setStep("phone");
    }
  };

  const goBack = () => {
    setLocalError("");
    if (step === "password") setStep("code");
    else if (step === "code") setStep("phone");
    else onBack();
  };

  const stepIndex = step === "phone" ? 0 : step === "code" ? 1 : 2;
  const errorText = localError || callAppError;

  return (
    <div className="itc-cw-shell" style={{ background: "#0e1621" }}>
      <div className="itc-cw-topbar">
        <button type="button" className="itc-cw-icon-btn" onClick={goBack} aria-label="Go back">
          <WsIcon name="back" size={20} />
        </button>
        <div className="itc-cw-topbar-title">
          <strong>Telegram</strong>
          <span className="itc-cw-status-sub">
            <span className="itc-cw-dot is-amber" /> Preview workspace · Not connected
          </span>
        </div>
        <span className="itc-cw-mini-badge">Native</span>
      </div>

      <div className="itc-cw-stage">
        {/* Authentic Telegram workspace preview: search bar + realistic chat rows,
            dimmed and locked behind the sign-in card until an account is connected. */}
        <div className="itc-cw-tg-preview" aria-hidden="true">
          <div className="itc-cw-tg-searchbar">
            <WsIcon name="search" size={15} />
            <span>Search chats and contacts</span>
          </div>
          <div className="itc-cw-tg-list">
            {TELEGRAM_PREVIEW_CHATS.map((chat) => (
              <div key={chat.name} className="itc-cw-tg-row">
                <span className="itc-cw-tg-avatar" style={{ background: chat.color }}>{chat.name.charAt(0)}</span>
                <div className="itc-cw-tg-row-body">
                  <div className="itc-cw-tg-row-top">
                    <strong>{chat.name}</strong>
                    <span>{chat.time}</span>
                  </div>
                  <div className="itc-cw-tg-row-bottom">
                    <span className="itc-cw-tg-msg">{chat.message}</span>
                    {chat.unread && <span className="itc-cw-tg-unread">{chat.unread}</span>}
                  </div>
                </div>
              </div>
            ))}
          </div>
          <div className="itc-cw-tg-locked-banner">
            <WsIcon name="lock" size={13} />
            <span>Your real chats appear here after sign-in</span>
          </div>
        </div>

        <div className="itc-cw-auth-card">
          <div className="itc-cw-steps-bar" aria-hidden="true">
            {[0, 1, 2].map((idx) => (
              <span key={idx} className={`itc-cw-step-seg${idx <= stepIndex ? " is-active" : ""}`} />
            ))}
          </div>

          {showServerConfigIssue && (
            <div className="itc-call-share-error" style={{ marginBottom: 14 }}>
              <div>{serverIssueText || "Telegram is not configured on the server yet (missing TELEGRAM_API_ID / TELEGRAM_API_HASH)."}</div>
              <button type="button" className="itc-tg-link-btn" style={{ marginTop: 8 }} onClick={() => void onRetryStatus()}>
                Retry connection
              </button>
            </div>
          )}

          {step === "phone" && (
            <div className="cw-auth-step" key="phone">
              <div className="itc-cw-brand-mark" aria-hidden="true">
                <svg width="26" height="26" viewBox="0 0 24 24" fill="currentColor"><path d="M21.4 3.3 2.9 10.5c-1 .4-1 1.8.1 2.1l4.6 1.4 1.8 5.3c.3.9 1.4 1.1 2 .4l2.5-2.4 4.7 3.4c.8.6 2 .1 2.2-.9l3.1-14.8c.2-1.1-.8-2-1.5-1.7ZM8.6 13.6l9.4-6.1c.3-.2.6.2.4.4l-7.7 7.3-.3 3-1.8-4.6Z" /></svg>
              </div>
              <h3>Log in to Telegram</h3>
              <p className="itc-cw-auth-sub">Enter your phone number to sync your Telegram chats and start native video calls inside InspireTech.</p>
              <label className="itc-cw-field-label" htmlFor="cw-tg-phone">Phone number</label>
              <input
                id="cw-tg-phone"
                type="tel"
                inputMode="tel"
                autoComplete="tel"
                className="itc-cw-input"
                value={handle}
                onChange={(e) => setHandle(e.target.value)}
                placeholder="+234 801 234 5678"
                disabled={busy}
                onKeyDown={(e) => { if (e.key === "Enter") void submitPhone(false); }}
              />
              <span className="itc-cw-hint">Full international format with country code (e.g. +234...).</span>
              <button
                type="button"
                className="itc-cw-primary-btn"
                disabled={busy || !handle.trim()}
                onClick={() => void submitPhone(false)}
              >
                {busy ? "Sending login code…" : "Continue"}
              </button>
              <button
                type="button"
                className="itc-cw-text-btn"
                disabled={busy || !handle.trim()}
                onClick={() => void submitPhone(true)}
              >
                Request code via SMS instead
              </button>
            </div>
          )}

          {step === "code" && (
            <div className="cw-auth-step" key="code">
              <div className="itc-cw-back-inline">
                <button type="button" className="itc-cw-back-link" onClick={() => setStep("phone")} disabled={busy}>
                  <WsIcon name="back" size={15} /> <span>{handle}</span>
                </button>
              </div>
              <h3>Enter login code</h3>
              <p className="itc-cw-auth-sub">Open Telegram on your other device to read the code we just sent. Enter it below to verify.</p>
              <input
                id="cw-tg-code"
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                className="itc-cw-input itc-cw-code-input"
                value={code}
                onChange={(e) => setCode(e.target.value)}
                placeholder="12345"
                disabled={busy}
                autoFocus
                onKeyDown={(e) => { if (e.key === "Enter") void submitCode(); }}
              />
              <button
                type="button"
                className="itc-cw-primary-btn"
                disabled={busy || !code.trim()}
                onClick={() => void submitCode()}
              >
                {busy ? "Verifying…" : "Verify code"}
              </button>
              <div className="itc-cw-inline-actions">
                <button type="button" className="itc-cw-text-btn" disabled={busy} onClick={() => void submitPhone(false)}>Resend code</button>
                <button type="button" className="itc-cw-text-btn" disabled={busy} onClick={() => void submitPhone(true)}>Send via SMS</button>
              </div>
            </div>
          )}

          {step === "password" && (
            <div className="cw-auth-step" key="password">
              <div className="itc-cw-back-inline">
                <span className="itc-cw-step-badge"><WsIcon name="lock" size={13} /> Two-factor authentication</span>
              </div>
              <h3>Two-step verification</h3>
              <p className="itc-cw-auth-sub">Your account is protected with a cloud password. Enter it to complete sign-in.</p>
              <input
                id="cw-tg-password"
                type="password"
                autoComplete="current-password"
                className="itc-cw-input"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Telegram cloud password"
                disabled={busy}
                autoFocus
                onKeyDown={(e) => { if (e.key === "Enter") void submitPassword(); }}
              />
              <button
                type="button"
                className="itc-cw-primary-btn"
                disabled={busy || !password.trim()}
                onClick={() => void submitPassword()}
              >
                {busy ? "Signing in…" : "Finish sign in"}
              </button>
            </div>
          )}

          {errorText && <div className="itc-call-share-error" style={{ marginTop: 12 }}>{errorText}</div>}
        </div>
      </div>

      <div className="itc-cw-cap-row">
        <div className="itc-cw-cap-item"><WsIcon name="users" size={16} /><span>Real contacts</span></div>
        <div className="itc-cw-cap-item"><WsIcon name="video" size={16} /><span>Native P2P calls</span></div>
        <div className="itc-cw-cap-item"><WsIcon name="shield" size={16} /><span>Session secured</span></div>
      </div>
    </div>
  );
}

export function ExternalCallAppWorkspace({
  app,
  isRunning,
  selectedFile,
  imagePreview,
  onBack,
  onOpenStudio,
  onOpenRoomLink,
}) {
  const meta = getCallWorkspaceMeta(app);
  const [mode, setMode] = useState("direct"); // "direct" | "invite"
  const [phone, setPhone] = useState("");
  const [localError, setLocalError] = useState("");
  const [busy, setBusy] = useState(false);
  const nativeAndroid = isNativeAndroid();

  const handlePickContact = async () => {
    setLocalError("");
    const contact = await pickContact();
    if (contact?.phone) setPhone(contact.phone);
  };

  const handleDirectLaunch = async () => {
    if (busy) return;
    setBusy(true);
    setLocalError("");
    try {
      const res = await openWithApp({
        packageName: app.packageName,
        mode: phone.trim() ? "dial" : "open",
        phone: phone.trim(),
        text: "Let's start a live call",
      });
      if (res && res.launched === false && res.error) {
        setLocalError(res.error);
      }
    } catch (err) {
      setLocalError(err?.message || `Could not open ${app.label}.`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="itc-cw-shell itc-cw-ext-shell"
      style={{ background: meta.surfaceBg, "--cw-brand": meta.brand, "--cw-soft": meta.brandSoft, "--cw-panel": meta.panelBg, "--cw-elev": meta.elevatedBg }}
    >
      <div className="itc-cw-topbar">
        <button type="button" className="itc-cw-icon-btn" onClick={onBack} aria-label="Back to calling apps">
          <WsIcon name="back" size={20} />
        </button>
        <CallAppIcon app={app} size="xs" preferBundled />
        <div className="itc-cw-topbar-title">
          <strong>{app.label}</strong>
          <span className="itc-cw-status-sub">
            <span className="itc-cw-dot is-amber" /> External app · Not linked as an account
          </span>
        </div>
      </div>

      <div className="itc-cw-segment" role="tablist" aria-label="Calling mode">
        <button
          type="button"
          role="tab"
          aria-selected={mode === "direct"}
          className={mode === "direct" ? "is-active" : ""}
          onClick={() => { setMode("direct"); setLocalError(""); }}
        >
          <WsIcon name="phone" size={15} /> Direct app call
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={mode === "invite"}
          className={mode === "invite" ? "is-active" : ""}
          onClick={() => { setMode("invite"); setLocalError(""); }}
        >
          <WsIcon name="link" size={15} /> Room invite
        </button>
      </div>

      <div className="itc-cw-ext-body" key={mode}>
        {/* Live character / reference preview card */}
        <div className="itc-cw-preview-card" style={{ background: meta.panelBg }}>
          <div className="itc-cw-preview-thumb" style={{ background: meta.elevatedBg }}>
            {imagePreview ? (
              <img src={imagePreview} alt="Character reference preview" />
            ) : (
              <span className="itc-cw-preview-placeholder"><WsIcon name="video" size={26} /></span>
            )}
            {isRunning && <span className="itc-cw-live-tag">LIVE</span>}
          </div>
          <div className="itc-cw-preview-meta">
            <strong>{selectedFile ? "Character reference ready" : "Select character reference"}</strong>
            <span>
              {isRunning
                ? "Live transformation is running"
                : selectedFile
                ? `${selectedFile.name} · ready to go live`
                : "Pick a reference photo in Studio first"}
            </span>
          </div>
          {!selectedFile && (
            <button type="button" className="itc-cw-small-btn" onClick={onOpenStudio}>Studio</button>
          )}
        </div>

        {mode === "direct" ? (
          <div className="cw-auth-step itc-cw-panel-card" style={{ background: meta.panelBg }}>
            <h4>Call inside {app.label}</h4>
            <p className="itc-cw-ext-sub">Opens {app.label} directly on your contact — no link message is sent to them.</p>

            <label className="itc-cw-field-label" htmlFor="cw-ext-phone">Contact phone number</label>
            <div className="itc-cw-phone-row">
              <input
                id="cw-ext-phone"
                type="tel"
                inputMode="tel"
                className="itc-cw-input"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                placeholder="+234 801 234 5678 (optional)"
              />
              {nativeAndroid && (
                <button type="button" className="itc-cw-small-btn" onClick={() => void handlePickContact()} title="Pick from phone contacts">
                  <WsIcon name="contacts" size={17} /> Contacts
                </button>
              )}
            </div>

            <button
              type="button"
              className="itc-cw-primary-btn"
              style={{ background: meta.brand, borderColor: "transparent" }}
              disabled={busy}
              onClick={() => void handleDirectLaunch()}
            >
              {busy ? "Opening app…" : `Open ${app.label} directly`}
            </button>

            <div className="itc-cw-info-box" style={{ background: meta.brandSoft }}>
              <p>{meta.note}</p>
            </div>

            <div className="itc-cw-pc-tip">
              <strong>No link needed on PC?</strong> Open {app.label} on your computer and choose <b>InspireTech Camera</b> as your webcam — native calls carry your live character without any link.
            </div>
          </div>
        ) : (
          <div className="cw-auth-step itc-cw-panel-card" style={{ background: meta.panelBg }}>
            <h4>Private room session</h4>
            <p className="itc-cw-ext-sub">Best for phones: your character goes live in a private WebRTC room and {app.label} shares the invite.</p>

            <div className="itc-cw-check-row">
              <span className={`itc-cw-check-dot${selectedFile ? " is-done" : ""}`}>{selectedFile ? <WsIcon name="check" size={14} /> : null}</span>
              <div><strong>Reference selected</strong><p>{selectedFile ? selectedFile.name : "Upload a character image in Studio"}</p></div>
            </div>
            <div className="itc-cw-check-row">
              <span className={`itc-cw-check-dot${isRunning ? " is-done" : ""}`}>{isRunning ? <WsIcon name="check" size={14} /> : null}</span>
              <div><strong>Live feed</strong><p>{isRunning ? "Transformation already live" : "Starts automatically for you"}</p></div>
            </div>

            <button
              type="button"
              className="itc-cw-primary-btn"
              style={{ background: meta.brand, borderColor: "transparent" }}
              onClick={onOpenRoomLink}
            >
              Continue with {app.label}
            </button>
            <p className="itc-cw-fineprint">Guests open the private link in their browser and see your live character — no app download needed.</p>
          </div>
        )}

        {localError && <div className="itc-call-share-error" style={{ marginTop: 10 }}>{localError}</div>}
      </div>
    </div>
  );
}
