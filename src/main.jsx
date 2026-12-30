import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { HashRouter, Navigate, Route, Routes } from "react-router-dom";
import "./index.css";
import "./inspiretech.css";
import LandingPage from "./LandingPage.jsx";
import App from "./App.jsx";
import CallRoomPage from "./CallRoomPage.jsx";
import CheckoutPage from "./CheckoutPage.jsx";
import LegalPage from "./LegalPage.jsx";
import LiveChatInit from "./LiveChatInit.jsx";
import SiteLayout from "./site/SiteLayout.jsx";
import SiteFeatures from "./site/SiteFeatures.jsx";
import SitePricing from "./site/SitePricing.jsx";
import SiteAccess from "./site/SiteAccess.jsx";
import SiteDownload from "./site/SiteDownload.jsx";

if (typeof window !== "undefined" && window.inspiretechCompanion?.isDesktop) {
  document.documentElement.classList.add("itc-desktop-app");
}

// PWA service worker (production web only — enables iOS Home Screen web app install
// and fast offline shell without ever caching API calls or stale index.html online).
if (typeof window !== "undefined" && import.meta.env.PROD && "serviceWorker" in navigator && !isNativeApp()) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/sw.js").catch(() => {});
  });
}

function isCompanionApp() {
  return typeof window !== "undefined" && Boolean(window.inspiretechCompanion?.isDesktop);
}

// Native mobile app (Capacitor APK): landing page and marketing pages are excluded.
function isNativeApp() {
  if (typeof window === "undefined") return false;
  if (window.Capacitor?.isNativePlatform?.()) return true;
  return Boolean(window.androidBridge);
}

function isEmbeddedApp() {
  return isCompanionApp() || isNativeApp();
}

function SiteGuard() {
  if (isEmbeddedApp()) {
    return <Navigate to="/app" replace />;
  }
  return <SiteLayout />;
}

function DefaultRedirect() {
  return <Navigate to={isEmbeddedApp() ? "/app" : "/"} replace />;
}

createRoot(document.getElementById("root")).render(
  <StrictMode>
    <HashRouter>
      <LiveChatInit />
      <Routes>
        <Route element={<SiteGuard />}>
          <Route path="/" element={<LandingPage />} />
          <Route path="/features" element={<SiteFeatures />} />
          <Route path="/pricing" element={<SitePricing />} />
          <Route path="/access" element={<SiteAccess />} />
          <Route path="/download" element={<SiteDownload />} />
        </Route>
        <Route path="/app" element={<App />} />
        <Route path="/call/:roomId" element={<CallRoomPage />} />
        <Route path="/pay" element={<CheckoutPage />} />
        <Route path="/checkout" element={<CheckoutPage />} />
        <Route path="/terms" element={<LegalPage docId="terms" />} />
        <Route path="/privacy" element={<LegalPage docId="privacy" />} />
        <Route path="/refund" element={<LegalPage docId="refund" />} />
        <Route path="/refunds" element={<LegalPage docId="refund" />} />
        <Route path="/contact" element={<LegalPage docId="contact" />} />
        <Route path="*" element={<DefaultRedirect />} />
      </Routes>
    </HashRouter>
  </StrictMode>
);
