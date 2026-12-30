import React, { useState } from "react";
import { CallAppIcon } from "./CallLinkShare.jsx";
import { copyText, isNativeAndroid, openWithApp } from "./callApps.js";

const ZG_VARS = {
  "--app-bg": "#111621",
  "--app-panel": "#19202e",
  "--app-elev": "#232c3f",
  "--app-accent": "#3276f5",
  "--app-bubble-out": "#2f6df2",
  "--app-bubble-in": "#253044",
  "--app-unread": "#3276f5",
};

function formatZangiId(raw) {
  const digits = String(raw || "").replace(/\D/g, "").slice(0, 12);
  if (digits.length <= 2) return digits;
  if (digits.length <= 6) return `${digits.slice(0, 2)} ${digits.slice(2)}`;
  return `${digits.slice(0, 2)} ${digits.slice(2, 6)} ${digits.slice(6)}`;
}

export default function ZangiWorkspace({
  app,
  isRunning,
  selectedFile,
  imagePreview,
  onBack,
  onOpenStudio,
  onOpenRoomLink,
}) {
  const [mode, setMode] = useState("open"); // "open" | "invite"
  const [zangiId, setZangiId] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const nativeAndroid = isNativeAndroid();
  const digits = String(zangiId || "").replace(/\D/g, "");

  const handleCopyId = async () => {
    setNotice("");
    setError("");
    if (!digits) {
      setError("Enter the contact's Zangi Private Number first.");
      return;
    }
    const ok = await copyText(digits);
    if (ok) setNotice(`Copied ${formatZangiId(digits)} — paste it into Zangi's Search box.`);
    else setError("Could not access clipboard on this device.");
  };

  const handleOpenApp = async () => {
    if (busy) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      // Open synchronously first (before any await) so mobile browsers don't
      // block window.open from losing user activation during clipboard write.
      const openPromise = openWithApp({
        packageName: app?.packageName || "com.beint.zangi",
        mode: "open",
      });
      let copied = false;
      if (digits) {
        copied = await copyText(digits);
      }
      const res = await openPromise;
      if (res && res.launched === false) {
        setError(
          nativeAndroid
            ? (res.error || "Zangi is not installed on this phone.")
            : (res.error || "Open Zangi on your phone to place the call.")
        );
        return;
      }
      if (copied) {
        setNotice(`Zangi ID copied to clipboard — open Search in Zangi and paste to find your contact. No link was sent.`);
      } else if (nativeAndroid) {
        setNotice("Opened the Zangi app directly. Choose a contact and tap video call.");
      } else {
        setNotice("Opening Zangi. Tip: install the InspireTech Android app (APK) to launch Zangi directly in one tap without browser tabs.");
      }
    } catch (e) {
      setError(e?.message || "Could not open Zangi.");
    } finally {
      setBusy(false);
    }
  };

  const openPlayStore = () => {
    if (typeof window !== "undefined") {
      window.open("https://play.google.com/store/apps/details?id=com.beint.zangi", "_blank", "noopener,noreferrer");
    }
  };

  return (
    <div className="itc-wa-shell" style={{ ...ZG_VARS, background: ZG_VARS["--app-bg"] }}>
      <div className="itc-wa-topbar">
        <button type="button" className="itc-cw-icon-btn" onClick={onBack} aria-label="Back to calling apps">‹</button>
        <CallAppIcon packageName="com.beint.zangi" size="xs" preferBundled />
        <div className="itc-wa-topbar-title" style={{ minWidth: 0, flex: 1 }}>
          <strong style={{ fontSize: 15, color: "#f8fafc" }}>Zangi</strong>
          <span className="itc-wa-substatus">
            <span className="itc-cw-dot is-amber" /> Official mobile app · Direct launch
          </span>
        </div>
        <span className="itc-msn-badge" style={{ color: "#93c5fd", background: "rgba(50,118,245,0.18)" }}>Mobile app</span>
      </div>

      <div className="itc-wa-segment" style={{ margin: "12px 13px 0" }}>
        <button type="button" className={mode === "open" ? "is-active" : ""} onClick={() => { setMode("open"); setError(""); setNotice(""); }}>
          Open Zangi app
        </button>
        <button type="button" className={mode === "invite" ? "is-active" : ""} onClick={() => { setMode("invite"); setError(""); setNotice(""); }}>
          Room invite
        </button>
      </div>

      <div style={{ padding: "12px 13px 14px" }}>
        {/* Live character preview */}
        <div className="itc-cw-preview-card" style={{ background: ZG_VARS["--app-panel"] }}>
          <div className="itc-cw-preview-thumb" style={{ background: ZG_VARS["--app-elev"] }}>
            {imagePreview ? (
              <img src={imagePreview} alt="Character reference preview" />
            ) : (
              <span style={{ color: "#93c5fd", display: "flex" }}>
                <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><rect x="2" y="6" width="13" height="12" rx="2.5" /><path d="m15 10 7-4v12l-7-4" /></svg>
              </span>
            )}
            {isRunning && <span className="itc-cw-live-tag">LIVE</span>}
          </div>
          <div className="itc-cw-preview-meta">
            <strong>{selectedFile ? "Character reference ready" : "Select character reference"}</strong>
            <span>{isRunning ? "Live transformation running" : selectedFile ? `${selectedFile.name} · ready` : "Pick a reference in Studio first"}</span>
          </div>
          {!selectedFile && (
            <button type="button" className="itc-wa-secondary-btn" style={{ width: "auto", marginTop: 0, padding: "7px 12px" }} onClick={onOpenStudio}>
              Studio
            </button>
          )}
        </div>

        {mode === "open" ? (
          <div className="cw-auth-step" style={{ marginTop: 12, padding: 16, borderRadius: 18, background: ZG_VARS["--app-panel"] }}>
            <h3 style={{ margin: "0 0 6px", fontSize: 17, fontWeight: 800, color: "#f8fafc" }}>Call on Zangi (no links)</h3>
            <p className="itc-wa-auth-sub">
              Opens the official Zangi app directly on your phone — never opens a share sheet and never sends a link message to your contact.
            </p>

            <label className="itc-cw-field-label" htmlFor="zg-private-number">Contact's Zangi Private Number</label>
            <div className="itc-zg-id-row">
              <input
                id="zg-private-number"
                type="text"
                inputMode="numeric"
                className="itc-wa-input"
                value={formatZangiId(zangiId)}
                onChange={(e) => setZangiId(e.target.value)}
                placeholder="XX XXXX XXXX"
                autoComplete="off"
              />
              <button type="button" className="itc-wa-secondary-btn" style={{ width: "auto", marginTop: 0, padding: "10px 13px", flex: "0 0 auto" }} onClick={() => void handleCopyId()}>
                Copy
              </button>
            </div>
            <span className="itc-cw-hint">
              Zangi uses a 10-digit Private Number, not a phone number. Leave blank to pick from your Zangi contacts inside the app.
            </span>

            <button
              type="button"
              className="itc-wa-primary-btn"
              style={{ marginTop: 14 }}
              disabled={busy}
              onClick={() => void handleOpenApp()}
            >
              {busy ? "Opening Zangi…" : "Open Zangi app"}
            </button>

            {notice && <div className="itc-zg-copy-state">{notice}</div>}
            {error && (
              <>
                <div className="itc-call-share-error" style={{ marginTop: 12 }}>{error}</div>
                {error.toLowerCase().includes("not installed") && (
                  <button type="button" className="itc-wa-secondary-btn" onClick={openPlayStore}>Install Zangi from Google Play</button>
                )}
              </>
            )}

            <div className="itc-zg-callout">
              <strong>Why Zangi doesn't have a QR / account login here</strong>
              <p style={{ margin: "6px 0 0" }}>
                Zangi is <b>mobile-only</b> with no public web or desktop client, and officially enforces <b>one account on one device</b> — a server-side login would sign your phone out.
              </p>
            </div>

            <div className="itc-zg-callout">
              <strong>How character video works with Zangi</strong>
              <p style={{ margin: "6px 0 0" }}>
                Calls made inside Zangi on this phone use Zangi's built-in phone camera. To show a remote person your <b>live character</b> instead, switch to the <b>Room invite</b> tab — they watch your transformed feed in a private room.
              </p>
            </div>
          </div>
        ) : (
          <div className="cw-auth-step" style={{ marginTop: 12, padding: 16, borderRadius: 18, background: ZG_VARS["--app-panel"] }}>
            <h3 style={{ margin: "0 0 6px", fontSize: 17, fontWeight: 800, color: "#f8fafc" }}>Show your character in a private room</h3>
            <p className="itc-wa-auth-sub">
              Your character goes live in a private room and Zangi shares the invite to your contact.
            </p>

            <div className="itc-cw-check-row">
              <span className={`itc-cw-check-dot${selectedFile ? " is-done" : ""}`}>{selectedFile ? "✓" : null}</span>
              <div><strong>Reference selected</strong><p>{selectedFile ? selectedFile.name : "Upload a character image in Studio"}</p></div>
            </div>
            <div className="itc-cw-check-row">
              <span className={`itc-cw-check-dot${isRunning ? " is-done" : ""}`}>{isRunning ? "✓" : null}</span>
              <div><strong>Live feed</strong><p>{isRunning ? "Transformation already live" : "Starts automatically for you"}</p></div>
            </div>

            <button type="button" className="itc-wa-primary-btn" onClick={onOpenRoomLink}>
              Continue with Zangi room invite
            </button>
            <p className="itc-wa-fineprint">Guests open the private link in their browser and see your live character — no app download needed.</p>
          </div>
        )}
      </div>
    </div>
  );
}
