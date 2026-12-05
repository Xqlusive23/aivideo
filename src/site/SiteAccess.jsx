import React, { useState } from "react";
import { useNavigate } from "react-router-dom";
import AccessGate from "../AccessGate.jsx";
import { checkAccessToken } from "../ledgerClient.js";
import { ACCESS_SALE_PLANS, formatCredits } from "../pricing.js";
import { WHATSAPP_ACCESS_REQUEST_MESSAGE } from "../siteConfig";
import ContactSupport from "../ContactSupport.jsx";
import { Reveal } from "./ui.jsx";

export default function SiteAccess() {
  const navigate = useNavigate();
  const [gateLoading, setGateLoading] = useState(false);
  const [gateError, setGateError] = useState("");

  const handleAuthenticated = async (token) => {
    setGateLoading(true);
    setGateError("");
    try {
      const validation = await checkAccessToken(token);
      if (!validation.ok) {
        setGateError(validation.error);
        return;
      }
      try {
        window.localStorage.setItem("inspiretech_access_token", validation.token);
      } catch {
        // ignore
      }
      navigate("/app");
    } finally {
      setGateLoading(false);
    }
  };

  return (
    <>
      <section className="site-hero">
        <div className="site-container">
          <div className="site-split">
            <Reveal>
              <p className="site-kicker">Get access</p>
              <h1 className="site-h1">
                Invite-only. <span className="site-accent-text">Unlock in minutes.</span>
              </h1>
              <p className="site-lead">
                Request an access code on WhatsApp — you can also ask for a short free trial. Already have
                a token? Enter it on the right and open the studio.
              </p>

              <div className="site-card" style={{ marginTop: 32 }}>
                <h3 className="site-card-title">Access-code packages (WhatsApp)</h3>
                <p className="site-card-body">
                  These are for requesting your token — separate from the subscription credit packs.
                  Messaging us includes this price list plus our USDT pay address.
                </p>
                <ul className="site-download-list">
                  {ACCESS_SALE_PLANS.map((plan) => (
                    <li key={plan.id}>
                      <span>
                        <strong style={{ color: "var(--site-text)" }}>
                          {plan.includesAccessToken
                            ? `Access token + ${formatCredits(plan.credits)} credits`
                            : `${formatCredits(plan.credits)} credits`}
                        </strong>
                        {` — $${plan.usd} · `}
                        <span style={{ color: "var(--site-dim)" }}>{plan.blurb}</span>
                      </span>
                    </li>
                  ))}
                </ul>
              </div>

              <div style={{ marginTop: 26 }}>
                <ContactSupport
                  whatsappMessage={WHATSAPP_ACCESS_REQUEST_MESSAGE}
                  chatMessage={WHATSAPP_ACCESS_REQUEST_MESSAGE}
                  chatLabel="Request access — live chat"
                  whatsappLabel="Request access on WhatsApp"
                  layout="landing"
                />
              </div>
            </Reveal>

            <Reveal delay={1}>
              <AccessGate
                embedded
                onAuthenticated={handleAuthenticated}
                tokenError={gateError}
                loading={gateLoading}
              />
              <p className="site-download-meta" style={{ marginTop: 18 }}>
                Tokens are issued manually · keep yours private
              </p>
            </Reveal>
          </div>
        </div>
      </section>
    </>
  );
}
