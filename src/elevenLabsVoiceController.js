// elevenLabsVoiceController.js — mobile ElevenLabs Voice Changer engine.
//
// One mic owner, two smooth paths into a shared Web Audio bus:
//   - Raw mic (bypass / warming up / errors): micGain -> rawGain -> busGain
//   - Converted voice: mic -> worklet (16 kHz Int16 20ms frames) -> adaptive VAD
//     phrase segmenter -> /api/voice/convert-pcm (pcm_s16le_16 -> Voice Changer v2)
//     -> raw PCM / MP3 -> voiceGain -> busGain.
// busGain feeds independent MediaStreamDestination streams (one for Vidu
// lip-sync, one for native CallAudioClient external mic).
//
// Why phrase segments + pipelined order-preserving queue:
//   - MediaRecorder stop/start cycles drop audio at boundaries and chop syllables.
//     Continuous worklet PCM keeps every millisecond and cuts segments at natural
//     pauses (~180ms hangover) or maxSegmentMs, with pre-roll so word onsets survive.
//   - ElevenLabs Voice Changer has no continuous speech-to-speech WebSocket and
//     limited concurrent conversion slots (2 on lower paid plans). Sending at most
//     maxInflight (default 2) requests and scheduling results in exact seq order
//     keeps output ordered and latency bounded. Failed/aborted requests always
//     resolve their seq slot so playback sequencing can never deadlock.
//   - Silence is never sent to ElevenLabs (saves credits and avoids noise
//     hallucinations) and never accumulates playback lag (playhead snaps to now).

import { getClientPlatform, normalizeAccessToken } from "./ledgerClient.js";

const SR = 16000;
const WORKLET_FRAME_SAMPLES = 320; // 20 ms @ 16 kHz

export class ElevenLabsVoiceController {
  constructor({
    ledgerUrl,
    accessToken,
    platform,
    onState,
    chunkMs = 400,
    maxSegmentMs = 1200,
    hangoverMs = 180,
    maxInflight = 2,
    maxBufferSec = 2.2,
    targetBufferSec = 1.1,
  }) {
    this.ledgerUrl = (ledgerUrl || "").replace(/\/+$/, "");
    this.accessToken = accessToken || "";
    this.platform = platform || getClientPlatform();
    this.onState = typeof onState === "function" ? onState : () => {};

    this.maxSegmentSamples = Math.round((maxSegmentMs / 1000) * SR);
    this.hangoverFrames = Math.max(3, Math.round(hangoverMs / 20));
    this.preRollFrames = Math.max(3, Math.round((Math.min(chunkMs, 160)) / 20)); // ~160ms pre-roll
    this.maxInflight = Math.max(1, Math.min(4, Number(maxInflight) || 2));
    this.maxBufferSec = maxBufferSec;
    this.targetBufferSec = targetBufferSec;

    this.capturing = false;
    this.enabled = false;
    this.voiceId = "";
    this.voiceAudioReady = false;

    this.ctx = null;
    this.micStream = null;
    this.micSource = null;
    this.micGain = null;
    this.analyser = null;
    this.analyserZero = null;
    this.worklet = null;
    this.workletZero = null;
    this.rawGain = null;
    this.voiceGain = null;
    this.busGain = null;
    this.masterOut = null;
    this.outDestinations = new Map();

    // VAD state
    this.noiseFloor = 0.01;
    this.warmupFrames = 0;
    this.speaking = false;
    this.speechRun = 0;
    this.silenceRun = 0;
    this.preRoll = [];
    this.utteranceParts = [];
    this.utteranceSamples = 0;
    this.utteranceVoiced = 0;

    // Conversion pipeline state (reset on epoch change)
    this.epoch = 0;
    this.sendQueue = [];
    this.inFlight = new Map(); // seq -> AbortController
    this.inFlightCount = 0;
    this.nextSendSeq = 0;
    this.nextPlaySeq = 0;
    this.readyMap = new Map();
    this.playheadTime = 0;
    this.activeSources = new Set();
    this.pumpTimer = null;
    this.consecutiveErrors = 0;
    this.droppedSegments = 0;
    this._startPromise = null;
    this.stats = { framesReceived: 0, speechFrames: 0, segmentsEnqueued: 0 };
    this.disposed = false;
  }

  emit(status, message = "") {
    try { this.onState({ status, message }); } catch { /* ignore */ }
  }

  isCapturing() {
    return this.capturing && Boolean(this.ctx && this.micStream);
  }

  isEnabled() {
    return this.enabled;
  }

  authHeaders(extra = {}) {
    return {
      "X-Access-Token": normalizeAccessToken(this.accessToken),
      "X-Client-Platform": this.platform || getClientPlatform(),
      ...extra,
    };
  }

  async fetchStatus() {
    const res = await fetch(`${this.ledgerUrl}/api/voice/status`, { headers: this.authHeaders() });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      if (res.status === 403 && data.voiceChanger === false) {
        return {
          engine: "elevenlabs",
          configured: true,
          voiceChangerAccess: false,
          upgradeMessage: data.error || "Voice changer requires a plan of at least 1,000 credits.",
        };
      }
      const err = new Error(data.error || `Voice status failed (HTTP ${res.status}).`);
      err.status = res.status;
      err.data = data;
      throw err;
    }
    return data;
  }

  async fetchVoices() {
    const res = await fetch(`${this.ledgerUrl}/api/voice/voices`, { headers: this.authHeaders() });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(data?.error || `Could not load ElevenLabs voices (HTTP ${res.status}).`);
      err.status = res.status;
      err.data = data;
      throw err;
    }
    const raw = Array.isArray(data?.voices) ? data.voices : [];
    const rank = (v) => {
      const c = String(v.category || "").toLowerCase();
      if (c === "cloned") return 0;
      if (c === "professional") return 1;
      if (c === "generated") return 2;
      return 3;
    };
    const indexed = raw.map((v, i) => ({ v, i })).sort((a, b) => (rank(a.v) - rank(b.v)) || (a.i - b.i));
    const voices = indexed.map(({ v }) => ({
      voice_id: v.voice_id,
      name: v.name || v.voice_id,
      label: v.name || v.voice_id,
      category: v.category || "",
      preview_url: v.preview_url || null,
    }));
    return { voices };
  }

  async cloneVoice(file, name, removeBackgroundNoise = false) {
    if (!file) throw new Error("Choose an audio recording file first.");
    const form = new FormData();
    form.append("audio", file, file.name || "sample.wav");
    form.append("name", name || "");
    form.append("remove_background_noise", removeBackgroundNoise ? "true" : "false");
    const res = await fetch(`${this.ledgerUrl}/api/voice/clone`, {
      method: "POST",
      headers: this.authHeaders(),
      body: form,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(data.error || data.detail || `Could not clone voice (HTTP ${res.status}).`);
      err.status = res.status;
      err.data = data;
      throw err;
    }
    return data;
  }

  startCapture() {
    if (this.disposed) return Promise.reject(new Error("Voice controller was closed."));
    if (this.capturing && this.ctx) {
      return this.ctx.resume().catch(() => {}).then(() => true);
    }
    if (this._startPromise) return this._startPromise;
    this._startPromise = this._doStartCapture().finally(() => { this._startPromise = null; });
    return this._startPromise;
  }

  async _doStartCapture() {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
        channelCount: { ideal: 1 },
      },
      video: false,
    });

    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      const ctx = new AC();
      await ctx.resume().catch(() => {});
      await ctx.audioWorklet.addModule("/pcm-capture-worklet.js");

      this.ctx = ctx;
      this.micStream = stream;
      this.micSource = ctx.createMediaStreamSource(stream);

      this.micGain = ctx.createGain();
      this.micGain.gain.value = 1;

      // Analyser for spectral speech-band VAD (never audible — zero-gain sink).
      this.analyser = ctx.createAnalyser();
      this.analyser.fftSize = 512;
      this.analyserZero = ctx.createGain();
      this.analyserZero.gain.value = 0;

      this.rawGain = ctx.createGain();
      this.rawGain.gain.value = 1;
      this.voiceGain = ctx.createGain();
      this.voiceGain.gain.value = 0;
      this.busGain = ctx.createGain();
      this.busGain.gain.value = 1;

      this.masterOut = ctx.createMediaStreamDestination();
      this.outDestinations = new Map([[this.masterOut.stream, this.masterOut]]);

      this.micSource.connect(this.micGain);
      this.micGain.connect(this.rawGain);
      this.rawGain.connect(this.busGain);
      this.voiceGain.connect(this.busGain);
      this.busGain.connect(this.masterOut);

      this.micGain.connect(this.analyser);
      this.analyser.connect(this.analyserZero);
      this.analyserZero.connect(ctx.destination);

      const node = new AudioWorkletNode(ctx, "pcm-capture-processor", {
        processorOptions: { targetSampleRate: SR, frameSamples: WORKLET_FRAME_SAMPLES },
      });
      const zero = ctx.createGain();
      zero.gain.value = 0;
      node.port.onmessage = (ev) => this.onWorkletFrame(ev.data);
      this.micGain.connect(node);
      node.connect(zero);
      zero.connect(ctx.destination);
      this.worklet = node;
      this.workletZero = zero;

      this.resetVadState();
      this.capturing = true;
      this.pumpTimer = window.setInterval(() => this.pumpQueue(), 50);
      return true;
    } catch (e) {
      try { stream.getTracks().forEach((t) => t.stop()); } catch { /* ignore */ }
      throw new Error(e?.message || "Could not start microphone capture for voice changer.");
    }
  }

  resetVadState() {
    this.speaking = false;
    this.speechRun = 0;
    this.silenceRun = 0;
    this.preRoll = [];
    this.utteranceParts = [];
    this.utteranceSamples = 0;
    this.utteranceVoiced = 0;
  }

  createOutputStream() {
    if (!this.capturing || !this.ctx || !this.busGain) return null;
    const dest = this.ctx.createMediaStreamDestination();
    this.busGain.connect(dest);
    this.outDestinations.set(dest.stream, dest);
    return dest.stream;
  }

  releaseOutputStream(stream) {
    if (!stream) return;
    const dest = this.outDestinations.get(stream);
    if (dest) {
      try { this.busGain?.disconnect(dest); } catch { /* ignore */ }
      this.outDestinations.delete(stream);
    }
    try { stream.getAudioTracks?.().forEach((t) => t.stop()); } catch { /* ignore */ }
  }

  applyCrossfade() {
    if (!this.ctx || !this.rawGain || !this.voiceGain) return;
    if (this.ctx.state === "suspended") this.ctx.resume().catch(() => {});
    const toVoice = Boolean(this.enabled && this.voiceAudioReady);
    const rTarget = toVoice ? 0 : 1;
    const vTarget = toVoice ? 1 : 0;

    // Clear any Web Audio timeline events first (an active timeline suppresses .value writes),
    // then drive a smooth 60ms crossfade directly on gain.value. Avoids Blink AudioParam
    // same-timestamp/automation-cancellation quirks completely, especially on mobile WebViews.
    if (this._cfTimer) {
      window.clearInterval(this._cfTimer);
      this._cfTimer = null;
    }
    try {
      this.rawGain.gain.cancelScheduledValues(0);
      this.voiceGain.gain.cancelScheduledValues(0);
    } catch { /* ignore */ }

    const r0 = Number.isFinite(this.rawGain.gain.value) ? this.rawGain.gain.value : 1;
    const v0 = Number.isFinite(this.voiceGain.gain.value) ? this.voiceGain.gain.value : 0;
    const durationMs = 60;
    const startMs = performance.now();
    const applyStep = (k) => {
      try { this.rawGain.gain.value = r0 + (rTarget - r0) * k; } catch { /* ignore */ }
      try { this.voiceGain.gain.value = v0 + (vTarget - v0) * k; } catch { /* ignore */ }
    };
    applyStep(0);
    this._cfTimer = window.setInterval(() => {
      const k = Math.min(1, (performance.now() - startMs) / durationMs);
      applyStep(k);
      if (k >= 1) {
        window.clearInterval(this._cfTimer);
        this._cfTimer = null;
      }
    }, 10);
  }

  measureFrameLevel(int16) {
    let sumSq = 0;
    let peak = 0;
    for (let i = 0; i < int16.length; i++) {
      const s = int16[i] / 32768;
      sumSq += s * s;
      const a = s < 0 ? -s : s;
      if (a > peak) peak = a;
    }
    const rms = Math.sqrt(sumSq / Math.max(1, int16.length));
    let speechBandRatio = 0.5;
    if (this.analyser && this.ctx) {
      try {
        if (!this._freqBuf || this._freqBuf.length !== this.analyser.frequencyBinCount) {
          this._freqBuf = new Float32Array(this.analyser.frequencyBinCount);
        }
        this.analyser.getFloatFrequencyData(this._freqBuf);
        const binHz = this.ctx.sampleRate / this.analyser.fftSize;
        let totalE = 0;
        let bandE = 0;
        for (let i = 0; i < this._freqBuf.length; i++) {
          const lin = Math.pow(10, this._freqBuf[i] / 20);
          const e = lin * lin;
          totalE += e;
          const hz = i * binHz;
          if (hz >= 280 && hz <= 3500) bandE += e;
        }
        speechBandRatio = totalE > 0 ? bandE / totalE : 0;
      } catch { /* fallback ratio */ }
    }
    return { rms, peak, speechBandRatio };
  }

  isSpeechLevel({ rms, peak, speechBandRatio }) {
    if (!Number.isFinite(rms) || !Number.isFinite(peak)) return false;
    if (this.warmupFrames < 15) {
      this.warmupFrames += 1;
      this.noiseFloor = Math.min(0.028, this.noiseFloor * 0.85 + rms * 0.15);
      return false;
    }
    const threshold = Math.max(this.noiseFloor * 3.2, 0.013);
    const loud = rms > threshold && peak > threshold * 1.35 && speechBandRatio >= 0.28;
    if (!loud) {
      this.noiseFloor = Math.min(0.03, this.noiseFloor * 0.975 + rms * 0.025);
    }
    return loud;
  }

  concatParts(parts, total) {
    const out = new Int16Array(total);
    let off = 0;
    for (const p of parts) { out.set(p, off); off += p.length; }
    return out;
  }

  flushUtterance(forceDrop = false) {
    const parts = this.utteranceParts;
    const total = this.utteranceSamples;
    const voiced = this.utteranceVoiced;
    this.utteranceParts = [];
    this.utteranceSamples = 0;
    this.utteranceVoiced = 0;
    this.speaking = false;
    this.silenceRun = 0;
    this.speechRun = 0;

    if (forceDrop || !this.enabled || total < 1600 || voiced < 3) return; // <100ms or non-speech blip
    const segment = this.concatParts(parts, total);
    this.enqueueSegment(segment);
  }

  onWorkletFrame(buffer) {
    if (!this.capturing || !(buffer instanceof ArrayBuffer)) return;
    const frame = new Int16Array(buffer);
    if (frame.length !== WORKLET_FRAME_SAMPLES) return;
    this.stats.framesReceived += 1;

    if (!this.enabled) {
      // Keep pre-roll warm & track noise floor, but never queue network work.
      this.measureFrameLevel(frame);
      this.preRoll.push(frame);
      if (this.preRoll.length > this.preRollFrames) this.preRoll.shift();
      return;
    }

    const speech = this.isSpeechLevel(this.measureFrameLevel(frame));
    if (speech) this.stats.speechFrames += 1;

    if (!this.speaking) {
      if (speech) this.speechRun += 1;
      else this.speechRun = 0;
      this.preRoll.push(frame);
      if (this.preRoll.length > this.preRollFrames) this.preRoll.shift();

      if (this.speechRun >= 2) {
        // Speech onset — include pre-roll (already contains this frame).
        this.speaking = true;
        this.silenceRun = 0;
        this.utteranceParts = this.preRoll.slice();
        this.utteranceSamples = this.utteranceParts.reduce((a, p) => a + p.length, 0);
        this.utteranceVoiced = Math.max(2, this.speechRun);
        this.speechRun = 0;
      }
      return;
    }

    this.utteranceParts.push(frame);
    this.utteranceSamples += frame.length;
    if (speech) {
      this.silenceRun = 0;
      this.utteranceVoiced += 1;
    } else {
      this.silenceRun += 1;
    }

    if (this.silenceRun >= this.hangoverFrames || this.utteranceSamples >= this.maxSegmentSamples) {
      this.flushUtterance(false);
    }
  }

  enqueueSegment(segment) {
    // Bounded unsent queue: if network/ElevenLabs cannot keep up, drop oldest unsent audio
    // so latency never snowballs into long multi-second backlogs.
    while (this.sendQueue.length >= 3) {
      this.sendQueue.shift();
      this.droppedSegments += 1;
    }
    this.sendQueue.push(segment);
    this.stats.segmentsEnqueued += 1;
    this.pumpQueue();
  }

  resetPipelineState() {
    this.epoch += 1;
    for (const ac of this.inFlight.values()) {
      try { ac.abort(); } catch { /* ignore */ }
    }
    this.inFlight.clear();
    this.inFlightCount = 0;
    this.sendQueue = [];
    this.readyMap.clear();
    this.nextSendSeq = 0;
    this.nextPlaySeq = 0;
    this.playheadTime = 0;
    this.consecutiveErrors = 0;
    for (const src of this.activeSources) {
      try { src.onended = null; src.stop(); src.disconnect(); } catch { /* ignore */ }
    }
    this.activeSources.clear();
  }

  pumpQueue() {
    if (!this.enabled || this.disposed) return;
    while (this.inFlightCount < this.maxInflight && this.sendQueue.length > 0 && this.enabled) {
      const segment = this.sendQueue.shift();
      const seq = this.nextSendSeq++;
      const epoch = this.epoch;
      const ac = new AbortController();
      this.inFlight.set(seq, ac);
      this.inFlightCount += 1;
      void this.runConversion(seq, segment, ac, epoch);
    }
  }

  async runConversion(seq, segment, ac, epoch) {
    let result = null;
    try {
      const body = segment.buffer.slice(segment.byteOffset, segment.byteOffset + segment.byteLength);
      const res = await fetch(
        `${this.ledgerUrl}/api/voice/convert-pcm?voice_id=${encodeURIComponent(this.voiceId)}`,
        {
          method: "POST",
          headers: this.authHeaders({ "Content-Type": "application/octet-stream" }),
          body,
          signal: ac.signal,
        }
      );

      if (res.status === 401) {
        if (epoch === this.epoch && this.enabled) {
          this.disableFromController("Access token rejected — voice changer stopped.", true);
        }
        return;
      }
      if (res.status === 403) {
        let data = {};
        try { data = await res.json(); } catch { /* ignore */ }
        if (epoch === this.epoch && this.enabled) {
          this.disableFromController(data.error || "Voice changer access is not available on your plan.", false);
        }
        return;
      }
      if (!res.ok) {
        let detail = "";
        try {
          const data = await res.json();
          detail = data.detail || data.error || "";
        } catch { /* ignore */ }
        throw new Error(detail || `Voice conversion failed (HTTP ${res.status}).`);
      }

      const contentType = (res.headers.get("Content-Type") || "").toLowerCase();
      if (contentType.includes("mpeg") || contentType.includes("mp3")) {
        const ab = await res.arrayBuffer();
        if (ab.byteLength >= 128) {
          const decoded = await this.ctx.decodeAudioData(ab.slice(0));
          if (decoded && decoded.length > 16) {
            result = { pcm: new Float32Array(decoded.getChannelData(0)), sampleRate: decoded.sampleRate };
          }
        }
      } else {
        // Raw PCM16 streaming — collect bytes with odd-byte carry alignment.
        const parts = [];
        let total = 0;
        let carry = null;
        if (res.body && typeof res.body.getReader === "function") {
          const reader = res.body.getReader();
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            if (!value || !value.byteLength) continue;
            let chunk = value;
            if (carry !== null) {
              const merged = new Uint8Array(1 + value.byteLength);
              merged[0] = carry;
              merged.set(value, 1);
              chunk = merged;
              carry = null;
            }
            if (chunk.byteLength % 2 !== 0) {
              carry = chunk[chunk.byteLength - 1];
              chunk = chunk.subarray(0, chunk.byteLength - 1);
            }
            if (chunk.byteLength) {
              parts.push(chunk);
              total += chunk.byteLength;
            }
          }
        } else {
          const ab = await res.arrayBuffer();
          parts.push(new Uint8Array(ab));
          total = ab.byteLength;
        }
        const evenTotal = total - (total % 2);
        if (evenTotal >= 64) {
          const all = new Uint8Array(evenTotal);
          let off = 0;
          for (const p of parts) {
            const take = Math.min(p.byteLength, evenTotal - off);
            if (take <= 0) break;
            all.set(p.subarray(0, take), off);
            off += take;
          }
          const aligned = new ArrayBuffer(evenTotal);
          new Uint8Array(aligned).set(all.subarray(0, evenTotal));
          const ints = new Int16Array(aligned);
          const floats = new Float32Array(ints.length);
          for (let i = 0; i < ints.length; i++) floats[i] = ints[i] / 32768;
          result = { pcm: floats, sampleRate: 16000 };
        }
      }

      if (epoch !== this.epoch || !this.enabled) return;
      this.consecutiveErrors = 0;
    } catch (err) {
      if (epoch !== this.epoch || !this.enabled) return;
      if (ac.signal.aborted || err?.name === "AbortError") return;
      this.consecutiveErrors += 1;
      console.warn("ElevenLabs chunk failed:", err?.message || err);
      if (this.consecutiveErrors >= 4) {
        // Persistent failure — fall back to natural voice cleanly without dropping call.
        this.disableFromController("ElevenLabs voice is unreachable — switched back to your natural voice.", false);
        return;
      }
    } finally {
      if (epoch === this.epoch) {
        this.inFlight.delete(seq);
        this.inFlightCount = Math.max(0, this.inFlightCount - 1);
        // Always resolve this seq slot so ordered playback never deadlocks.
        this.readyMap.set(seq, result || { pcm: null, sampleRate: SR });
        this.drainReady();
        this.pumpQueue();
      }
    }
  }

  applySoftEdges(floats, sampleRate) {
    const fade = Math.min(Math.floor(sampleRate * 0.008), Math.floor(floats.length / 4));
    for (let i = 0; i < fade; i++) {
      const k = i / Math.max(1, fade);
      floats[i] *= k;
      floats[floats.length - 1 - i] *= k;
    }
  }

  drainReady() {
    if (!this.ctx || !this.voiceGain) return;
    while (this.readyMap.has(this.nextPlaySeq)) {
      const item = this.readyMap.get(this.nextPlaySeq);
      this.readyMap.delete(this.nextPlaySeq);
      this.nextPlaySeq += 1;
      if (!item || !item.pcm || item.pcm.length < 32) continue;
      this.scheduleVoiceBuffer(item.pcm, item.sampleRate || SR);
    }
  }

  scheduleVoiceBuffer(floats, sampleRate) {
    if (!this.ctx || !this.voiceGain || !this.enabled) return;
    try {
      if (this.ctx.state === "suspended") this.ctx.resume().catch(() => {});
      this.applySoftEdges(floats, sampleRate);
      const buf = this.ctx.createBuffer(1, floats.length, sampleRate);
      buf.getChannelData(0).set(floats);

      const now = this.ctx.currentTime;
      // Keep playhead bounded — if network stall pushed us too far behind, snap forward.
      if (this.playheadTime < now + 0.03 || this.playheadTime - now > this.maxBufferSec) {
        if (this.playheadTime - now > this.maxBufferSec) {
          // Trim future unstarted scheduled sources to recover immediately.
          for (const s of this.activeSources) {
            try { s.stop(now + 0.01); } catch { /* ignore */ }
          }
        }
        this.playheadTime = now + 0.04;
      }
      const t = this.playheadTime;
      const src = this.ctx.createBufferSource();
      src.buffer = buf;
      src.connect(this.voiceGain);
      src.start(t);
      this.playheadTime = t + buf.duration;
      this.activeSources.add(src);
      src.onended = () => {
        this.activeSources.delete(src);
        try { src.disconnect(); } catch { /* ignore */ }
      };

      if (!this.voiceAudioReady) {
        this.voiceAudioReady = true;
        this.applyCrossfade();
        this.emit("active", "Live ElevenLabs voice — speak in short phrases");
      }
    } catch { /* ignore */ }
  }

  disableFromController(reason, authRejected = false) {
    this.enabled = false;
    this.voiceAudioReady = false;
    this.resetPipelineState();
    this.resetVadState();
    this.applyCrossfade();
    if (authRejected) this.emit("auth_rejected", reason);
    else this.emit("auto_off", reason);
  }

  async enable(voiceId) {
    this.enabled = false;
    this.voiceAudioReady = false;
    this.disposed = false;
    this.resetPipelineState();
    this.applyCrossfade();
    this.emit("connecting", "Starting ElevenLabs voice...");

    try {
      await this.startCapture();
    } catch (e) {
      const reason = e?.name === "NotAllowedError"
        ? "Microphone permission is required for the voice changer."
        : (e?.message || "Could not open microphone for voice changer.");
      this.emit("error", reason);
      return { ok: false, reason };
    }

    let targetVoice = voiceId || this.voiceId;
    if (!targetVoice) {
      try {
        const data = await this.fetchVoices();
        targetVoice = data.voices?.[0]?.voice_id || "";
      } catch (e) {
        const reason = e?.message || "Could not load ElevenLabs voices.";
        this.emit("error", reason);
        return { ok: false, reason };
      }
    }
    if (!targetVoice) {
      const reason = "No ElevenLabs voices found on this account.";
      this.emit("error", reason);
      return { ok: false, reason };
    }

    this.voiceId = targetVoice;
    this.enabled = true;
    this.voiceAudioReady = false;
    this.noiseFloor = 0.01;
    this.warmupFrames = 0;
    this.resetVadState();
    this.applyCrossfade(); // raw mic live immediately until first converted segment is ready
    this.emit("active", "Voice on — warming up on first phrase (short sentences work best)");
    return { ok: true };
  }

  // Switch to raw mic immediately and stop spending ElevenLabs credits.
  setBypass() {
    this.enabled = false;
    this.voiceAudioReady = false;
    this.resetPipelineState();
    this.resetVadState();
    this.applyCrossfade();
    this.emit("off", "Raw voice active");
  }

  async setVoice(voiceId) {
    if (!voiceId) return;
    if (voiceId === this.voiceId && this.enabled) return;
    this.voiceId = voiceId;
    if (!this.enabled) return;
    // Crossfade to raw mic while in-flight old-voice requests are cancelled.
    this.voiceAudioReady = false;
    this.resetPipelineState();
    this.resetVadState();
    this.applyCrossfade();
    this.emit("active", "Voice switched — next phrase uses new voice");
  }

  stopCapture() {
    this.enabled = false;
    this.voiceAudioReady = false;
    if (this._cfTimer) {
      window.clearInterval(this._cfTimer);
      this._cfTimer = null;
    }
    this.resetPipelineState();
    this.resetVadState();
    if (this.pumpTimer) {
      window.clearInterval(this.pumpTimer);
      this.pumpTimer = null;
    }
    try { this.worklet?.port?.close?.(); } catch { /* ignore */ }
    try { this.worklet?.disconnect(); } catch { /* ignore */ }
    try { this.workletZero?.disconnect(); } catch { /* ignore */ }
    try { this.analyser?.disconnect(); } catch { /* ignore */ }
    try { this.analyserZero?.disconnect(); } catch { /* ignore */ }
    try { this.micSource?.disconnect(); } catch { /* ignore */ }
    try { this.micGain?.disconnect(); } catch { /* ignore */ }
    for (const [stream, dest] of this.outDestinations.entries()) {
      try { this.busGain?.disconnect(dest); } catch { /* ignore */ }
      try { stream.getAudioTracks?.().forEach((t) => t.stop()); } catch { /* ignore */ }
    }
    this.outDestinations.clear();
    if (this.micStream) {
      try { this.micStream.getTracks().forEach((t) => t.stop()); } catch { /* ignore */ }
    }
    if (this.ctx) {
      try { void this.ctx.close().catch(() => {}); } catch { /* ignore */ }
    }
    this.ctx = null;
    this.micStream = null;
    this.capturing = false;
    this.emit("off", "");
  }

  dispose() {
    this.disposed = true;
    this.stopCapture();
  }
}
