import React, { useState } from "react";
import { Link } from "react-router-dom";
import { WHATSAPP_ACCESS_REQUEST_MESSAGE } from "./siteConfig";
import { LogoLockup } from "./Logo.jsx";
import WhatsAppLink from "./WhatsAppLink.jsx";
import { isLiveChatEnabled, openLiveChat } from "./liveChat.js";

export default function AccessGate({
  onAuthenticated,
  tokenError = "",
  embedded = false,
  companionMode = false,
  loading = false,
  setupMessage = "",
  hideHomeLink = false,
}) {
  const [tokenInput, setTokenInput] = useState("");
  const [installVirtualMic, setInstallVirtualMic] = useState(false);

  const submit = () => {
    const trimmed = tokenInput.trim();
    if (!trimmed || loading) return;
    onAuthenticated(trimmed, { skipVirtualMic: !installVirtualMic });
  };

  const wrapClass = embedded
    ? "itc-access-wrap-embedded"
    : companionMode
    ? "itc-access-wrap-companion"
    : "itc-access-wrap";
  const cardClass = embedded
    ? "itc-access-card itc-access-card-embedded"
    : companionMode
    ? "itc-access-card itc-access-card-companion"
    : "itc-access-card";

  return (
    <div className={wrapClass}>
      <div className={cardClass}>
        <div className="itc-access-brand">
          <LogoLockup size="sm" />
        </div>
        <h1 className="itc-access-title">
          {companionMode
            ? "Sign in to InspireTech Desktop"
            : embedded
            ? "Enter your access token"
            : "Sign in to the studio"}
        </h1>
        <p className="itc-access-subtitle">
          {companionMode
            ? "Enter your access token. We'll install the InspireTech Camera driver if needed (UAC only on first setup). Close Chrome if install is prompted. VB-CABLE is optional."
            : "Paste the access token you received from us. Tokens are issued manually after you request access."}
        </p>
        <input
          type="text"
          value={tokenInput}
          onChange={(e) => setTokenInput(e.target.value)}
          placeholder="e.g. 3f2a9c1e-4b6d-4a8e-9c2f-1d7e5a6b8c90"
          className="itc-access-input"
          disabled={loading}
          onKeyDown={(e) => {
            if (e.key === "Enter") submit();
          }}
        />
        {companionMode && (
          <label className="itc-access-option">
            <input
              type="checkbox"
              checked={installVirtualMic}
              onChange={(e) => setInstallVirtualMic(e.target.checked)}
              disabled={loading}
            />
            <span>
              Also install VB-CABLE virtual microphone (optional — only needed if you want
              changed voice routed into calling apps instead of your physical mic).
            </span>
          </label>
        )}
        {tokenError && <div className="itc-access-error">{tokenError}</div>}
        {setupMessage && <div className="itc-access-setup">{setupMessage}</div>}
        <button
          className="itc-btn itc-btn-primary"
          style={{ width: "100%" }}
          disabled={!tokenInput.trim() || loading}
          onClick={submit}
        >
          {loading
            ? "Please wait…"
            : companionMode
            ? installVirtualMic
              ? "Continue & install drivers"
              : "Continue & install camera"
            : "Open Studio"}
        </button>
        {isLiveChatEnabled() ? (
          <button
            type="button"
            className="itc-access-livechat"
            onClick={() => openLiveChat(WHATSAPP_ACCESS_REQUEST_MESSAGE)}
          >
            Live chat — need help?
          </button>
        ) : null}
        <WhatsAppLink message={WHATSAPP_ACCESS_REQUEST_MESSAGE}>
          💬 Or message us on WhatsApp
        </WhatsAppLink>
        {!embedded && !companionMode && !hideHomeLink && (
          <Link to="/" className="itc-access-back">
            ← Back to home
          </Link>
        )}
      </div>
    </div>
  );
}
