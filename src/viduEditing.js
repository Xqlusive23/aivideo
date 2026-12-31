// Vidu S2-Editing browser client.
//
// Flow (per Vidu's Node quickstart):
//   1. POST /api/vidu/editing/lives on our ledger backend -> live + rtc + render_uid
//      (the Vidu API key stays server-side).
//   2. Open the /api/vidu/ws/live control WebSocket -> backend proxies it to Vidu
//      and sends the conn_init signal. We wait for the `on_live` event.
//   3. Load the AliRTC Web SDK, join the channel with the returned credentials,
//      publish camera + mic, subscribe to render_uid's camera stream (the edited
//      output) and bind it to the output <video>.
//   4. switch_prompt to change reference image / scenario mid-stream.
//   5. Hang up: send hangup, close WS, leave the RTC channel.

const ALIRTC_SDK_SRC =
  "https://g.alicdn.com/apsara-media-box/imp-web-rtc/7.1.9/aliyun-rtc-sdk.js";

export const VIDU_EDITING_TYPES = [
  { id: "style_transfer", label: "Style transfer" },
  { id: "virtual_tryon", label: "Virtual try-on" },
  { id: "subject_replacement", label: "Subject replacement" },
  { id: "background_replacement", label: "Background replacement" },
];

let sdkPromise = null;

export function loadAliRtcSdk() {
  if (typeof window === "undefined") {
    return Promise.reject(new Error("AliRTC requires a browser environment."));
  }
  if (window.AliRtcEngine?.getInstance) return Promise.resolve(window.AliRtcEngine);
  if (sdkPromise) return sdkPromise;

  sdkPromise = new Promise((resolve, reject) => {
    const finish = () => {
      if (window.AliRtcEngine?.getInstance) resolve(window.AliRtcEngine);
      else reject(new Error("AliRTC SDK loaded but AliRtcEngine is missing."));
    };
    const existing = document.querySelector("script[data-inspiretech-alirtc]");
    if (existing) {
      if (window.AliRtcEngine?.getInstance) return finish();
      existing.addEventListener("load", finish, { once: true });
      existing.addEventListener(
        "error",
        () => reject(new Error("Failed to load the AliRTC Web SDK.")),
        { once: true }
      );
      return;
    }
    const script = document.createElement("script");
    script.src = ALIRTC_SDK_SRC;
    script.async = true;
    script.dataset.inspiretechAlirtc = "1";
    script.onload = finish;
    script.onerror = () =>
      reject(
        new Error(
          "Failed to load the AliRTC Web SDK from g.alicdn.com. Check the network/CDN access."
        )
      );
    document.head.appendChild(script);
  }).catch((err) => {
    sdkPromise = null;
    throw err;
  });

  return sdkPromise;
}

function installCustomAudioCapture(audioStream) {
  if (!audioStream || typeof navigator === "undefined" || !navigator.mediaDevices) return () => {};
  const md = navigator.mediaDevices;
  const origGum = md.getUserMedia;
  const wrapped = async (constraints) => {
    if (constraints && constraints.audio) {
      const aTracks = audioStream.getAudioTracks().filter((t) => t.readyState === "live");
      if (constraints.video) {
        const vs = await origGum.call(md, { video: constraints.video });
        return new MediaStream([...vs.getVideoTracks(), ...aTracks]);
      }
      return new MediaStream([...aTracks]);
    }
    return origGum.call(md, constraints);
  };
  md.getUserMedia = wrapped;
  return () => {
    try { if (md.getUserMedia === wrapped) md.getUserMedia = origGum; } catch { /* ignore */ }
  };
}

function buildWsUrl(ledgerUrl, liveId, token) {
  const url = new URL(ledgerUrl);
  const protocol = url.protocol === "https:" ? "wss:" : "ws:";
  return `${protocol}//${url.host}/api/vidu/ws/live?live_id=${encodeURIComponent(
    liveId
  )}&token=${encodeURIComponent(token)}`;
}

async function createViduSession({ ledgerUrl, authHeaders, imageUrl, editingType }) {
  const res = await fetch(`${ledgerUrl}/api/vidu/editing/lives`, {
    method: "POST",
    headers: { ...(authHeaders?.() || {}), "Content-Type": "application/json" },
    body: JSON.stringify({ image_url: imageUrl, editing_type: editingType }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `Could not create a Vidu session (HTTP ${res.status}).`);
  }
  if (!data?.live?.id || !data?.rtc?.token || !data?.render_uid) {
    throw new Error("Vidu session response is incomplete.");
  }
  return data;
}

export class ViduEditingController {
  constructor({
    ledgerUrl,
    token,
    creation,
    deviceId,
    videoWidth,
    videoHeight,
    audioEnabled = true,
    audioDeviceId,
    audioStream,
    localVideo,
    outputVideo,
    onEvent,
    onLive,
    onSubscribed,
    onLocalPreview,
  }) {
    this.ledgerUrl = ledgerUrl;
    this.token = token;
    this.creation = creation;
    this.liveId = creation.live.id;
    this.renderUid = creation.render_uid;
    this.deviceId = deviceId || null;
    this.videoWidth = Number(videoWidth) || 0;
    this.videoHeight = Number(videoHeight) || 0;
    this.cameraConfigTimer = null;
    this.audioEnabled = audioEnabled !== false;
    this.audioDeviceId = audioDeviceId || null;
    this.customAudioStream = audioStream || null;
    this.localVideo = localVideo || null;
    this.outputVideo = outputVideo || null;
    this.onEvent = onEvent || (() => {});
    this.onLive = onLive || (() => {});
    this.onSubscribed = onSubscribed || (() => {});
    this.onLocalPreview = onLocalPreview || (() => {});
    this.socket = null;
    this.engine = null;
    this.ended = false;
    this.controlReady = false;
    this.mediaReady = false;
    this._resolveControl = null;
    this._rejectControl = null;
    this._controlPromise = new Promise((resolve, reject) => {
      this._resolveControl = resolve;
      this._rejectControl = reject;
    });
    // Avoid unhandled rejection if the caller stops before awaiting.
    this._controlPromise.catch(() => {});
  }

  get controlReadyPromise() {
    return this._controlPromise;
  }

  connectControl() {
    const socket = new WebSocket(buildWsUrl(this.ledgerUrl, this.liveId, this.token));
    this.socket = socket;
    this.controlTimer = setTimeout(
      () => this._failControl(new Error("Vidu control initialization timed out.")),
      125000
    );
    socket.addEventListener("message", (event) => {
      if (this.ended) return;
      let envelope;
      try {
        envelope = JSON.parse(event.data);
      } catch {
        return;
      }
      this.onEvent(envelope);
      const type = envelope.event;
      if (type === "on_live") {
        clearTimeout(this.controlTimer);
        this.controlReady = true;
        this.onLive({ liveId: this.liveId, renderUid: this.renderUid });
        this._resolveControl(this);
      } else if (type === "not_ready") {
        this.onEvent({ event: "status", message: "Vidu renderer warming up…" });
      } else if (type === "fatal") {
        this._failControl(new Error(envelope.message || "Vidu session failed."));
      } else if (type === "server_hangup") {
        this._failControl(new Error(`Vidu session ended: ${envelope.reason || "unknown"}`));
      } else if (type === "remote_closed") {
        this._failControl(new Error("Vidu control connection closed."));
      } else if (type === "action_error") {
        this.onEvent({ event: "action_error", message: envelope.message });
      } else if (type === "switch_error") {
        const ack = envelope.ack || {};
        this.onEvent({
          event: "switch_error",
          message: `${ack.error_code || "switch_prompt"}${ack.error_msg ? `: ${ack.error_msg}` : ""}`,
        });
      }
    });
    socket.addEventListener("close", () => {
      if (this.ended) return;
      this._failControl(new Error("Vidu control connection closed."));
      this.ended = true;
      this._cleanupMedia();
    });
    socket.addEventListener("error", () => {
      if (this.ended) return;
      this._failControl(new Error("Vidu control connection error."));
    });
    return this._controlPromise;
  }

  _failControl(error) {
    if (this.controlReady) return;
    this.controlReady = false;
    clearTimeout(this.controlTimer);
    this.onEvent({ event: "fatal", message: error.message });
    try {
      this._rejectControl?.(error);
    } catch {
      /* ignore */
    }
  }

  async joinRtc() {
    const Engine = await loadAliRtcSdk();
    if (this.ended) throw new Error("Vidu session was stopped.");
    const support = await Engine.isSupported();
    if (!support?.support) {
      throw new Error("This browser does not support AliRTC WebRTC.");
    }
    if (this.ended) throw new Error("Vidu session was stopped.");

    const engine = Engine.getInstance();
    this.engine = engine;
    this._bindRtcEvents();

    await engine.setChannelProfile("communication");
    await engine.setAudioOnlyMode(false);
    await engine.setDefaultSubscribeAllRemoteAudioStreams(true);
    await engine.setDefaultSubscribeAllRemoteVideoStreams(true);
    if (this.ended) throw new Error("Vidu session was stopped.");

    const portraitCapture = this.videoWidth > 0 && this.videoHeight > 0;
    // For portrait mode we do NOT register a width/height profile with AliRTC
    // (its profile path forces landscape encode dims). Only preselect the device
    // here; after join we publish our own verified portrait track directly.
    const cameraConfig = portraitCapture
      ? (this.deviceId ? { deviceId: this.deviceId } : { cameraDirection: 1 })
      : this.deviceId
      ? { deviceId: this.deviceId }
      : null;

    if (cameraConfig) {
      try {
        await engine.setCameraCapturerConfiguration(cameraConfig);
      } catch (err) {
        this.onEvent({
          event: "local_preview_warning",
          message: `Could not preselect camera: ${err?.message || String(err)}`,
        });
      }
    }

    // Mic capture is decided during joinChannel's startDefaultDevices(), so the
    // publish flag + device constraints must be set before we join. Setting the
    // flag false here prevents AliRTC from opening the mic at all (mobile users
    // can run video-only). Leave it true otherwise so the normal join flow opens
    // and publishes the mic exactly once.
    const wantAudio = this.customAudioStream ? true : this.audioEnabled;
    const rtc = this.creation.rtc;
    const restoreAudioGum = installCustomAudioCapture(this.customAudioStream);
    try {
      try {
        await engine.publishLocalAudioStream(wantAudio);
      } catch (err) {
        this.onEvent({
          event: "audio_device_warning",
          message: `Could not set microphone state: ${err?.message || String(err)}`,
        });
      }
      if (wantAudio && this.audioDeviceId && !this.customAudioStream) {
        try {
          await engine.setAudioConstraints({
            deviceId: this.audioDeviceId,
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
          });
        } catch (err) {
          this.onEvent({
            event: "audio_device_warning",
            message: `Could not preselect microphone: ${err?.message || String(err)}`,
          });
        }
      }

      await engine.joinChannel(rtc.token, rtc.user_id);
      if (this.ended) throw new Error("Vidu session was stopped.");

      await engine.publishLocalVideoStream(true);
      if (wantAudio) {
        await engine.publishLocalAudioStream(true);
      }
    } finally {
      restoreAudioGum();
    }
    if (portraitCapture) {
      await this._publishPortraitCamera(this.videoWidth, this.videoHeight);
    }
    this.mediaReady = true;
    this.onEvent({
      event: "rtc_joined",
      user_id: rtc.user_id,
      channel_id: rtc.channel_id,
      audio: this.audioEnabled,
    });

    // NOTE: We intentionally do NOT call engine.setLocalViewConfig()/startPreview()
    // on the studio's local preview <video>. AliRTC manages its own capture for
    // publishing; hijacking the preview element made the webcam feed go black and
    // forced us to stop the page's getUserMedia stream mid-session. Leaving the
    // page's own camera stream attached keeps the local preview alive.
    return this;
  }

  _bindRtcEvents() {
    const engine = this.engine;
    if (!engine) return;
    const on = (name, callback) => {
      try {
        engine.on(name, (...args) => {
          if (this.ended) return;
          callback(...args);
        });
      } catch {
        /* ignore unsupported event */
      }
    };

    const subscribe = (userId, oldState, newState, streamType) => {
      this.onEvent({
        event: "rtc_subscription",
        user_id: userId,
        old_state: oldState,
        state: newState,
        stream_type: streamType,
      });
      if (userId !== this.renderUid || streamType !== 1) return;
      if (newState === 3 && this.outputVideo) {
        engine.setRemoteViewConfig(this.outputVideo, userId, streamType);
        this.outputVideo.play?.().catch(() => {});
        this.onSubscribed({ userId, renderUid: this.renderUid });
      }
    };
    on("videoSubscribeStateChanged", (userId, oldState, newState) =>
      subscribe(userId, oldState, newState, 1)
    );
    on("screenShareSubscribeStateChanged", (userId, oldState, newState) =>
      subscribe(userId, oldState, newState, 2)
    );
    on("remoteUserOnLineNotify", (userId) =>
      this.onEvent({ event: "rtc_remote_online", user_id: userId })
    );
    on("remoteUserOffLineNotify", (userId) =>
      this.onEvent({ event: "rtc_remote_offline", user_id: userId })
    );
    on("occurError", (error, detail) => {
      const message =
        (error && (error.message || error.reason)) ||
        (typeof detail === "string" ? detail : "") ||
        "AliRTC error";
      this.onEvent({
        event: "rtc_error",
        code: error?.code ?? error?.errorCode ?? null,
        message: String(message),
      });
    });
    on("localDeviceException", (deviceType, reason, ...rest) => {
      this.onEvent({
        event: "rtc_device_error",
        device_type: deviceType,
        message: [reason, ...rest].filter(Boolean).join(" ") || "Local device error",
      });
    });
    on("bye", (code) => {
      this.onEvent({ event: "rtc_bye", code });
      this.ended = true;
      this._cleanupMedia();
    });
    on("authInfoWillExpire", () => this.onEvent({ event: "rtc_credentials_expiring" }));
    on("authInfoExpired", () => {
      this.onEvent({ event: "rtc_credentials_expired" });
      this.ended = true;
      this._cleanupMedia();
    });
  }

  async _publishPortraitCamera(targetWidth, targetHeight) {
    const engine = this.engine;
    if (!engine || this.ended) return;

    // Release AliRTC's own camera capture first so Android/iOS never sees two
    // simultaneous getUserMedia opens of the same physical camera.
    try { await engine.enableLocalVideo?.(false); } catch { /* ignore */ }
    try { await engine.publishLocalVideoStream(false); } catch { /* ignore */ }

    const deviceId = this.deviceId || undefined;
    const baseVideo = {
      width: { ideal: targetWidth },
      height: { ideal: targetHeight },
      aspectRatio: { ideal: 9 / 16 },
      frameRate: { ideal: 24, max: 24 },
    };
    const devicePart = () => (deviceId ? { deviceId: { exact: deviceId } } : { facingMode: "user" });
    const attempts = [
      { ...baseVideo, ...devicePart() },
      { width: { exact: targetWidth }, height: { exact: targetHeight }, ...devicePart() },
      { width: { exact: 540 }, height: { exact: 960 }, ...devicePart() },
      { width: { exact: 720 }, height: { exact: 1280 }, ...devicePart() },
      { width: { exact: 480 }, height: { exact: 854 }, ...devicePart() },
      { width: { ideal: targetWidth }, height: { ideal: targetHeight }, ...devicePart() },
    ];

    let chosenTrack = null;
    for (const video of attempts) {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ video, audio: false });
        const track = stream.getVideoTracks()[0];
        if (!track) {
          stream.getTracks().forEach((t) => t.stop());
          continue;
        }
        const settings = track.getSettings?.() || {};
        if (settings.width && settings.height && settings.width < settings.height) {
          chosenTrack = track; // verified portrait track — extra video tracks in stream unused
          break;
        }
        stream.getTracks().forEach((t) => t.stop());
      } catch {
        // Try next portrait constraint set (fallback without deviceId next).
      }
    }

    // If exact deviceId failed on portrait candidates, try default camera with ideals.
    if (!chosenTrack) {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: { ...baseVideo, facingMode: "user" },
          audio: false,
        });
        const track = stream.getVideoTracks()[0];
        const settings = track?.getSettings?.() || {};
        if (track && (!settings.width || !settings.height || settings.width < settings.height)) {
          chosenTrack = track;
        } else {
          stream.getTracks().forEach((t) => t.stop());
        }
      } catch { /* ignore */ }
    }

    if (!chosenTrack || this.ended) {
      try { chosenTrack?.stop(); } catch { /* ignore */ }
      // Restore AliRTC camera if our custom capture failed so video is never dead.
      try { await engine.enableLocalVideo?.(true); await engine.publishLocalVideoStream(true); } catch { /* ignore */ }
      return;
    }

    const oldCustom = this.customInputTrack;
    this.customInputTrack = chosenTrack;
    if (oldCustom && oldCustom !== chosenTrack) {
      try { oldCustom.stop(); } catch { /* ignore */ }
    }

    // Publish our verified portrait MediaStreamTrack directly via AliRTC's custom
    // track switch path (bypasses AliRTC's landscape profile encode map).
    await engine.switchCamera(deviceId || undefined, chosenTrack);
    if (this.ended) {
      try { chosenTrack.stop(); } catch { /* ignore */ }
      return;
    }
    await engine.publishLocalVideoStream(true);
    const s = chosenTrack.getSettings?.() || {};
    console.info("[vidu] published portrait custom track:", s.width, s.height);
  }

  switchPrompt({ imageUrl, editingType } = {}) {
    if (this.ended || this.socket?.readyState !== WebSocket.OPEN) {
      throw new Error("Vidu session is not connected.");
    }
    if (!this.controlReady) {
      throw new Error("Vidu session is still starting.");
    }
    const message = { action: "switch_prompt" };
    if (imageUrl) message.image_url = imageUrl;
    if (editingType) message.editing_type = editingType;
    if (!message.image_url && !message.editing_type) {
      throw new Error("Choose a new reference image or scenario first.");
    }
    this.socket.send(JSON.stringify(message));
  }

  async hangup() {
    if (this.ended) return;
    this.ended = true;
    clearTimeout(this.controlTimer);
    try {
      if (this.socket?.readyState === WebSocket.OPEN) {
        this.socket.send(JSON.stringify({ action: "hangup" }));
      }
    } catch {
      /* ignore */
    }
    try {
      this.socket?.close();
    } catch {
      /* ignore */
    }
    this.socket = null;
    await this._cleanupMedia();
  }

  async _cleanupMedia() {
    clearTimeout(this.cameraConfigTimer);
    this.cameraConfigTimer = null;
    const engine = this.engine;
    this.engine = null;
    if (engine) {
      for (const method of ["stopPreview", "leaveChannel", "destroy"]) {
        try {
          await engine[method]?.();
        } catch {
          /* ignore */
        }
      }
    }
    if (this.customInputTrack) {
      try { this.customInputTrack.stop(); } catch { /* ignore */ }
      this.customInputTrack = null;
    }
  }
}

export async function startViduEditing({
  ledgerUrl,
  token,
  authHeaders,
  imageUrl,
  editingType,
  deviceId,
  videoWidth,
  videoHeight,
  audioEnabled = true,
  audioDeviceId,
  audioStream,
  localVideo,
  outputVideo,
  onEvent,
  onLive,
  onSubscribed,
  onLocalPreview,
}) {
  // Warm the AliRTC SDK from the CDN in parallel with session creation and the
  // Vidu control handshake, so the script is already cached when we join RTC.
  loadAliRtcSdk().catch(() => {});
  const creation = await createViduSession({ ledgerUrl, authHeaders, imageUrl, editingType });
  const controller = new ViduEditingController({
    ledgerUrl,
    token,
    creation,
    deviceId,
    videoWidth,
    videoHeight,
    audioEnabled,
    audioDeviceId,
    audioStream,
    localVideo,
    outputVideo,
    onEvent,
    onLive,
    onSubscribed,
    onLocalPreview,
  });
  controller.connectControl();
  await controller.controlReadyPromise;
  await controller.joinRtc();
  return controller;
}

export async function fileToViduDataUri(file) {
  if (!file) throw new Error("Choose a reference image first.");
  if (!String(file.type || "").startsWith("image/")) {
    throw new Error("The reference must be an image.");
  }
  if (file.size > 4 * 1024 * 1024) {
    throw new Error("Reference image is too large — keep it under 4 MB.");
  }
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(new Error("Could not read the reference image."));
    reader.readAsDataURL(file);
  });
}
