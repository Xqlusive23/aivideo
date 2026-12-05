import React, { useEffect, useState } from "react";
import { Link, NavLink, Outlet, useLocation } from "react-router-dom";
import { LogoLockup } from "../Logo.jsx";
import { SITE_NAME, SITE_TAGLINE, WHATSAPP_ACCESS_REQUEST_MESSAGE } from "../siteConfig";
import WhatsAppLink from "../WhatsAppLink.jsx";
import { isLiveChatEnabled, openLiveChat } from "../liveChat.js";
import "./site.css";

const NAV_ITEMS = [
  { to: "/features", label: "Features" },
  { to: "/pricing", label: "Pricing" },
  { to: "/access", label: "Get access" },
  { to: "/download", label: "Download" },
];

const PAGE_TITLES = {
  "/": "InspireTech — Real-time AI video for live calls",
  "/features": "Features — InspireTech",
  "/pricing": "Pricing — InspireTech",
  "/access": "Get access — InspireTech",
  "/download": "Download — InspireTech",
};

function navClass({ isActive }) {
  return `site-nav-link${isActive ? " is-active" : ""}`;
}

export default function SiteLayout() {
  const location = useLocation();
  const [menuOpen, setMenuOpen] = useState(false);

  useEffect(() => {
    setMenuOpen(false);
  }, [location.pathname]);

  useEffect(() => {
    if (typeof document === "undefined") return undefined;
    const { body, documentElement } = document;
    const prevBody = body.style.background;
    const prevHtml = documentElement.style.backgroundColor;
    body.style.background = "#07080b";
    documentElement.style.backgroundColor = "#07080b";
    return () => {
      body.style.background = prevBody;
      documentElement.style.backgroundColor = prevHtml;
    };
  }, []);

  useEffect(() => {
    if (typeof window === "undefined") return;
    window.scrollTo({ top: 0, behavior: "auto" });
    document.title = PAGE_TITLES[location.pathname] || "InspireTech";
  }, [location.pathname]);

  return (
    <div className="site">
      <div className="site-shell">
        <header className="site-header">
          <div className="site-nav">
            <Link to="/" className="site-brand" aria-label={`${SITE_NAME} home`}>
              <LogoLockup size="sm" />
              <span className="site-brand-tag">AI Live</span>
            </Link>

            <button
              type="button"
              className="site-menu-toggle"
              aria-expanded={menuOpen}
              aria-label={menuOpen ? "Close menu" : "Open menu"}
              onClick={() => setMenuOpen((open) => !open)}
            >
              {menuOpen ? "✕" : "☰"}
            </button>

            <nav className={`site-nav-links${menuOpen ? " is-open" : ""}`}>
              {NAV_ITEMS.map((item) => (
                <NavLink
                  key={item.to}
                  to={item.to}
                  className={navClass}
                  onClick={() => setMenuOpen(false)}
                >
                  {item.label}
                </NavLink>
              ))}
              <Link to="/app" className="site-nav-cta" onClick={() => setMenuOpen(false)}>
                Open studio
              </Link>
            </nav>
          </div>
        </header>

        <main className="site-main">
          <div className="site-page" key={location.pathname}>
            <Outlet />
          </div>
        </main>

        <footer className="site-footer">
          <div className="site-footer-grid">
            <div className="site-footer-brand">
              <LogoLockup size="sm" />
              <p className="site-footer-blurb">{SITE_TAGLINE}. Turn your webcam into a live AI character and route it into any calling app.</p>
            </div>

            <div className="site-footer-col">
              <p className="site-footer-title">Product</p>
              <Link to="/features" className="site-footer-link">Features</Link>
              <Link to="/pricing" className="site-footer-link">Pricing</Link>
              <Link to="/download" className="site-footer-link">Windows app</Link>
              <Link to="/app" className="site-footer-link">Open studio</Link>
            </div>

            <div className="site-footer-col">
              <p className="site-footer-title">Get started</p>
              <Link to="/access" className="site-footer-link">Request access</Link>
              <WhatsAppLink
                message={WHATSAPP_ACCESS_REQUEST_MESSAGE}
                className="site-footer-link"
                showFallback={false}
              >
                Message on WhatsApp
              </WhatsAppLink>
              {isLiveChatEnabled() ? (
                <button
                  type="button"
                  className="site-footer-link"
                  onClick={() => openLiveChat(WHATSAPP_ACCESS_REQUEST_MESSAGE)}
                >
                  Live chat
                </button>
              ) : null}
            </div>

            <div className="site-footer-col">
              <p className="site-footer-title">Company</p>
              <Link to="/terms" className="site-footer-link">Terms</Link>
              <Link to="/privacy" className="site-footer-link">Privacy</Link>
              <Link to="/refund" className="site-footer-link">Refunds</Link>
              <Link to="/contact" className="site-footer-link">Contact</Link>
            </div>
          </div>

          <div className="site-footer-bottom">
            <span>© {new Date().getFullYear()} {SITE_NAME}. All rights reserved.</span>
            <span className="site-footer-badge">
              <span className="dot" />
              Systems operational · realtime engine online
            </span>
          </div>
        </footer>
      </div>
    </div>
  );
}
