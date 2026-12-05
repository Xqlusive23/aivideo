import React from "react";
import { Link } from "react-router-dom";
import {
  ACCESS_SALE_PLANS,
  DISPLAY_CREDITS_PER_SECOND,
  TOP_UP_OPTIONS,
  formatCredits,
  formatLiveTimeFromCredits,
  formatNaira,
  formatUsdFromNaira,
  getPricingTierFeatures,
} from "../pricing.js";
import { Reveal } from "./ui.jsx";

const FAQ = [
  {
    q: "How does live time map to credits?",
    a: `Live transforming uses about ${DISPLAY_CREDITS_PER_SECOND} credits per second. Each pack shows an approximate live time so you can budget a session before you start.`,
  },
  {
    q: "Are access packages the same as credit packs?",
    a: "No. Access packages are invite-only and requested on WhatsApp — they cover your token and any included credits. The packs on this page are bought inside the studio after your account is unlocked.",
  },
  {
    q: "When do I get charged?",
    a: "The meter only starts once your transformed output is actually live on screen, so renderer warm-up and the RTC handshake are not billed.",
  },
  {
    q: "What unlocks with bigger packs?",
    a: "The AI voice changer unlocks from the 1,000-credit pack. The scene library and reference backgrounds unlock from the 2,000-credit pack.",
  },
  {
    q: "How do I pay?",
    a: "Access requests are paid in USDT on TRC20. Studio credit packs are paid with Flutterwave inside the app after your account is unlocked.",
  },
];

export default function SitePricing() {
  return (
    <>
      <section className="site-hero">
        <div className="site-container">
          <Reveal className="site-section-head site-section-head--center">
            <p className="site-kicker">Pricing</p>
            <h1 className="site-h1">
              Simple credits. <span className="site-accent-text">Pay for the time you use.</span>
            </h1>
            <p className="site-lead" style={{ marginLeft: "auto", marginRight: "auto" }}>
              Live transforming uses about {DISPLAY_CREDITS_PER_SECOND} credits/sec. Buy packs in the
              studio once your account is unlocked — no subscription required.
            </p>
          </Reveal>
        </div>
      </section>

      <section className="site-section site-section--tight" style={{ paddingTop: 0 }}>
        <div className="site-container">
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
                <p className="site-price-time">{formatLiveTimeFromCredits(opt.credits)} live (approx.)</p>
                <ul className="site-price-list">
                  {getPricingTierFeatures(opt.credits).map((item) => (
                    <li key={item}>{item}</li>
                  ))}
                </ul>
                <Link
                  to="/access"
                  className={`site-btn ${opt.popular ? "site-btn--primary" : "site-btn--ghost"}`}
                  style={{ marginTop: "auto" }}
                >
                  Get access
                </Link>
              </Reveal>
            ))}
          </div>
          <p className="site-download-meta" style={{ marginTop: 22 }}>
            Packs unlock after admin confirms your access purchase · live minutes are approximate
          </p>
        </div>
      </section>

      <section className="site-section site-section--tight">
        <div className="site-container site-container--narrow">
          <Reveal className="site-section-head">
            <p className="site-kicker">Invite packages</p>
            <h2 className="site-h2">New here? Start with an access code.</h2>
            <p className="site-lead">
              Access is invite-only and handled on WhatsApp. These packages cover your token (and
              sometimes credits) and are separate from the studio packs above.
            </p>
          </Reveal>

          <div className="site-grid site-grid--2">
            {ACCESS_SALE_PLANS.map((plan, i) => (
              <Reveal key={plan.id} className="site-card" delay={(i % 2) + 1}>
                <strong style={{ display: "block", marginBottom: 6 }}>
                  {plan.includesAccessToken
                    ? `Access token + ${formatCredits(plan.credits)} credits`
                    : `${formatCredits(plan.credits)} credits`}
                  {` — $${plan.usd}`}
                </strong>
                <span style={{ color: "var(--site-muted)", fontSize: "0.85rem" }}>{plan.blurb}</span>
              </Reveal>
            ))}
          </div>

          <div className="site-btn-row" style={{ marginTop: 28 }}>
            <Link to="/access" className="site-btn site-btn--primary">
              Request access
            </Link>
          </div>
        </div>
      </section>

      <section className="site-section site-section--tight">
        <div className="site-container site-container--narrow">
          <Reveal className="site-section-head">
            <p className="site-kicker">FAQ</p>
            <h2 className="site-h2">Questions before you start.</h2>
          </Reveal>
          <div className="site-faq">
            {FAQ.map((item, i) => (
              <Reveal key={item.q} delay={(i % 4) + 1}>
                <details className="site-faq-item">
                  <summary className="site-faq-q">{item.q}</summary>
                  <p className="site-faq-a">{item.a}</p>
                </details>
              </Reveal>
            ))}
          </div>
        </div>
      </section>

      <section className="site-section site-section--tight">
        <div className="site-container">
          <Reveal className="site-cta">
            <h2 className="site-h2" style={{ marginBottom: 12 }}>
              Still deciding?
            </h2>
            <p className="site-lead" style={{ marginLeft: "auto", marginRight: "auto" }}>
              Ask for a short free trial on WhatsApp and try the engine on your own camera first.
            </p>
            <div className="site-btn-row">
              <Link to="/access" className="site-btn site-btn--primary">
                Request access
              </Link>
              <Link to="/features" className="site-btn site-btn--ghost">
                Explore features
              </Link>
            </div>
          </Reveal>
        </div>
      </section>
    </>
  );
}
