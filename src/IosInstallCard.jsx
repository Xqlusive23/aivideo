import React, { useState } from "react";

function ShareIcon() {
  return (
    <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M12 16V3" />
      <path d="m7 8 5-5 5 5" />
      <path d="M5 12v7a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-7" />
    </svg>
  );
}

export function isIosDevice() {
  if (typeof navigator === "undefined") return false;
  const ua = navigator.userAgent || "";
  return /iPhone|iPad|iPod/i.test(ua) || (navigator.platform === "MacIntel" && (navigator.maxTouchPoints || 0) > 1);
}

export function isStandaloneDisplay() {
  if (typeof window === "undefined") return false;
  return Boolean(window.navigator?.standalone || window.matchMedia?.("(display-mode: standalone)")?.matches);
}

export default function IosInstallCard() {
  const [dismissed, setDismissed] = useState(() => {
    try { return sessionStorage.getItem("inspiretech_ios_install_dismissed") === "1"; } catch { return false; }
  });

  if (!isIosDevice() || isStandaloneDisplay() || dismissed) return null;

  const isSafari = /Safari/i.test(navigator.userAgent || "") && !/CriOS|FxiOS|EdgiOS/i.test(navigator.userAgent || "");

  const dismiss = () => {
    setDismissed(true);
    try { sessionStorage.setItem("inspiretech_ios_install_dismissed", "1"); } catch { /* ignore */ }
  };

  return (
    <section className="itc-ios-install-card" aria-label="Install InspireTech on iOS">
      <div className="itc-ios-install-top">
        <img src="/apple-touch-icon.png" alt="" className="itc-ios-install-icon" width={44} height={44} />
        <div className="itc-ios-install-title-wrap">
          <strong>Get the iPhone App</strong>
          <span>Add InspireTech to your Home Screen — full screen, no browser bars.</span>
        </div>
        <button type="button" className="itc-ios-install-close" onClick={dismiss} aria-label="Dismiss install tip">×</button>
      </div>

      <ol className="itc-ios-install-steps">
        <li><span className="itc-ios-step-num">1</span><p>Tap the <b>Share</b> button <span className="itc-ios-inline-icon"><ShareIcon /></span> {isSafari ? "in Safari" : "at the bottom of your screen"}.</p></li>
        <li><span className="itc-ios-step-num">2</span><p>Scroll down and tap <b>Add to Home Screen</b>.</p></li>
        <li><span className="itc-ios-step-num">3</span><p>Tap <b>Add</b>, then open <b>InspireTech</b> from your Home Screen to sign in.</p></li>
      </ol>

      {!isSafari && (
        <p className="itc-ios-safari-note">For best microphone, camera and call-audio support on iOS, open this page in <b>Safari</b> before adding to Home Screen.</p>
      )}
    </section>
  );
}
