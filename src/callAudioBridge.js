// callAudioBridge.js — browser-side two-way call audio client.
//
// Captures the user's real microphone (48 kHz mono s16le, 20 ms frames with AEC/NS)
// and streams it over a WebSocket to our backend audio bridge -> native call sidecar.
// Plays back the recipient's incoming PCM frames through a Web Audio speaker bus.
// Mic is NEVER connected to speakers (zero self-echo / loopback).
//
// Binary frame protocol with sidecars:
//   client -> bridge: [0x01][48kHz s16le PCM bytes...]   (mic up)
//   bridge -> client: [0x02][48kHz s16le PCM bytes...]   (remote speaker down)
//   text JSON control: {"type":"mute","muted":bool}

import { getClientPlatform, normalizeAccessToken } from "./ledgerClient.js";

export class CallAudioClient {
  constructor({
    app,
    accessToken,
    ledgerUrl,
    initialMicMuted = false,
    initialSpeakerMuted = false,
    micStartDelayMs = 0,
    externalMicStream = null,
    onStatus,
  }) {
    this.app = app;
    this.accessToken = accessToken;
    this.ledgerUrl = ledgerUrl || "";
    this.onStatus = typeof onStatus === "function" ? onStatus : () => {};

    this.running = false;
    this.ws = null;
    this.reconnectTimer = null;
    this.micMuted = Boolean(initialMicMuted);
    this.speakerMuted = Boolean(initialSpeakerMuted);

    this.micCtx = null;
    this.micStream = null;
    this.micSource = null;
    this.micGain = null;
    this.micProcessor = null;
    this.micZeroGain = null;
    this.micAccum = [];
    this.micError = "";
    this.micStartDelayMs = Math.max(0, Number(micStartDelayMs) || 0);
    this.micDelayTimer = null;
    this.micRetryTimer = null;
    this.micRetryCount = 0;
    this.externalMicStream = externalMicStream || null;
    this.ownsMicStream = !externalMicStream;
    this.micGen = 0;

    this.playCtx = null;
    this.speakerGain = null;
    this.nextPlayTime = 0;
    this.lastRemoteAudioAt = 0;
    this.unlockHandler = null;
  }

  reportStatus(state, message = "") {
    try { this.onStatus(state, message); } catch { /* ignore */ }
  }

  wsUrl() {
    const base = this.ledgerUrl
      .replace(/^http:/i, "ws:")
      .replace(/^https:/i, "wss:")
      .replace(/\/+$/, "");
    const params = new URLSearchParams({
      app: this.app,
      token: normalizeAccessToken(this.accessToken || ""),
      platform: getClientPlatform(),
    });
    return `${base}/api/call-audio?${params.toString()}`;
  }

  async start() {
    this.running = true;
    this.reportStatus("connecting", "Connecting call audio...");

    try {
      this.playCtx = new (window.AudioContext || window.webkitAudioContext)({ sampleRate: 48000 });
      this.speakerGain = this.playCtx.createGain();
      this.speakerGain.gain.value = this.speakerMuted ? 0 : 1.2;
      this.speakerGain.connect(this.playCtx.destination);
      await this.playCtx.resume().catch(() => {});
    } catch {
      this.playCtx = null;
    }

    // Unlock audio contexts on the next touch/click (Android WebView / iOS Safari autoplay).
    this.unlockHandler = () => {
      this.resumeAudio();
      window.setTimeout(() => {
        if (!this.running) return;
        if (this.playCtx && this.playCtx.state === "running") {
          this.reportStatus(this.micError ? "mic_error" : "ready", this.micError || "");
        } else if (this.playCtx && this.playCtx.state === "suspended") {
          this.reportStatus("need_unlock", "Tap anywhere on this call screen to enable call sound.");
        }
      }, 80);
    };
    try {
      window.addEventListener("pointerdown", this.unlockHandler, { passive: true });
      window.addEventListener("touchstart", this.unlockHandler, { passive: true });
      window.addEventListener("click", this.unlockHandler, { passive: true });
    } catch { /* ignore */ }

    if (this.playCtx) {
      this.playCtx.onstatechange = () => {
        if (!this.running) return;
        if (this.playCtx.state === "running") {
          this.reportStatus(this.micError ? "mic_error" : "ready", this.micError || "");
        } else if (this.playCtx.state === "suspended") {
          this.reportStatus("need_unlock", "Tap anywhere on this call screen to enable call sound.");
        }
      };
    }

    this.connectWs();
    if (this.micStartDelayMs > 0) {
      // Let camera prime / Vidu camera capture settle first so mic opens cleanly
      // with zero device contention on mobile WebViews.
      this.micDelayTimer = window.setTimeout(() => {
        this.micDelayTimer = null;
        if (this.running && !this.micStream && !this.externalMicStream) void this.startMic();
      }, this.micStartDelayMs);
    } else {
      await this.startMic();
    }
    if (this.playCtx && this.playCtx.state !== "running") {
      this.reportStatus("need_unlock", "Tap anywhere on this call screen to enable call sound.");
    }
  }

  connectWs() {
    if (!this.running) return;
    let ws;
    try {
      ws = new WebSocket(this.wsUrl());
    } catch (e) {
      this.scheduleReconnect();
      return;
    }
    this.ws = ws;
    ws.binaryType = "arraybuffer";

    ws.onopen = () => {
      if (!this.running || this.ws !== ws) return;
      this.reportStatus(this.micError ? "mic_error" : "ready", this.micError || "Voice connected");
      try {
        ws.send(JSON.stringify({ type: "mute", muted: this.micMuted }));
      } catch { /* ignore */ }
    };

    ws.onmessage = (ev) => {
      if (!this.running || this.ws !== ws) return;
      if (typeof ev.data === "string") {
        try {
          const msg = JSON.parse(ev.data);
          if (msg?.type === "error" && msg.message) {
            this.reportStatus("error", String(msg.message).slice(0, 120));
          }
        } catch { /* ignore */ }
        return;
      }
      if (ev.data instanceof ArrayBuffer) {
        this.playPcmBytes(new Uint8Array(ev.data));
      }
    };

    ws.onclose = () => {
      if (!this.running || this.ws !== ws) return;
      this.ws = null;
      this.scheduleReconnect();
    };
    ws.onerror = () => {
      try { ws.close(); } catch { /* ignore */ }
    };
  }

  scheduleReconnect() {
    if (!this.running || this.reconnectTimer) return;
    this.reportStatus("connecting", "Reconnecting call audio...");
    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = null;
      if (this.running) this.connectWs();
    }, 1500);
  }

  async startMic() {
    if (!this.running) return;
    if (this.externalMicStream && this.externalMicStream.getAudioTracks?.().some((t) => t.readyState === "live")) {
      if (this.micStream !== this.externalMicStream) this.setupMicGraph(this.externalMicStream, false);
      return;
    }
    if (this.micStream && this.micStream.getAudioTracks().some((t) => t.readyState === "live")) return;
    const gen = ++this.micGen;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
          channelCount: { ideal: 1 },
          sampleRate: { ideal: 48000 },
        },
        video: false,
      });
      if (!this.running || gen !== this.micGen || this.externalMicStream) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      this.setupMicGraph(stream, true);
      this.micError = "";
      this.micRetryCount = 0;
      if (this.playCtx || this.ws) this.reportStatus(this.micMuted ? "muted" : "ready", "Microphone live");
    } catch (e) {
      const msg = e?.name === "NotAllowedError" || e?.name === "SecurityError"
        ? "Microphone permission blocked. Tap Mic below and allow access."
        : (e?.message || "Could not open microphone.");
      this.micError = msg;
      this.reportStatus("mic_error", msg);
      if (this.running && e?.name !== "NotAllowedError" && e?.name !== "SecurityError" && this.micRetryCount < 5) {
        this.micRetryCount += 1;
        if (this.micRetryTimer) window.clearTimeout(this.micRetryTimer);
        this.micRetryTimer = window.setTimeout(() => {
          this.micRetryTimer = null;
          if (this.running && !this.micStream) void this.startMic();
        }, 1500);
      }
    }
  }

  setupMicGraph(stream, ownsStream) {
    const tracks = stream?.getAudioTracks?.() || [];
    if (!tracks.length) return;
    try { this.micSource?.disconnect(); } catch { /* ignore */ }
    if (this.micStream && this.ownsMicStream && this.micStream !== stream) {
      try { this.micStream.getTracks().forEach((t) => t.stop()); } catch { /* ignore */ }
    }

    const AC = window.AudioContext || window.webkitAudioContext;
    const ctx = this.micCtx && this.micCtx.state !== "closed" ? this.micCtx : new AC();
    this.micCtx = ctx;
    ctx.resume().catch(() => {});

    this.micStream = stream;
    this.ownsMicStream = Boolean(ownsStream);
    this.micInputRate = ctx.sampleRate || 48000;
    this.resampleCursor = 0;
    this.micAccum = [];

    const source = ctx.createMediaStreamSource(stream);
    this.micSource = source;
    const gain = ctx.createGain();
    gain.gain.value = 1.3;
    this.micGain = gain;

    const processor = ctx.createScriptProcessor(1024, 1, 1);
    this.micProcessor = processor;
    const zero = ctx.createGain();
    zero.gain.value = 0;
    this.micZeroGain = zero;

    processor.onaudioprocess = (ev) => {
      if (!this.running) return;
      if (this.micMuted) {
        if (this.micAccum.length) { this.micAccum.length = 0; this.resampleCursor = 0; }
        return;
      }
      const ch = ev.inputBuffer.getChannelData(0);
      for (let i = 0; i < ch.length; i++) this.micAccum.push(ch[i]);

      const step = this.micInputRate / 48000;
      const avail = this.micAccum.length - this.resampleCursor;
      const totalOutSamples = Math.floor((avail - 1) / step);
      const frames = Math.floor(totalOutSamples / 960);

      for (let f = 0; f < frames; f++) {
        const out = new Uint8Array(1921);
        out[0] = 0x01;
        let pos = this.resampleCursor + f * 960 * step;
        for (let i = 0; i < 960; i++) {
          const i0 = Math.floor(pos);
          const frac = pos - i0;
          const a = this.micAccum[i0] || 0;
          const b = this.micAccum[i0 + 1] !== undefined ? this.micAccum[i0 + 1] : a;
          const sv = Math.max(-1, Math.min(1, a + (b - a) * frac));
          const v = sv < 0 ? Math.round(sv * 32768) : Math.round(sv * 32767);
          out[1 + i * 2] = v & 0xff;
          out[1 + i * 2 + 1] = (v >> 8) & 0xff;
          pos += step;
        }
        if (this.ws && this.ws.readyState === WebSocket.OPEN) {
          try { this.ws.send(out); } catch { /* ignore */ }
        }
      }

      if (frames > 0) {
        const consumedFloat = this.resampleCursor + frames * 960 * step;
        const dropWhole = Math.floor(consumedFloat);
        this.micAccum.splice(0, dropWhole);
        this.resampleCursor = consumedFloat - dropWhole;
      }
      if (this.micAccum.length > this.micInputRate * 2) {
        this.micAccum.length = 0;
        this.resampleCursor = 0;
      }
    };

    try { this.micGain.disconnect(); } catch { /* ignore */ }
    source.connect(this.micGain);
    this.micGain.connect(processor);
    processor.connect(zero);
    zero.connect(ctx.destination);
  }

  // Switch between external voice bus stream (e.g. RVC voice controller output)
  // and CallAudioClient's own raw microphone without dropping the call WebSocket.
  setExternalMicStream(stream) {
    if (!this.running) return;
    this.micGen += 1; // supersede any in-flight/delayed internal getUserMedia
    if (this.micDelayTimer) { window.clearTimeout(this.micDelayTimer); this.micDelayTimer = null; }
    if (stream && stream.getAudioTracks?.().length) {
      this.externalMicStream = stream;
      if (this.micStream !== stream) {
        this.setupMicGraph(stream, false);
        this.micError = "";
      }
      return;
    }
    // Switch back to internal mic.
    this.externalMicStream = null;
    try { this.micSource?.disconnect(); } catch { /* ignore */ }
    this.micSource = null;
    this.micStream = null;
    this.ownsMicStream = true;
    void this.startMic();
  }

  playPcmBytes(bytes) {
    if (!bytes || bytes.length < 5 || bytes[0] !== 0x02 || !this.playCtx || !this.speakerGain) return;
    const sampleCount = (bytes.length - 1) >> 1;
    if (sampleCount <= 0) return;
    try {
      if (this.playCtx.state === "suspended") this.playCtx.resume().catch(() => {});
      const floatBuf = new Float32Array(sampleCount);
      for (let i = 0; i < sampleCount; i++) {
        let v = bytes[1 + i * 2] | (bytes[2 + i * 2] << 8);
        if (v >= 32768) v -= 65536;
        floatBuf[i] = v / 32768;
      }
      const audioBuf = this.playCtx.createBuffer(1, sampleCount, 48000);
      audioBuf.copyToChannel(floatBuf, 0);
      const src = this.playCtx.createBufferSource();
      src.buffer = audioBuf;
      src.connect(this.speakerGain);
      const now = this.playCtx.currentTime;
      let startAt = this.nextPlayTime;
      if (startAt < now + 0.03 || startAt > now + 0.5) startAt = now + 0.04;
      src.start(startAt);
      this.nextPlayTime = startAt + audioBuf.duration;
      this.lastRemoteAudioAt = Date.now();
    } catch { /* ignore */ }
  }

  setMicMuted(muted) {
    this.micMuted = Boolean(muted);
    this.micAccum.length = 0;
    if (!this.micMuted && !this.micStream) {
      void this.startMic();
    }
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      try { this.ws.send(JSON.stringify({ type: "mute", muted: this.micMuted })); } catch { /* ignore */ }
    }
  }

  setSpeakerMuted(muted) {
    this.speakerMuted = Boolean(muted);
    if (this.speakerGain) this.speakerGain.gain.value = this.speakerMuted ? 0 : 1.2;
    if (!this.speakerMuted) this.resumeAudio();
  }

  resumeAudio() {
    this.micCtx?.resume?.().catch(() => {});
    this.playCtx?.resume?.().catch(() => {});
  }

  stop() {
    this.running = false;
    if (this.reconnectTimer) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.micDelayTimer) {
      window.clearTimeout(this.micDelayTimer);
      this.micDelayTimer = null;
    }
    if (this.micRetryTimer) {
      window.clearTimeout(this.micRetryTimer);
      this.micRetryTimer = null;
    }
    if (this.unlockHandler) {
      try {
        window.removeEventListener("pointerdown", this.unlockHandler);
        window.removeEventListener("touchstart", this.unlockHandler);
        window.removeEventListener("click", this.unlockHandler);
      } catch { /* ignore */ }
      this.unlockHandler = null;
    }
    if (this.ws) {
      try { this.ws.close(); } catch { /* ignore */ }
      this.ws = null;
    }
    if (this.micProcessor) {
      try { this.micProcessor.disconnect(); this.micProcessor.onaudioprocess = null; } catch { /* ignore */ }
      this.micProcessor = null;
    }
    if (this.micGain) { try { this.micGain.disconnect(); } catch { /* ignore */ } this.micGain = null; }
    if (this.micSource) { try { this.micSource.disconnect(); } catch { /* ignore */ } this.micSource = null; }
    if (this.micZeroGain) { try { this.micZeroGain.disconnect(); } catch { /* ignore */ } this.micZeroGain = null; }
    if (this.micStream && this.ownsMicStream) {
      try { this.micStream.getTracks().forEach((t) => t.stop()); } catch { /* ignore */ }
    }
    this.micStream = null;
    if (this.micCtx) {
      try { void this.micCtx.close().catch(() => {}); } catch { /* ignore */ }
      this.micCtx = null;
    }
    if (this.speakerGain) { try { this.speakerGain.disconnect(); } catch { /* ignore */ } this.speakerGain = null; }
    if (this.playCtx) {
      try { void this.playCtx.close().catch(() => {}); } catch { /* ignore */ }
      this.playCtx = null;
    }
    this.micAccum.length = 0;
    this.nextPlayTime = 0;
  }
}
