import React, { useEffect } from "react";
import { Link, useNavigate } from "react-router-dom";
import {
  DISPLAY_CREDITS_PER_SECOND,
  TOP_UP_OPTIONS,
  formatCredits,
  formatLiveTimeFromCredits,
  formatNaira,
  formatUsdFromNaira,
  getPricingTierFeatures,
} from "./pricing.js";
import { SITE_TAGLINE } from "./siteConfig";
import {
  AndroidDownloadButton,
  Reveal,
  Showcase,
  WindowsDownloadButton,
  useIsMobileDevice,
} from "./site/ui.jsx";

const FEATURES = [
  {
    icon: "🎭",
    title: "Live face transformation",
    body: "Upload a reference photo and become that character in real time with the Vidu S2 live editing engine.",
    tag: "Realtime",
  },
  {
    icon: "📹",
    title: "Virtual camera",
    body: "The Windows app feeds your transformed feed into InspireTech Camera, so Zoom, Discord, Telegram and more pick it up directly.",
    tag: "No OBS",
  },
  {
    icon: "🎙️",
    title: "Virtual mic & voice",
    body: "Optionally route an AI voice changer into VB-CABLE Output and use it as your microphone in any calling app.",
    tag: "Voice",
  },
  {
    icon: "🌆",
    title: "Scenes & backgrounds",
    body: "Swap backgrounds, layer characters into new scenes, and keep the look consistent across the whole call.",
    tag: "Scene library",
  },
];

const STEPS = [
  {
    title: "Request access",
    body: "Message us on WhatsApp to get an access token. Invite packages are separate from in-studio credit packs.",
  },
  {
    title: "Unlock the studio",
    body: "Paste your token in the web studio or the Windows app. The desktop app installs the camera driver on first launch.",
  },
  {
    title: "Pick your look",
    body: "Upload a reference photo, choose a scene, then go live. The engine transforms your feed in real time.",
  },
  {
    title: "Go live anywhere",
    body: "Select InspireTech Camera and VB-CABLE Output in Zoom, Discord, Telegram, Meet or any other app.",
  },
];

const MARQUEE = [
  "Zoom",
  "Discord",
  "Telegram",
  "Google Meet",
  "Microsoft Teams",
  "Twitch",
  "Virtual camera",
  "AI characters",
  "Scene swaps",
  "No OBS",
];

export default function LandingPage() {
  const navigate = useNavigate();
  const isMobileDevice = useIsMobileDevice();

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const txRef = params.get("tx_ref") || params.get("reference");
    const paymentStatus = params.get("status");
    if (txRef || paymentStatus || params.get("checkout") === "success") {
      navigate(`/app?${params.toString()}`, { replace: true });
    }
  }, [navigate]);

  return (
    <>
      <section className="site-hero">
        <div className="site-container">
          <div className="site-hero-grid">
            <div>
              <p className="site-eyebrow">
                <span className="site-eyebrow-dot" />
                Real-time AI video
                <span className="site-eyebrow-muted">· no OBS, no window capture</span>
              </p>
              <h1 className="site-h1">
                Transform on camera.
                <br />
                <span className="site-accent-text">Call like it&apos;s really you.</span>
              </h1>
              <p className="site-lead">
                InspireTech turns your webcam into a live AI character and pipes it straight into Zoom,
                Discord, Telegram and more — from your browser or the Windows app.
              </p>
              <div className="site-hero-actions">
                <Link to="/access" className="site-btn site-btn--primary">
                  Get access
                </Link>
                <WindowsDownloadButton
                  className="site-btn site-btn--ghost"
                  disabled={isMobileDevice}
                />
                <AndroidDownloadButton className="site-btn site-btn--ghost" />
                <Link to="/features" className="site-btn site-btn--ghost">
                  See how it works
                </Link>
              </div>
              <div className="site-trust">
                <div className="site-trust-item">
                  <span className="site-trust-value">Realtime</span>
                  <span className="site-trust-label">Vidu S2 engine</span>
                </div>
                <div className="site-trust-item">
                  <span className="site-trust-value">1080p</span>
                  <span className="site-trust-label">virtual camera output</span>
                </div>
                <div className="site-trust-item">
                  <span className="site-trust-value">Zero OBS</span>
                  <span className="site-trust-label">call apps pick it up</span>
                </div>
                <div className="site-trust-item">
                  <span className="site-trust-value">PC + Web</span>
                  <span className="site-trust-label">two ways to run</span>
                </div>
              </div>
            </div>

            <Reveal delay={1}>
              <Showcase />
            </Reveal>
          </div>
        </div>
      </section>

      <div className="site-marquee" aria-hidden="true">
        <div className="site-marquee-track">
          {[...MARQUEE, ...MARQUEE].map((item, i) => (
            <span className="site-marquee-item" key={`${item}-${i}`}>
              {item}
            </span>
          ))}
        </div>
      </div>

      <section className="site-section" id="features">
        <div className="site-container">
          <Reveal className="site-section-head">
            <p className="site-kicker">What it does</p>
            <h2 className="site-h2">A full pipeline from your webcam to any call.</h2>
            <p className="site-lead">
              {SITE_TAGLINE}. Capture in the browser, transform in real time, and route the result into
              the apps you already use.
            </p>
          </Reveal>

          <div className="site-grid site-grid--features">
            {FEATURES.map((feature, i) => (
              <Reveal key={feature.title} delay={((i % 4) + 1)} className="site-card">
                <div className="site-card-icon">{feature.icon}</div>
                <h3 className="site-card-title">{feature.title}</h3>
                <p className="site-card-body">{feature.body}</p>
                <span className="site-card-tag">{feature.tag}</span>
              </Reveal>
            ))}
          </div>

          <div className="site-btn-row" style={{ marginTop: 32 }}>
            <Link to="/features" className="site-btn site-btn--ghost">
              Explore all features
            </Link>
          </div>
        </div>
      </section>

      <section className="site-section site-section--tight">
        <div className="site-container">
          <Reveal className="site-section-head site-section-head--center">
            <p className="site-kicker">How it works</p>
            <h2 className="site-h2">Live in four steps.</h2>
          </Reveal>
          <ol className="site-steps">
            {STEPS.map((step, index) => (
              <Reveal as="li" key={step.title} className="site-step" delay={(index % 4) + 1}>
                <span className="site-step-num">{String(index + 1).padStart(2, "0")}</span>
                <h3 className="site-step-title">{step.title}</h3>
                <p className="site-step-body">{step.body}</p>
              </Reveal>
            ))}
          </ol>
          <div className="site-btn-row" style={{ marginTop: 36 }}>
            <Link to="/access" className="site-btn site-btn--primary">
              Request access
            </Link>
            <Link to="/download" className="site-btn site-btn--ghost">
              Get the Windows app
            </Link>
          </div>
        </div>
      </section>

      <section className="site-section" id="pricing">
        <div className="site-container">
          <Reveal className="site-section-head">
            <p className="site-kicker">Pricing</p>
            <h2 className="site-h2">Credit packs that fit your session.</h2>
            <p className="site-lead">
              Live transforming uses about {DISPLAY_CREDITS_PER_SECOND} credits/sec. Packs unlock in the
              studio after your account is confirmed.
            </p>
          </Reveal>

          <div className="site-pricing-grid">
            {TOP_UP_OPTIONS.map((opt, i) => (
              <Reveal
                key={opt.credits}
                className={`site-price${opt.popular ? " site-price--popular" : ""}`}
                delay={(i % 3) + 1}
              >
                {opt.popular ? <span className="site-price-badge">Popular</span> : null}
                <p className="site-price-credits">{formatCredits(opt.credits)} credits</p>
                <p className="site-price-amount">
                  {formatNaira(opt.naira)}
                  <span className="site-price-period"> · ≈ {formatUsdFromNaira(opt.naira)}</span>
                </p>
                <p className="site-price-time">
                  {formatLiveTimeFromCredits(opt.credits)} live (approx.)
                </p>
                <ul className="site-price-list">
                  {getPricingTierFeatures(opt.credits).map((item) => (
                    <li key={item}>{item}</li>
                  ))}
                </ul>
              </Reveal>
            ))}
          </div>

          <div className="site-btn-row" style={{ marginTop: 32 }}>
            <Link to="/pricing" className="site-btn site-btn--ghost">
              See full pricing
            </Link>
          </div>
        </div>
      </section>

      <section className="site-section site-section--tight">
        <div className="site-container">
          <Reveal className="site-cta">
            <p className="site-kicker" style={{ justifyContent: "center" }}>
              Invite only
            </p>
            <h2 className="site-h2" style={{ marginBottom: 12 }}>
              Ready to go live as someone else?
            </h2>
            <p className="site-lead" style={{ marginLeft: "auto", marginRight: "auto" }}>
              Request an access token on WhatsApp — you can also ask for a short free trial before you
              commit.
            </p>
            <div className="site-btn-row">
              <Link to="/access" className="site-btn site-btn--primary">
                Get access
              </Link>
              <Link to="/download" className="site-btn site-btn--ghost">
                Download for Windows
              </Link>
              <AndroidDownloadButton className="site-btn site-btn--ghost" />
            </div>
          </Reveal>
        </div>
      </section>
    </>
  );
}
