import crypto from "crypto";
import { WebSocketServer } from "ws";

const ALLOWED_SIGNALS = new Set([
  "offer",
  "answer",
  "ice",
  "hangup",
  "transform-state",
  "media-state",
  "ping",
]);

function buildIceServers() {
  const servers = [
    { urls: ["stun:stun.l.google.com:19302", "stun:stun1.l.google.com:19302"] },
  ];
  const turnUrls = String(process.env.CALL_TURN_URL || "")
    .split(/[,;\s]+/)
    .map((u) => u.trim())
    .filter(Boolean);
  if (turnUrls.length) {
    servers.push({
      urls: turnUrls,
      username: process.env.CALL_TURN_USERNAME || "",
      credential: process.env.CALL_TURN_CREDENTIAL || "",
    });
  }
  return servers;
}

export function createCallRoomManager({
  db,
  requireToken,
  callLinkBaseUrl = "https://www.inspirestream.xyz",
  roomTtlMs = 60 * 60 * 1000,
}) {
  const baseUrl = String(callLinkBaseUrl || "").replace(/\/+$/, "");
  const iceServers = buildIceServers();
  const wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });
  const liveConnections = new Map();
  const roomIdPattern = /^[A-Za-z0-9_-]{8,32}$/;

  db.exec(`
    CREATE TABLE IF NOT EXISTS call_rooms (
      id TEXT PRIMARY KEY,
      host_token TEXT NOT NULL,
      host_secret TEXT NOT NULL,
      guest_secret TEXT NOT NULL,
      label TEXT,
      transform_active INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'waiting',
      created_at TEXT NOT NULL,
      expires_at INTEGER NOT NULL
    );
  `);
  db.prepare("DELETE FROM call_rooms WHERE expires_at < ?").run(Date.now());

  function getRoom(roomId) {
    if (!roomIdPattern.test(String(roomId || ""))) return null;
    const room = db.prepare("SELECT * FROM call_rooms WHERE id = ?").get(roomId);
    if (!room) return null;
    if (room.expires_at < Date.now() || room.status === "ended") {
      db.prepare("DELETE FROM call_rooms WHERE id = ?").run(roomId);
      closeRoomSockets(roomId, "room-expired");
      return null;
    }
    return room;
  }

  function connectionsFor(roomId) {
    if (!liveConnections.has(roomId)) {
      liveConnections.set(roomId, { host: null, guest: null });
    }
    return liveConnections.get(roomId);
  }

  function send(ws, payload) {
    if (!ws || ws.readyState !== 1) return;
    try {
      ws.send(JSON.stringify(payload));
    } catch {
      /* ignore closed socket */
    }
  }

  function closeRoomSockets(roomId, reason = "room-ended") {
    const conns = liveConnections.get(roomId);
    if (!conns) return;
    for (const role of ["host", "guest"]) {
      const ws = conns[role];
      if (ws && ws.readyState <= 1) {
        send(ws, { type: reason });
        try {
          ws.close(1000, reason);
        } catch {
          /* ignore */
        }
      }
    }
    liveConnections.delete(roomId);
  }

  function broadcastState(room) {
    const conns = connectionsFor(room.id);
    const state = {
      type: "room-state",
      status: room.status,
      transformActive: Boolean(room.transform_active),
      label: room.label || "",
      hostConnected: Boolean(conns.host),
      guestConnected: Boolean(conns.guest),
    };
    send(conns.host, state);
    send(conns.guest, state);
  }

  function registerRoutes(app) {
    app.get("/api/call-links/config", (_req, res) => {
      res.json({
        iceServers,
        baseUrl,
        roomTtlMs,
      });
    });

    app.post("/api/call-links", requireToken, (req, res) => {
      if (Number(req.user?.credits || 0) <= 0) {
        return res.status(402).json({ error: "Out of credits" });
      }
      const id = crypto.randomBytes(9).toString("base64url");
      const hostSecret = crypto.randomBytes(24).toString("base64url");
      const guestSecret = crypto.randomBytes(24).toString("base64url");
      const label = String(req.body?.label || "").trim().slice(0, 80) || null;
      const transformActive = req.body?.transformActive ? 1 : 0;
      const createdAt = new Date().toISOString();
      const expiresAt = Date.now() + roomTtlMs;
      try {
        db.prepare(
          `INSERT INTO call_rooms
            (id, host_token, host_secret, guest_secret, label, transform_active, status, created_at, expires_at)
           VALUES (?, ?, ?, ?, ?, ?, 'waiting', ?, ?)`
        ).run(id, req.token, hostSecret, guestSecret, label, transformActive, createdAt, expiresAt);
      } catch (err) {
        console.error("Failed to create call room:", err);
        return res.status(500).json({ error: "Could not create call link" });
      }
      const hashUrl = `${baseUrl}/#/call/${id}`;
      const cleanUrl = `${baseUrl}/c/${id}`;
      res.status(201).json({
        roomId: id,
        url: hashUrl,
        cleanUrl,
        hostParticipantId: "host",
        hostToken: hostSecret,
        expiresAt,
        iceServers,
      });
    });

    app.get("/api/call-links/:roomId", (req, res) => {
      const room = getRoom(req.params.roomId);
      if (!room) {
        return res.status(404).json({ error: "Call link not found or expired" });
      }
      const conns = connectionsFor(room.id);
      res.json({
        roomId: room.id,
        status: room.status,
        transformActive: Boolean(room.transform_active),
        label: room.label || "",
        hostConnected: Boolean(conns.host),
        guestConnected: Boolean(conns.guest),
        expiresAt: room.expires_at,
        iceServers,
      });
    });

    app.post("/api/call-links/:roomId/join", (req, res) => {
      const room = getRoom(req.params.roomId);
      if (!room) {
        return res.status(404).json({ error: "Call link not found or expired" });
      }
      const guestSecret = crypto.randomBytes(24).toString("base64url");
      db.prepare("UPDATE call_rooms SET guest_secret = ? WHERE id = ?").run(guestSecret, room.id);
      const conns = connectionsFor(room.id);
      if (conns.guest && conns.guest.readyState <= 1) {
        send(conns.guest, { type: "session-replaced" });
        try {
          conns.guest.close(4001, "joined from another device");
        } catch {
          /* ignore */
        }
      }
      res.json({
        roomId: room.id,
        participantId: "guest",
        token: guestSecret,
        status: room.status,
        transformActive: Boolean(room.transform_active),
        label: room.label || "",
        expiresAt: room.expires_at,
        iceServers,
      });
    });

    app.post("/api/call-links/:roomId/state", requireToken, (req, res) => {
      const room = getRoom(req.params.roomId);
      if (!room || room.host_token !== req.token) {
        return res.status(404).json({ error: "Call link not found" });
      }
      const transformActive = req.body?.transformActive ? 1 : 0;
      const label =
        req.body?.label !== undefined
          ? String(req.body.label || "").trim().slice(0, 80) || null
          : room.label;
      db.prepare("UPDATE call_rooms SET transform_active = ?, label = ? WHERE id = ?").run(
        transformActive,
        label,
        room.id
      );
      broadcastState(getRoom(room.id));
      res.json({ ok: true, transformActive: Boolean(transformActive), label });
    });

    app.delete("/api/call-links/:roomId", requireToken, (req, res) => {
      const room = getRoom(req.params.roomId);
      if (!room || room.host_token !== req.token) {
        return res.status(404).json({ error: "Call link not found" });
      }
      db.prepare("UPDATE call_rooms SET status = 'ended' WHERE id = ?").run(room.id);
      closeRoomSockets(room.id, "room-ended");
      res.json({ ok: true });
    });
  }

  function handleUpgrade(request, socket, head) {
    let url;
    try {
      url = new URL(request.url, "http://localhost");
    } catch {
      return false;
    }
    if (url.pathname !== "/api/call-links/ws") return false;

    const roomId = url.searchParams.get("roomId") || "";
    const role = url.searchParams.get("role") === "host" ? "host" : "guest";
    const token = String(url.searchParams.get("token") || "");
    const room = getRoom(roomId);
    const expectedSecret = role === "host" ? room?.host_secret : room?.guest_secret;
    if (!room || !token || token !== expectedSecret) {
      socket.end("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
      return true;
    }

    wss.handleUpgrade(request, socket, head, (ws) => {
      const conns = connectionsFor(room.id);
      const previous = conns[role];
      if (previous && previous.readyState <= 1) {
        send(previous, { type: "session-replaced" });
        try {
          previous.close(4001, "session replaced");
        } catch {
          /* ignore */
        }
      }
      conns[role] = ws;

      const peerRole = role === "host" ? "guest" : "host";
      send(ws, {
        type: "welcome",
        role,
        roomId: room.id,
        status: room.status,
        transformActive: Boolean(room.transform_active),
        label: room.label || "",
        peerConnected: Boolean(conns[peerRole]),
        iceServers,
      });
      if (conns[peerRole]) {
        send(conns[peerRole], { type: "peer-joined", role });
      }

      ws.on("message", (raw) => {
        let message;
        try {
          message = JSON.parse(raw.toString("utf8"));
        } catch {
          return;
        }
        const type = String(message?.type || "");
        if (!ALLOWED_SIGNALS.has(type)) return;
        if (type === "transform-state" && role !== "host") return;

        if (type === "transform-state") {
          const active = Boolean(message.active);
          db.prepare("UPDATE call_rooms SET transform_active = ? WHERE id = ?").run(
            active ? 1 : 0,
            room.id
          );
          broadcastState(getRoom(room.id));
        }

        if (type === "hangup") {
          db.prepare("UPDATE call_rooms SET status = 'ended' WHERE id = ?").run(room.id);
        }

        send(conns[peerRole], { ...message, from: role });
      });

      ws.on("close", () => {
        const current = connectionsFor(room.id);
        if (current[role] !== ws) return;
        current[role] = null;
        send(current[peerRole], { type: "peer-left", role });
        const latest = getRoom(room.id);
        if (latest) broadcastState(latest);
      });

      ws.on("error", () => {
        /* handled by close */
      });
    });
    return true;
  }

  return { registerRoutes, handleUpgrade, closeRoomSockets };
}
