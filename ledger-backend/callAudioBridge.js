// callAudioBridge.js — WebSocket bridge for live two-way call audio.
//
// Browser (inspired by ViduControlProxy pattern) connects to:
//   wss://<backend>/api/call-audio?app=whatsapp|telegram|messenger&token=...&platform=mobile
// We authenticate the InspireTech access token, ensure the matching sidecar is
// running, open an authenticated loopback WebSocket to that sidecar, and proxy
// binary PCM + JSON control frames bidirectionally with zero decoding overhead.

import { WebSocket, WebSocketServer } from "ws";
import { getWhatsAppSidecarWsTarget } from "./whatsappBridge.js";
import { getTelegramSidecarWsTarget } from "./telegramBridge.js";
import { getMessengerSidecarWsTarget } from "./messengerBridge.js";

export function createCallAudioBridge({ getUser, normalizeAccessToken, isPlatformRevoked }) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 256 * 1024 });

  const targetFnFor = (app) => {
    if (app === "whatsapp") return getWhatsAppSidecarWsTarget;
    if (app === "telegram") return getTelegramSidecarWsTarget;
    if (app === "messenger") return getMessengerSidecarWsTarget;
    return null;
  };

  const attachProxy = async (client, { app, token, platform }) => {
    let upstream = null;
    let closed = false;
    const closeBoth = (code = 1000, reason = "closing") => {
      if (closed) return;
      closed = true;
      try { if (upstream && upstream.readyState === WebSocket.OPEN) upstream.close(code, reason); } catch { /* ignore */ }
      try { if (client.readyState === WebSocket.OPEN || client.readyState === WebSocket.CONNECTING) client.close(code, reason); } catch { /* ignore */ }
    };

    client.on("message", (data, isBinary) => {
      if (upstream && upstream.readyState === WebSocket.OPEN) {
        try { upstream.send(data, { binary: isBinary }); } catch { /* ignore */ }
      }
    });
    client.on("close", () => closeBoth());
    client.on("error", () => closeBoth());

    const keepAlive = setInterval(() => {
      try {
        if (client.readyState === WebSocket.OPEN) client.ping();
        if (upstream && upstream.readyState === WebSocket.OPEN) upstream.ping();
      } catch { /* ignore */ }
      if (closed) clearInterval(keepAlive);
    }, 20000);

    try {
      const targetFn = targetFnFor(app);
      if (!targetFn) throw new Error("Unsupported call app for audio.");
      const target = await targetFn();
      if (closed || client.readyState !== WebSocket.OPEN) return;

      upstream = new WebSocket(target.url, {
        headers: { ...target.headers, "X-User-Token": token },
        maxPayload: 256 * 1024,
        handshakeTimeout: 15000,
      });

      upstream.on("open", () => {
        if (closed || client.readyState !== WebSocket.OPEN) {
          try { upstream.close(); } catch { /* ignore */ }
          return;
        }
        try { client.send(JSON.stringify({ type: "audio_bridge", app, ready: true })); } catch { /* ignore */ }
      });
      upstream.on("message", (data, isBinary) => {
        if (client.readyState === WebSocket.OPEN) {
          try { client.send(data, { binary: isBinary }); } catch { /* ignore */ }
        }
      });
      upstream.on("close", () => closeBoth());
      upstream.on("error", () => closeBoth());
    } catch (e) {
      try {
        if (client.readyState === WebSocket.OPEN) {
          client.send(JSON.stringify({ type: "error", message: e?.message || "Audio service unavailable" }));
        }
      } catch { /* ignore */ }
      setTimeout(() => closeBoth(1011, "audio_unavailable"), 100);
    }
  };

  return {
    handleUpgrade(request, socket, head) {
      let url;
      try {
        url = new URL(request.url || "", "http://localhost");
      } catch {
        return false;
      }
      if (url.pathname !== "/api/call-audio") return false;

      const app = (url.searchParams.get("app") || "").trim().toLowerCase();
      const token = normalizeAccessToken(url.searchParams.get("token") || "");
      const platformParam = (url.searchParams.get("platform") || "mobile").trim().toLowerCase();
      const scope = platformParam === "desktop" || platformParam === "desktop-web" ? "desktop" : "mobile";
      const user = token ? getUser(token) : null;
      const rejected = !targetFnFor(app) || !user || Number(user.revoked) === 1 || Boolean(isPlatformRevoked?.(user, scope));

      if (rejected) {
        socket.write("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
        socket.destroy();
        return true;
      }

      wss.handleUpgrade(request, socket, head, (client) => {
        void attachProxy(client, { app, token, platform: scope });
      });
      return true;
    },
  };
}
