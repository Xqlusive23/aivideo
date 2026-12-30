import React from "react";
import { Link } from "react-router-dom";
import { AndroidDownloadButton, Reveal, WindowsDownloadButton, useIsMobileDevice } from "./ui.jsx";

const INCLUDED = [
  "Virtual camera → InspireTech Camera",
  "Virtual mic → VB-Audio CABLE Output",
  "Bundled studio, no browser tab needed",
  "Works with Zoom, Discord, Telegram, Meet and more",
];

const REQUIREMENTS = [
  "Windows 10 or 11 (64-bit)",
  "A webcam and microphone",
  "An access token to sign in",
  "Administrator prompt on first driver install",
];

export default function SiteDownload() {
  const isMobileDevice = useIsMobileDevice();

  return (
    <>
      <section className="site-hero">
        <div className="site-container">
          <Reveal className="site-section-head site-section-head--center">
            <p className="site-kicker">Download</p>
            <h1 className="site-h1">
              The full pipeline, <span className="site-accent-text">on your desktop.</span>
            </h1>
            <p className="site-lead" style={{ marginLeft: "auto", marginRight: "auto" }}>
              The InspireTech desktop app bundles the web studio with a virtual camera and microphone setup
              wizard. First launch installs the drivers your calling apps need.
            </p>
          </Reveal>

          <Reveal className="site-download">
            <div>
              <h2 className="site-h2" style={{ fontSize: "1.6rem" }}>
                InspireTech for Windows
              </h2>
              <p className="site-text">
                Install once, then every call app sees InspireTech Camera as a normal webcam. No OBS, no
                window capture, no second screen.
              </p>
              <ul className="site-download-list">
                {INCLUDED.map((item) => (
                  <li key={item}>{item}</li>
                ))}
              </ul>
            </div>
            <div className="site-download-actions">
              <WindowsDownloadButton
                className="site-btn site-btn--primary"
                disabled={isMobileDevice}
              />
              <AndroidDownloadButton className="site-btn site-btn--primary" />
              <Link to="/app" className="site-btn site-btn--ghost">
                Or use the web studio
              </Link>
              <p className="site-download-meta">Free installer · updates in-app</p>
            </div>
          </Reveal>
        </div>
      </section>

      <section className="site-section site-section--tight">
        <div className="site-container">
          <div className="site-grid site-grid--2">
            <Reveal className="site-card">
              <p className="site-kicker" style={{ marginBottom: 14 }}>
                Requirements
              </p>
              <h3 className="site-card-title">What you need</h3>
              <ul className="site-download-list">
                {REQUIREMENTS.map((item) => (
                  <li key={item}>{item}</li>
                ))}
              </ul>
            </Reveal>
            <Reveal className="site-card" delay={1}>
              <p className="site-kicker" style={{ marginBottom: 14 }}>
                First launch
              </p>
              <h3 className="site-card-title">Automatic driver setup</h3>
              <p className="site-card-body">
                On first sign-in the app installs the virtual camera driver (one UAC prompt). The virtual
                microphone via VB-CABLE is optional and only needed if you want a changed voice routed into
                calls.
              </p>
              <div className="site-btn-row" style={{ marginTop: 20 }}>
                <Link to="/access" className="site-btn site-btn--ghost site-btn--sm">
                  Get a token
                </Link>
              </div>
            </Reveal>
          </div>
        </div>
      </section>

      <section className="site-section site-section--tight">
        <div className="site-container">
          <Reveal className="site-cta">
            <h2 className="site-h2" style={{ marginBottom: 12 }}>
              Ready to install?
            </h2>
            <p className="site-lead" style={{ marginLeft: "auto", marginRight: "auto" }}>
              Download the app, paste your token and go live. Buttons above always point at the newest
              release, and the app updates itself in place.
            </p>
            <div className="site-btn-row">
              <WindowsDownloadButton
                className="site-btn site-btn--primary"
                disabled={isMobileDevice}
              />
              <AndroidDownloadButton className="site-btn site-btn--primary" />
              <Link to="/access" className="site-btn site-btn--ghost">
                Request access
              </Link>
            </div>
          </Reveal>
        </div>
      </section>
    </>
  );
}
