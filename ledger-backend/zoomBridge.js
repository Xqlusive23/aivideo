// zoomBridge.js — Zoom native integration backend bridge.
// - Server-side Meeting SDK & Video SDK JWT signatures (secrets never leave the server)
// - Zoom Server-to-Server OAuth meeting listing & creation (api.zoom.us) so native
//   Zoom meetings can be joined without pasting/sending links.

import crypto from "node:crypto";

function base64url(input) {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(String(input), "utf8");
  return buf.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function signHs256(payload, secret) {
  const header = base64url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const body = base64url(JSON.stringify(payload));
  const sig = crypto.createHmac("sha256", secret).update(`${header}.${body}`).digest("base64");
  const sigUrl = sig.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
  return `${header}.${body}.${sigUrl}`;
}

function meetingCreds() {
  const key = String(
    process.env.ZOOM_SDK_KEY || process.env.ZOOM_CLIENT_ID || ""
  ).trim();
  const secret = String(
    process.env.ZOOM_SDK_SECRET || process.env.ZOOM_CLIENT_SECRET || ""
  ).trim();
  return { key, secret };
}

function videoCreds() {
  const key = String(process.env.ZOOM_VIDEO_SDK_KEY || "").trim();
  const secret = String(process.env.ZOOM_VIDEO_SDK_SECRET || "").trim();
  return { key, secret };
}

function s2sCreds() {
  const accountId = String(process.env.ZOOM_ACCOUNT_ID || "").trim();
  const clientId = String(
    process.env.ZOOM_S2S_CLIENT_ID || process.env.ZOOM_CLIENT_ID || ""
  ).trim();
  const clientSecret = String(
    process.env.ZOOM_S2S_CLIENT_SECRET || process.env.ZOOM_CLIENT_SECRET || ""
  ).trim();
  return { accountId, clientId, clientSecret };
}

let cachedToken = { token: "", expiresAt: 0 };

async function getS2sAccessToken() {
  const { accountId, clientId, clientSecret } = s2sCreds();
  if (!accountId || !clientId || !clientSecret) {
    const err = new Error("Zoom Server-to-Server OAuth credentials not configured (ZOOM_ACCOUNT_ID, ZOOM_S2S_CLIENT_ID, ZOOM_S2S_CLIENT_SECRET).");
    err.statusCode = 503;
    throw err;
  }
  if (cachedToken.token && Date.now() < cachedToken.expiresAt) return cachedToken.token;
  const basic = Buffer.from(`${clientId}:${clientSecret}`).toString("base64");
  const r = await fetch(
    `https://zoom.us/oauth/token?grant_type=account_credentials&account_id=${encodeURIComponent(accountId)}`,
    {
      method: "POST",
      headers: { Authorization: `Basic ${basic}` },
      signal: AbortSignal.timeout(15000),
    }
  );
  const data = await r.json().catch(() => ({}));
  if (!r.ok || !data.access_token) {
    const err = new Error(data.reason || data.error_description || `Zoom OAuth failed (HTTP ${r.status}).`);
    err.statusCode = 502;
    throw err;
  }
  const ttl = Number(data.expires_in || 3600);
  cachedToken = {
    token: data.access_token,
    expiresAt: Date.now() + Math.max(60, ttl - 120) * 1000,
  };
  return cachedToken.token;
}

function mapZoomMeeting(m) {
  return {
    id: String(m.id || ""),
    meetingNumber: String(m.id || "").replace(/\D/g, ""),
    topic: m.topic || "Zoom Meeting",
    startTime: m.start_time || "",
    duration: Number(m.duration || 60),
    password: m.password || "",
    status: m.status || "waiting",
    timezone: m.timezone || "",
  };
}

export function registerZoomRoutes(app, { requireToken }) {
  app.get("/api/zoom/config", requireToken, (_req, res) => {
    const m = meetingCreds();
    const v = videoCreds();
    const s = s2sCreds();
    res.json({
      meetingConfigured: Boolean(m.key && m.secret),
      videoSdkConfigured: Boolean(v.key && v.secret),
      accountApiConfigured: Boolean(s.accountId && s.clientId && s.clientSecret),
      sdkKey: m.key || null,
    });
  });

  app.post("/api/zoom/meeting-signature", requireToken, (req, res) => {
    const { key, secret } = meetingCreds();
    if (!key || !secret) {
      return res.status(503).json({
        error: "Zoom Meeting SDK credentials not configured on the server. Set ZOOM_SDK_KEY and ZOOM_SDK_SECRET (Meeting SDK Client ID & Client Secret) in backend environment variables.",
      });
    }
    const meetingNumber = String(req.body?.meetingNumber || "").replace(/\s+/g, "");
    if (!/^\d{5,15}$/.test(meetingNumber)) {
      return res.status(400).json({ error: "Enter a valid Zoom meeting number (digits only)." });
    }
    const rawRole = Number(req.body?.role);
    const role = rawRole === 1 ? 1 : 0;
    const now = Math.floor(Date.now() / 1000) - 30;
    const exp = now + 3600;
    const payload = {
      appKey: key,
      sdkKey: key,
      mn: meetingNumber,
      role,
      iat: now,
      exp,
      tokenExp: exp,
      video_webrtc_mode: 1,
    };
    return res.json({
      signature: signHs256(payload, secret),
      meetingNumber,
    });
  });

  app.post("/api/zoom/video-signature", requireToken, (req, res) => {
    const { key, secret } = videoCreds();
    if (!key || !secret) {
      return res.status(503).json({
        error: "Zoom Video SDK credentials not configured. Set ZOOM_VIDEO_SDK_KEY and ZOOM_VIDEO_SDK_SECRET (Video SDK app credentials) in backend environment variables.",
      });
    }
    const topic = String(req.body?.topic || "").trim().slice(0, 200);
    if (!topic) return res.status(400).json({ error: "Session name (topic) is required." });
    const roleType = Number(req.body?.roleType) === 0 ? 0 : 1;
    const userKey = String(req.body?.userKey || crypto.randomUUID()).replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 36) || "user1";
    const iat = Math.floor(Date.now() / 1000) - 30;
    const exp = iat + 3600;
    const payload = {
      app_key: key,
      role_type: roleType,
      tpc: topic,
      version: 1,
      iat,
      exp,
      user_key: userKey,
    };
    return res.json({
      signature: signHs256(payload, secret),
      topic,
      userKey,
    });
  });

  app.get("/api/zoom/meetings", requireToken, async (_req, res) => {
    try {
      const token = await getS2sAccessToken();
      const r = await fetch(
        "https://api.zoom.us/v2/users/me/meetings?type=scheduled&page_size=30",
        { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(15000) }
      );
      const data = await r.json().catch(() => ({}));
      if (!r.ok) {
        return res.status(r.status).json({ error: data.message || `Zoom meetings fetch failed (HTTP ${r.status}).` });
      }
      return res.json({ meetings: (data.meetings || []).map(mapZoomMeeting) });
    } catch (e) {
      return res.status(e.statusCode || 502).json({ error: e.message || "Could not load Zoom meetings." });
    }
  });

  app.post("/api/zoom/meetings", requireToken, async (req, res) => {
    try {
      const token = await getS2sAccessToken();
      const topic = String(req.body?.topic || "InspireTech Live").trim().slice(0, 100) || "InspireTech Live";
      const r = await fetch("https://api.zoom.us/v2/users/me/meetings", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          topic,
          type: 1,
          duration: 60,
          settings: {
            join_before_host: true,
            waiting_room: false,
          },
        }),
        signal: AbortSignal.timeout(15000),
      });
      const data = await r.json().catch(() => ({}));
      if (!r.ok) {
        return res.status(r.status).json({ error: data.message || `Zoom create meeting failed (HTTP ${r.status}).` });
      }
      return res.json({ meeting: mapZoomMeeting(data) });
    } catch (e) {
      return res.status(e.statusCode || 502).json({ error: e.message || "Could not create Zoom meeting." });
    }
  });
}
