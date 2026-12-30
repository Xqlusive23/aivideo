// Minimal, safe PWA service worker for iOS Home Screen installability & offline shell.
// Rules:
//   - NEVER touch /api/, WebSockets, .apk downloads, or cross-origin requests.
//   - Navigations are NETWORK-FIRST (always get latest deployed build when online;
//     cached shell is only a fallback when offline — no stale-index deploy bugs).

const CACHE_NAME = "inspiretech-shell-v1";
const SHELL_ASSETS = [
  "/manifest.webmanifest",
  "/apple-touch-icon.png",
  "/icons/icon-192.png",
  "/icons/icon-512.png",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(SHELL_ASSETS)).catch(() => {})
  );
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;

  let url;
  try { url = new URL(req.url); } catch { return; }
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith("/api/") || url.pathname.endsWith(".apk") || url.pathname === "/sw.js") return;

  // Skip hot-update / dev modules explicitly (SW only registered in production anyway).
  if (url.pathname.startsWith("/@vite") || url.pathname.startsWith("/@react-refresh")) return;

  if (req.mode === "navigate") {
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res && res.ok) {
            const copy = res.clone();
            caches.open(CACHE_NAME).then((c) => c.put("/", copy)).catch(() => {});
          }
          return res;
        })
        .catch(() => caches.match(req).then((r) => r || caches.match("/")))
    );
    return;
  }

  if (["script", "style", "image", "font"].includes(req.destination)) {
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res && res.ok && url.pathname.startsWith("/assets/")) {
            const copy = res.clone();
            caches.open(CACHE_NAME).then((c) => c.put(req, copy)).catch(() => {});
          }
          return res;
        })
        .catch(() => caches.match(req))
    );
  }
});
