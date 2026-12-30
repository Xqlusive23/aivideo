import React from "react";
import { Link } from "react-router-dom";
import { AndroidDownloadButton, Reveal, Showcase } from "./ui.jsx";

const DETAILS = [
  {
    icon: "🎭",
    title: "Live face transformation",
    body: "Drop in a reference photo and the Vidu S2 engine maps your expressions onto that character frame by frame — head turns, blinks and lip motion included.",
  },
  {
    icon: "⚡",
    title: "Low-latency realtime",
    body: "The pipeline is tuned for live conversation, not post-production. The meter only starts once your transformed output is actually rendering.",
  },
  {
    icon: "📹",
    title: "InspireTech Camera",
    body: "The desktop app creates a system virtual camera. Zoom, Discord, Telegram, Meet and more treat it like any webcam — no screen sharing required.",
  },
  {
    icon: "🎙️",
    title: "Virtual mic & voice",
    body: "Optional VB-CABLE routing lets you send a changed voice into calling apps as a microphone input, separately from your physical mic.",
  },
  {
    icon: "🌆",
    title: "Scenes & background swaps",
    body: "Blend a character into premium scenes or replace the background entirely while keeping the subject clean and well lit.",
  },
  {
    icon: "🎛️",
    title: "Unlocks as you scale",
    body: "Voice unlocks from the 1,000-credit pack. Scene library and reference backgrounds unlock from the 2,000-credit pack.",
  },
];

const WEB_ITEMS = [
  "Runs in any modern browser",
  "No install or driver setup",
  "Best for quick sessions and testing",
  "Output shown in the studio and theater view",
];

const DESKTOP_ITEMS = [
  "Bundled studio with virtual camera driver",
  "Virtual mic via VB-CABLE",
  "Feeds transformed video into any call app",
  "First launch installs the drivers (UAC once)",
];

const USE_CASES = [
  { icon: "🎬", title: "Creators & streamers", body: "Go live in character without OBS or a capture window." },
  { icon: "💼", title: "Sales & meetings", body: "Show up polished or anonymous with a consistent look." },
  { icon: "🎤", title: "Performers & hosts", body: "Swap personas between segments in real time." },
  { icon: "🕵️", title: "Privacy-first calls", body: "Take calls as a chosen avatar instead of yourself." },
];

export default function SiteFeatures() {
  return (
    <>
      <section className="site-hero">
        <div className="site-container">
          <Reveal className="site-section-head">
            <p className="site-kicker">Features</p>
            <h1 className="site-h1">
              Everything you need to <span className="site-accent-text">go live as anyone.</span>
            </h1>
            <p className="site-lead">
              InspireTech combines a realtime AI video engine with a virtual camera and microphone so your
              transformed feed works everywhere you already make calls.
            </p>
          </Reveal>

          <div className="site-split">
            <Reveal>
              <Showcase />
            </Reveal>
            <Reveal delay={1}>
              <h2 className="site-h2">One engine. Every app.</h2>
              <p className="site-lead">
                Capture, transform and route — without a second monitor full of windows. The engine does
                the heavy lifting while your call app just sees a normal camera.
              </p>
              <ul className="site-download-list">
                <li>Realtime face, scene and background editing</li>
                <li>Virtual camera that works in any calling app</li>
                <li>Optional virtual microphone via VB-CABLE</li>
                <li>Web studio or Windows desktop app</li>
              </ul>
              <div className="site-btn-row" style={{ marginTop: 28 }}>
                <Link to="/access" className="site-btn site-btn--primary">
                  Get access
                </Link>
                <Link to="/download" className="site-btn site-btn--ghost">
                  Download the app
                </Link>
              </div>
            </Reveal>
          </div>
        </div>
      </section>

      <section className="site-section site-section--tight">
        <div className="site-container">
          <Reveal className="site-section-head">
            <p className="site-kicker">The stack</p>
            <h2 className="site-h2">Built for live, not export.</h2>
          </Reveal>
          <div className="site-grid site-grid--3">
            {DETAILS.map((item, i) => (
              <Reveal key={item.title} className="site-card" delay={(i % 3) + 1}>
                <div className="site-card-icon">{item.icon}</div>
                <h3 className="site-card-title">{item.title}</h3>
                <p className="site-card-body">{item.body}</p>
              </Reveal>
            ))}
          </div>
        </div>
      </section>

      <section className="site-section site-section--tight">
        <div className="site-container">
          <Reveal className="site-section-head site-section-head--center">
            <p className="site-kicker">Two ways to run</p>
            <h2 className="site-h2">Pick the setup that fits you.</h2>
          </Reveal>
          <div className="site-grid site-grid--2">
            <Reveal className="site-card">
              <h3 className="site-card-title">Web studio</h3>
              <p className="site-card-body">Jump in from the browser with your access token.</p>
              <ul className="site-download-list">
                {WEB_ITEMS.map((item) => (
                  <li key={item}>{item}</li>
                ))}
              </ul>
            </Reveal>
            <Reveal className="site-card" delay={1}>
              <span className="site-card-tag" style={{ marginTop: 0, marginBottom: 14 }}>
                Recommended
              </span>
              <h3 className="site-card-title">Windows desktop app</h3>
              <p className="site-card-body">The full pipeline with system camera and mic.</p>
              <ul className="site-download-list">
                {DESKTOP_ITEMS.map((item) => (
                  <li key={item}>{item}</li>
                ))}
              </ul>
            </Reveal>
          </div>
        </div>
      </section>

      <section className="site-section site-section--tight">
        <div className="site-container">
          <Reveal className="site-section-head">
            <p className="site-kicker">Who it&apos;s for</p>
            <h2 className="site-h2">Made for people who show up on camera.</h2>
          </Reveal>
          <div className="site-grid site-grid--features">
            {USE_CASES.map((item, i) => (
              <Reveal key={item.title} className="site-card" delay={(i % 4) + 1}>
                <div className="site-card-icon">{item.icon}</div>
                <h3 className="site-card-title">{item.title}</h3>
                <p className="site-card-body">{item.body}</p>
              </Reveal>
            ))}
          </div>
        </div>
      </section>

      <section className="site-section site-section--tight">
        <div className="site-container">
          <Reveal className="site-cta">
            <h2 className="site-h2" style={{ marginBottom: 12 }}>
              See it on your own camera.
            </h2>
            <p className="site-lead" style={{ marginLeft: "auto", marginRight: "auto" }}>
              Request an access token and go live in minutes — or start with the Windows app for the full
              virtual camera experience.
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
