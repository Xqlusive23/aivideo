import React, { useCallback, useEffect, useRef, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { CallLinkClient, fetchCallLinkInfo, joinCallLink } from "./callLink.js";
import { LogoLockup } from "./Logo.jsx";
import "./callLink.css";

export default function CallRoomPage() {
  const { roomId } = useParams();
  const clientRef = useRef(null);
  const remoteVideoRef = useRef(null);
  const localVideoRef = useRef(null);
  const [status, setStatus] = useState("Opening call link…");
  const [error, setError] = useState("");
  const [phase, setPhase] = useState("loading");
  const [transformActive, setTransformActive] = useState(false);
  const [label, setLabel] = useState("");
  const [micOn, setMicOn] = useState(true);
  const [camOn, setCamOn] = useState(true);
  const [facingMode, setFacingMode] = useState("user");
  const [ended, setEnded] = useState(false);

  const attachStream = useCallback((video, stream) => {
    if (!video || !stream) return;
    if (video.srcObject !== stream) {
      video.srcObject = stream;
      video.muted = video === localVideoRef.current;
      void video.play?.().catch(() => {});
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    let client = null;

    const start = async () => {
      try {
        await fetchCallLinkInfo(roomId);
        const joined = await joinCallLink(roomId);
        if (cancelled) return;
        setTransformActive(Boolean(joined.transformActive));
        setLabel(joined.label || "");
        setPhase("waiting");
        client = new CallLinkClient({
          roomId,
          role: "guest",
          token: joined.token,
          iceServers: joined.iceServers,
          onStatus: (text) => {
            if (!cancelled) setStatus(text);
          },
          onEvent: (event) => {
            if (cancelled) return;
            if (event.type === "transform-state" || event.type === "room-state") {
              setTransformActive(
                event.type === "transform-state"
                  ? Boolean(event.active)
                  : Boolean(event.room?.transformActive)
              );
            } else if (event.type === "hangup" || event.type === "room-ended") {
              setEnded(true);
              setPhase("ended");
            }
          },
          onRemoteStream: (stream) => {
            if (cancelled) return;
            setPhase("connected");
            attachStream(remoteVideoRef.current, stream);
          },
          onLocalStream: (stream) => {
            if (cancelled) return;
            attachStream(localVideoRef.current, stream);
          },
        });
        clientRef.current = client;
        client.connect();
      } catch (err) {
        if (cancelled) return;
        setError(err.message || "This call link is no longer available.");
        setStatus("Call unavailable");
        setPhase("error");
      }
    };

    void start();
    return () => {
      cancelled = true;
      client?.close({ notify: true });
      clientRef.current = null;
    };
  }, [roomId, attachStream]);

  const toggleMic = () => {
    const next = !micOn;
    setMicOn(next);
    clientRef.current?.setMicEnabled(next);
  };

  const toggleCam = () => {
    const next = !camOn;
    setCamOn(next);
    clientRef.current?.setCameraEnabled(next);
  };

  const flipCamera = async () => {
    const client = clientRef.current;
    if (!client || !client.localStream) return;
    const nextFacing = facingMode === "user" ? "environment" : "user";
    try {
      const replacement = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: nextFacing, width: { ideal: 640 }, height: { ideal: 480 } },
        audio: false,
      });
      const videoTrack = replacement.getVideoTracks()[0];
      const oldTrack = client.localStream.getVideoTracks()[0];
      const sender = client.pc?.getSenders().find((s) => s.track?.kind === "video");
      if (sender && videoTrack) {
        await sender.replaceTrack(videoTrack);
      }
      if (oldTrack) oldTrack.stop();
      client.localStream.removeTrack(oldTrack);
      if (videoTrack) client.localStream.addTrack(videoTrack);
      attachStream(localVideoRef.current, client.localStream);
      setFacingMode(nextFacing);
    } catch {
      /* keep current camera */
    }
  };

  const hangup = () => {
    clientRef.current?.close({ notify: true });
    setEnded(true);
    setPhase("ended");
  };

  return (
    <div className="itc-call-room">
      <video ref={remoteVideoRef} autoPlay playsInline className="itc-call-remote-video" />
      <div className="itc-call-vignette" />

      <header className="itc-call-topbar">
        <div className="itc-call-brand">
          <LogoLockup size="sm" />
        </div>
        <div className={`itc-call-status-pill${phase === "connected" ? " is-live" : ""}`}>
          <span className="itc-call-status-dot" />
          <span>{status}</span>
        </div>
      </header>

      {label && <div className="itc-call-label">{label}</div>}

      {phase === "loading" && (
        <div className="itc-call-center-card">
          <div className="itc-call-spinner" />
          <p>Joining the live transformation…</p>
        </div>
      )}

      {phase === "waiting" && (
        <div className="itc-call-center-card">
          <div className={`itc-call-avatar${transformActive ? " is-live" : ""}`}>
            {transformActive ? "✦" : "…"}
          </div>
          <h1>{transformActive ? "Host is live" : "Waiting for the host"}</h1>
          <p>
            {transformActive
              ? "Connecting the transformed video stream…"
              : "You'll see their live AI transformation as soon as they start it."}
          </p>
        </div>
      )}

      {phase === "error" && (
        <div className="itc-call-center-card">
          <h1>Call link unavailable</h1>
          <p>{error}</p>
          <Link to="/" className="itc-call-primary-btn">
            Go to InspireTech
          </Link>
        </div>
      )}

      {phase === "ended" && (
        <div className="itc-call-center-card">
          <h1>Call ended</h1>
          <p>{ended ? "You left the call." : "The host ended the call."}</p>
          <button type="button" className="itc-call-primary-btn" onClick={() => window.close?.()}>
            Close
          </button>
        </div>
      )}

      <div className="itc-call-self-view">
        <video ref={localVideoRef} autoPlay playsInline muted className="itc-call-self-video" />
        <span className="itc-call-self-tag">Your real camera</span>
      </div>

      {!ended && phase !== "error" && (
        <footer className="itc-call-controls">
          <button
            type="button"
            className={`itc-call-control-btn${micOn ? "" : " is-off"}`}
            onClick={toggleMic}
            aria-label={micOn ? "Mute microphone" : "Unmute microphone"}
            title={micOn ? "Mute" : "Unmute"}
          >
            {micOn ? "🎙" : "🔇"}
            <span>{micOn ? "Mic on" : "Muted"}</span>
          </button>
          <button
            type="button"
            className={`itc-call-control-btn${camOn ? "" : " is-off"}`}
            onClick={toggleCam}
            aria-label={camOn ? "Turn camera off" : "Turn camera on"}
            title={camOn ? "Camera off" : "Camera on"}
          >
            {camOn ? "📷" : "🚫"}
            <span>{camOn ? "Camera" : "Off"}</span>
          </button>
          <button
            type="button"
            className="itc-call-control-btn"
            onClick={flipCamera}
            aria-label="Flip camera"
            title="Flip camera"
          >
            <span aria-hidden="true">🔄</span>
            <span>Flip</span>
          </button>
          <button
            type="button"
            className="itc-call-control-btn is-danger"
            onClick={hangup}
            aria-label="Leave call"
            title="Leave call"
          >
            <span aria-hidden="true">📵</span>
            <span>Leave</span>
          </button>
        </footer>
      )}
    </div>
  );
}
