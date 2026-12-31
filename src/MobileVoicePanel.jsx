import React, { useRef, useState } from "react";

function WaveIcon({ size = 18 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M2 12h2l3-7 4 14 4-11 2 4h5" />
    </svg>
  );
}

export function voiceOptionLabel(v) {
  const name = v.name || v.label || v.voice_id;
  const cat = String(v.category || "").toLowerCase();
  if (cat === "cloned") return `${name} (Cloned)`;
  if (cat === "professional") return `${name} (Pro clone)`;
  return name;
}

export function MobileVoiceCard({
  enabled,
  status,
  voices = [],
  voicesLoading = false,
  voicesError = "",
  selectedVoiceId = "",
  onToggle,
  onSelectVoice,
  onRefreshVoices,
  onPreviewVoice,
  previewBusyId = "",
  previewPlayingId = "",
  statusInfo = null,
  error = "",
  message = "",
  busy = false,
  onOpenCredits,
  studioRunningNoBus = false,
  cloneBusy = false,
  cloneError = "",
  cloneSuccess = "",
  onCloneVoice,
}) {
  const selectedVoice = voices.find((v) => v.voice_id === selectedVoiceId);
  const notConfigured = Boolean(statusInfo && statusInfo.configured === false);
  const noPlan = Boolean(statusInfo && statusInfo.voiceChangerAccess === false);

  const [showCloneForm, setShowCloneForm] = useState(false);
  const [cloneName, setCloneName] = useState("");
  const [cloneFile, setCloneFile] = useState(null);
  const [cloneRemoveBg, setCloneRemoveBg] = useState(false);
  const fileInputRef = useRef(null);

  let statusLabel = "Off — using your natural voice";
  let dotClass = "";
  if (busy || status === "connecting") {
    statusLabel = message || "Starting ElevenLabs voice...";
    dotClass = " is-warn";
  } else if (enabled && status === "active") {
    statusLabel = `Live voice${selectedVoice ? `: ${selectedVoice.name || selectedVoice.voice_id}` : ""}`;
    dotClass = " is-live";
  } else if (enabled && status === "off") {
    statusLabel = "Voice ready — natural voice active";
    dotClass = " is-warn";
  } else if (status === "error" || error) {
    statusLabel = "Voice changer off — using your natural voice";
    dotClass = " is-error";
  }

  const handleCloneSubmit = async (e) => {
    e.preventDefault();
    if (!cloneFile || !onCloneVoice || cloneBusy) return;
    const res = await onCloneVoice(cloneFile, cloneName.trim(), cloneRemoveBg);
    if (res && res.ok) {
      setCloneName("");
      setCloneFile(null);
      if (fileInputRef.current) fileInputRef.current.value = "";
      setShowCloneForm(false);
    }
  };

  return (
    <section className={`itc-rvc-card itc-voice-card${enabled ? " is-on" : ""}`} aria-label="ElevenLabs Voice Changer">
      <div className="itc-rvc-card-head">
        <span className="itc-rvc-icon-box"><WaveIcon size={20} /></span>
        <div className="itc-rvc-head-copy">
          <div className="itc-rvc-title-row">
            <strong>Voice Changer</strong>
            <span className="itc-rvc-tag">ElevenLabs</span>
          </div>
          <p>Change your voice into another realistic voice in live &amp; calls.</p>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={enabled}
          aria-label={enabled ? "Turn off voice changer" : "Turn on voice changer"}
          className={`itc-rvc-switch${enabled ? " is-on" : ""}`}
          onClick={() => onToggle(!enabled)}
          disabled={busy || noPlan || notConfigured}
        >
          <span className="itc-rvc-knob" />
        </button>
      </div>

      <div className="itc-rvc-status-row">
        <span className={`itc-rvc-dot${dotClass}`} />
        <span>{statusLabel}</span>
      </div>

      {(error || (status === "error" && message)) && (
        <div className="itc-rvc-error">{error || message}</div>
      )}

      <div className="itc-rvc-voice-row">
        <select
          className="itc-rvc-select"
          value={selectedVoiceId}
          onChange={(e) => onSelectVoice(e.target.value)}
          disabled={voicesLoading || voices.length === 0}
          aria-label="Choose ElevenLabs voice"
        >
          {voicesLoading && <option value="">Loading voices...</option>}
          {!voicesLoading && voices.length === 0 && <option value="">No voices loaded</option>}
          {voices.map((v) => (
            <option key={v.voice_id} value={v.voice_id}>{voiceOptionLabel(v)}</option>
          ))}
        </select>
        <button
          type="button"
          className="itc-rvc-preview-btn"
          onClick={() => onPreviewVoice(selectedVoiceId)}
          disabled={!selectedVoiceId || Boolean(previewBusyId)}
        >
          {previewBusyId ? "..." : previewPlayingId === selectedVoiceId ? "Stop" : "Preview"}
        </button>
      </div>

      {voicesError && (
        <div className="itc-rvc-error">{voicesError}</div>
      )}

      {cloneSuccess && !cloneError && (
        <div className="itc-rvc-hint itc-voice-ok" role="status">{cloneSuccess}</div>
      )}

      {onCloneVoice && statusInfo?.voiceChangerAccess !== false && (
        <div className="itc-voice-clone-area">
          {!showCloneForm ? (
            <button
              type="button"
              className="itc-voice-clone-toggle"
              onClick={() => setShowCloneForm(true)}
              disabled={notConfigured}
            >
              + Clone a new voice from audio
            </button>
          ) : (
            <form className="itc-voice-clone-box" onSubmit={handleCloneSubmit}>
              <div className="itc-voice-clone-title">Add a cloned voice</div>
              <input
                type="text"
                className="itc-voice-clone-input"
                placeholder="Voice name (e.g. Mum's voice)"
                value={cloneName}
                maxLength={60}
                onChange={(e) => setCloneName(e.target.value)}
                aria-label="Cloned voice name"
              />
              <input
                ref={fileInputRef}
                type="file"
                className="itc-voice-clone-file"
                accept="audio/*,video/mp4,.wav,.mp3,.m4a,.ogg,.webm,.flac"
                onChange={(e) => setCloneFile(e.target.files?.[0] || null)}
                aria-label="Voice sample audio file"
              />
              <label className="itc-voice-clone-check">
                <input
                  type="checkbox"
                  checked={cloneRemoveBg}
                  onChange={(e) => setCloneRemoveBg(e.target.checked)}
                />
                <span>Remove background noise from sample</span>
              </label>
              <p className="itc-voice-clone-hint">
                Use 30–120 seconds of clear solo speech (no music). Uses Instant Voice Cloning on your ElevenLabs plan.
              </p>
              {cloneError && <div className="itc-rvc-error">{cloneError}</div>}
              <div className="itc-voice-clone-actions">
                <button type="submit" className="itc-voice-clone-submit" disabled={!cloneFile || cloneBusy}>
                  {cloneBusy ? "Cloning..." : "Clone & add"}
                </button>
                <button
                  type="button"
                  className="itc-rvc-refresh-btn"
                  onClick={() => { setShowCloneForm(false); }}
                  disabled={cloneBusy}
                >
                  Cancel
                </button>
              </div>
            </form>
          )}
        </div>
      )}

      <div className="itc-rvc-card-foot">
        <span>Cloud voice has ~1.5–3s delay — speak in short phrases.</span>
        <button type="button" className="itc-rvc-refresh-btn" onClick={onRefreshVoices} disabled={voicesLoading || cloneBusy}>
          {voicesLoading ? "Loading..." : "Refresh"}
        </button>
      </div>

      {studioRunningNoBus && (
        <p className="itc-rvc-hint">Voice applies to live calls right now. Restart Studio Go Live to also feed it into character lip-sync.</p>
      )}

      {notConfigured && (
        <div className="itc-rvc-info-box">
          ElevenLabs is not connected on the backend yet. Add <b>ELEVENLABS_API_KEY</b> in Railway Variables for your backend service, then tap <b>Refresh</b>.
        </div>
      )}

      {noPlan && (
        <div className="itc-rvc-info-box is-upgrade">
          <p>{statusInfo.upgradeMessage || "Voice changer requires a plan of at least 1,000 credits."}</p>
          {onOpenCredits && (
            <button type="button" className="itc-rvc-credits-btn" onClick={onOpenCredits}>View Voice Plans</button>
          )}
        </div>
      )}
    </section>
  );
}

export function VoiceQuickBar({
  enabled,
  status,
  voices = [],
  selectedVoiceId = "",
  onToggle,
  onSelectVoice,
  onRefresh,
  busy = false,
  onDarkCall = false,
}) {
  const selected = voices.find((v) => v.voice_id === selectedVoiceId);
  const label = busy || status === "connecting"
    ? "Voice starting..."
    : enabled
      ? `Voice: ${selected ? (selected.name || selected.voice_id) : "Changed voice"}`
      : "Voice: Original";

  return (
    <div className={`itc-rvc-quick-bar${onDarkCall ? " is-call" : ""}`}>
      <button
        type="button"
        className={`itc-rvc-quick-toggle${enabled ? " is-on" : ""}`}
        onClick={() => onToggle(!enabled)}
        disabled={busy}
        aria-label={enabled ? "Turn off voice changer" : "Turn on voice changer"}
      >
        <WaveIcon size={15} />
        <span>{label}</span>
        <span className={`itc-rvc-quick-pill${enabled ? " is-on" : ""}`}>{enabled ? "ON" : "OFF"}</span>
      </button>
      <select
        className="itc-rvc-quick-select"
        value={selectedVoiceId}
        onChange={(e) => onSelectVoice(e.target.value)}
        onClick={(e) => {
          e.stopPropagation();
          if (!voices.length) onRefresh?.();
        }}
        aria-label="Select ElevenLabs voice"
      >
        {voices.length === 0 && (
          <option value={selectedVoiceId || ""} onClick={() => onRefresh?.()}>
            {selected ? selected.name : "Load voices"}
          </option>
        )}
        {voices.map((v) => (
          <option key={v.voice_id} value={v.voice_id}>{voiceOptionLabel(v)}</option>
        ))}
      </select>
    </div>
  );
}
