import { LEDGER_URL, getClientPlatform, normalizeAccessToken } from "./ledgerClient.js";

export function buildCallWsUrl(ledgerUrl = LEDGER_URL, { roomId, role, token }) {
  const url = new URL(ledgerUrl);
  const protocol = url.protocol === "https:" ? "wss:" : "ws:";
  return `${protocol}//${url.host}/api/call-links/ws?roomId=${encodeURIComponent(
    roomId
  )}&role=${encodeURIComponent(role)}&token=${encodeURIComponent(token)}`;
}

export async function createCallLink({ token, label = "", transformActive = false } = {}) {
  const res = await fetch(`${LEDGER_URL}/api/call-links`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Access-Token": normalizeAccessToken(token),
      "X-Client-Platform": getClientPlatform(),
    },
    body: JSON.stringify({ label, transformActive }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Could not create call link (HTTP ${res.status})`);
  return data;
}

export async function fetchCallLinkInfo(roomId) {
  const res = await fetch(`${LEDGER_URL}/api/call-links/${encodeURIComponent(roomId)}`);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Call link unavailable (HTTP ${res.status})`);
  return data;
}

export async function joinCallLink(roomId) {
  const res = await fetch(`${LEDGER_URL}/api/call-links/${encodeURIComponent(roomId)}/join`, {
    method: "POST",
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Could not join call (HTTP ${res.status})`);
  return data;
}

export async function updateCallLinkState({ roomId, token, transformActive, label }) {
  const res = await fetch(`${LEDGER_URL}/api/call-links/${encodeURIComponent(roomId)}/state`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Access-Token": normalizeAccessToken(token),
      "X-Client-Platform": getClientPlatform(),
    },
    body: JSON.stringify({ transformActive, label }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Could not update call state (HTTP ${res.status})`);
  return data;
}

export async function endCallLink({ roomId, token }) {
  const res = await fetch(`${LEDGER_URL}/api/call-links/${encodeURIComponent(roomId)}`, {
    method: "DELETE",
    headers: {
      "X-Access-Token": normalizeAccessToken(token),
      "X-Client-Platform": getClientPlatform(),
    },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Could not end call (HTTP ${res.status})`);
  return data;
}

export function buildCallShareMessage(url, label = "") {
  const title = label ? `Join my live transformed call (${label})` : "Join my live transformed call";
  return `${title}\n${url}`;
}

const RTC_CONFIG = {
  iceServers: [
    { urls: ["stun:stun.l.google.com:19302", "stun:stun1.l.google.com:19302"] },
  ],
};

function mergeIceServers(servers) {
  if (!Array.isArray(servers) || !servers.length) return RTC_CONFIG;
  return { iceServers: servers };
}

export class CallLinkClient {
  constructor({
    roomId,
    role,
    token,
    accessToken = "",
    iceServers,
    onRemoteStream,
    onLocalStream,
    onStatus,
    onEvent,
  }) {
    this.roomId = roomId;
    this.role = role === "host" ? "host" : "guest";
    this.token = token;
    this.accessToken = accessToken;
    this.rtcConfig = mergeIceServers(iceServers);
    this.onRemoteStream = onRemoteStream || (() => {});
    this.onLocalStream = onLocalStream || (() => {});
    this.onStatus = onStatus || (() => {});
    this.onEvent = onEvent || (() => {});
    this.ws = null;
    this.pc = null;
    this.localStream = null;
    this.ownsLocalStream = false;
    this.pendingIce = [];
    this.remoteDescriptionSet = false;
    this.closed = false;
    this.peerConnected = false;
    this.offerInFlight = false;
  }

  connect() {
    this.closed = false;
    const ws = new WebSocket(buildCallWsUrl(LEDGER_URL, {
      roomId: this.roomId,
      role: this.role,
      token: this.token,
    }));
    this.ws = ws;

    ws.addEventListener("message", (event) => {
      if (this.closed) return;
      let message;
      try {
        message = JSON.parse(event.data);
      } catch {
        return;
      }
      void this._handleSignal(message);
    });

    ws.addEventListener("open", () => {
      this.onStatus("Connecting to call room…");
    });

    ws.addEventListener("close", (event) => {
      if (this.closed) return;
      this.peerConnected = false;
      if (event.code === 4001) {
        this.onStatus("Call opened on another device");
      } else if (event.code === 1000) {
        this.onStatus("Call ended");
      } else {
        this.onStatus("Connection lost");
      }
      this.onEvent({ type: "disconnected", code: event.code });
    });

    ws.addEventListener("error", () => {
      if (this.closed) return;
      this.onStatus("Could not reach the call server");
    });
    return this;
  }

  send(message) {
    if (!this.ws || this.ws.readyState !== 1 || this.closed) return false;
    try {
      this.ws.send(JSON.stringify(message));
      return true;
    } catch {
      return false;
    }
  }

  setHostStream(stream) {
    if (this.role !== "host") return;
    const hadStream = Boolean(this.localStream);
    this.localStream = stream || null;
    this.ownsLocalStream = false;
    if (stream) this.onLocalStream(stream);
    if (this.pc && hadStream !== Boolean(stream)) {
      void this.makeOffer();
    } else if (this.pc && stream) {
      const senders = this.pc.getSenders();
      const tracks = stream.getTracks();
      for (const track of tracks) {
        const sender = senders.find(
          (s) => s.track?.kind === track.kind || s._callKind === track.kind
        );
        if (sender && sender.track && sender.track !== track) {
          void sender.replaceTrack(track).catch(() => {});
        }
      }
    }
  }

  async ensureGuestMedia() {
    if (this.localStream && this.localStream.getVideoTracks().length) return this.localStream;
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error("Camera access is not available in this browser.");
    }
    this.localStream = await navigator.mediaDevices.getUserMedia({
      video: {
        facingMode: "user",
        width: { ideal: 640 },
        height: { ideal: 480 },
        frameRate: { ideal: 24, max: 30 },
      },
      audio: { echoCancellation: true, noiseSuppression: true },
    });
    this.ownsLocalStream = true;
    this.onLocalStream(this.localStream);
    return this.localStream;
  }

  setCameraEnabled(enabled) {
    this.localStream?.getVideoTracks().forEach((track) => {
      track.enabled = Boolean(enabled);
    });
    this.send({ type: "media-state", camera: Boolean(enabled) });
  }

  setMicEnabled(enabled) {
    this.localStream?.getAudioTracks().forEach((track) => {
      track.enabled = Boolean(enabled);
    });
    this.send({ type: "media-state", mic: Boolean(enabled) });
  }

  async _handleSignal(message) {
    switch (message.type) {
      case "welcome":
        this.peerConnected = Boolean(message.peerConnected);
        if (message.iceServers?.length) this.rtcConfig = mergeIceServers(message.iceServers);
        if (this.role === "host" && message.peerConnected) {
          await this.makeOffer();
        } else if (this.role === "guest") {
          this.onStatus(
            message.transformActive
              ? "Connecting to your live transformation…"
              : "Waiting for the host to start transformation…"
          );
        }
        this.onEvent({ type: "welcome", room: message });
        break;

      case "peer-joined":
        this.peerConnected = true;
        if (this.role === "host") {
          this.onStatus("Someone joined — sending your live transformation…");
          await this.makeOffer();
        } else {
          this.onStatus("Host connected…");
        }
        this.onEvent({ type: "peer-joined", role: message.role });
        break;

      case "peer-left":
        this.peerConnected = false;
        this.onStatus("The other person left the call");
        this.onEvent({ type: "peer-left", role: message.role });
        break;

      case "offer":
        if (this.role !== "guest") break;
        await this._acceptOffer(message.sdp);
        break;

      case "answer":
        if (this.role !== "host" || !this.pc) break;
        await this._setRemoteDescription(message.sdp);
        break;

      case "ice":
        await this._addIceCandidate(message.candidate);
        break;

      case "transform-state":
        this.onEvent({ type: "transform-state", active: Boolean(message.active) });
        if (this.role === "guest") {
          this.onStatus(
            message.active ? "Live transformation active" : "Host stopped transformation"
          );
        }
        break;

      case "room-state":
        this.onEvent({ type: "room-state", room: message });
        break;

      case "media-state":
        this.onEvent({ type: "media-state", ...message });
        break;

      case "hangup":
        this.onStatus("Call ended");
        this.onEvent({ type: "hangup" });
        this.close();
        break;

      case "room-ended":
      case "session-replaced":
        this.onStatus(message.type === "session-replaced" ? "Call moved to another device" : "Call ended");
        this.onEvent({ type: message.type });
        this.close();
        break;

      default:
        break;
    }
  }

  _createPeerConnection() {
    if (this.pc && this.pc.signalingState !== "closed") return this.pc;
    const pc = new RTCPeerConnection(this.rtcConfig);
    this.pc = pc;
    this.pendingIce = [];
    this.remoteDescriptionSet = false;

    pc.addEventListener("icecandidate", (event) => {
      if (event.candidate) {
        this.send({ type: "ice", candidate: event.candidate.toJSON() });
      }
    });

    pc.addEventListener("track", (event) => {
      const stream = event.streams?.[0] || new MediaStream([event.track]);
      this.onRemoteStream(stream);
    });

    pc.addEventListener("connectionstatechange", () => {
      if (pc.connectionState === "connected") {
        this.onStatus("Live");
      } else if (pc.connectionState === "failed") {
        this.onStatus("Media connection failed — check network / TURN");
        this.onEvent({ type: "rtc-failed" });
      } else if (pc.connectionState === "disconnected") {
        this.onStatus("Reconnecting media…");
      }
    });

    return pc;
  }

  async _setRemoteDescription(sdp) {
    if (!this.pc) return;
    await this.pc.setRemoteDescription(sdp);
    this.remoteDescriptionSet = true;
    const queued = this.pendingIce.splice(0);
    for (const candidate of queued) {
      try {
        await this.pc.addIceCandidate(candidate);
      } catch {
        /* ignore stale candidate */
      }
    }
  }

  async _addIceCandidate(candidate) {
    if (!candidate) return;
    if (!this.pc || !this.remoteDescriptionSet) {
      this.pendingIce.push(candidate);
      return;
    }
    try {
      await this.pc.addIceCandidate(candidate);
    } catch {
      /* ignore stale candidate */
    }
  }

  async makeOffer() {
    if (this.role !== "host" || this.closed || this.offerInFlight) return;
    if (!this.peerConnected) return;
    const stream = this.localStream;
    if (!stream || !stream.getTracks().some((t) => t.readyState === "live")) {
      this.onStatus("Waiting for your transformed output…");
      return;
    }
    this.offerInFlight = true;
    try {
      const pc = this._createPeerConnection();
      const desired = stream.getTracks();
      const existing = pc.getSenders();
      for (const track of desired) {
        const sender = existing.find((s) => s.track?.kind === track.kind);
        if (sender && sender.track !== track) {
          await sender.replaceTrack(track);
        } else if (!sender) {
          pc.addTrack(track, stream);
        }
      }
      for (const sender of existing) {
        if (!desired.some((t) => t.kind === sender.track?.kind)) {
          pc.removeTrack(sender);
        }
      }
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      this.send({ type: "offer", sdp: pc.localDescription.toJSON() });
      this.onStatus("Ringing — sending your live transformation…");
    } catch (err) {
      this.onStatus(`Could not start call: ${err.message || String(err)}`);
      this.onEvent({ type: "error", error: err });
    } finally {
      this.offerInFlight = false;
    }
  }

  async _acceptOffer(sdp) {
    if (this.closed) return;
    try {
      const stream = await this.ensureGuestMedia();
      const pc = this._createPeerConnection();
      if (!pc.getSenders().length) {
        for (const track of stream.getTracks()) {
          pc.addTrack(track, stream);
        }
      }
      await this._setRemoteDescription(sdp);
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      this.send({ type: "answer", sdp: pc.localDescription.toJSON() });
      this.onStatus("Connecting to your live transformation…");
    } catch (err) {
      this.onStatus(`Camera/microphone error: ${err.message || String(err)}`);
      this.onEvent({ type: "error", error: err });
    }
  }

  close({ notify = true } = {}) {
    if (this.closed) return;
    this.closed = true;
    if (notify) this.send({ type: "hangup" });
    try {
      this.pc?.close();
    } catch {
      /* ignore */
    }
    this.pc = null;
    try {
      this.ws?.close(1000, "call ended");
    } catch {
      /* ignore */
    }
    this.ws = null;
    if (this.ownsLocalStream) {
      this.localStream?.getTracks().forEach((track) => track.stop());
    }
    this.localStream = null;
  }
}
