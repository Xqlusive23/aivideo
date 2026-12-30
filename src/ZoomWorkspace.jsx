import React, { useEffect, useRef, useState } from "react";
import { LEDGER_URL, normalizeAccessToken, getClientPlatform } from "./ledgerClient.js";

async function zoomApi(path, { token, method = "GET", body } = {}) {
  const res = await fetch(`${LEDGER_URL}${path}`, {
    method,
    headers: {
      "Content-Type": "application/json",
      "X-Access-Token": normalizeAccessToken(token || ""),
      "X-Client-Platform": getClientPlatform(),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Zoom request failed (HTTP ${res.status}).`);
  return data;
}

function pageUrl(name) {
  return new URL(name, window.location.href.split("#")[0]).href;
}

export default function ZoomWorkspace({ accessToken, isRunning, selectedFile, imagePreview, onStartTransformation, getOutputVideoElement, onBack }) {
  const [config, setConfig] = useState(null);
  const [tab, setTab] = useState("meetings"); // "meetings" | "stream"
  const [meetings, setMeetings] = useState([]);
  const [meetingsBusy, setMeetingsBusy] = useState(false);

  const [meetingNumber, setMeetingNumber] = useState("");
  const [passcode, setPasscode] = useState("");
  const [userName, setUserName] = useState("InspireTech User");

  const [topic, setTopic] = useState("inspiretech-live");
  const [streamPasscode, setStreamPasscode] = useState("");
  const [streamRole, setStreamRole] = useState(1);

  const [session, setSession] = useState(null); // { mode: "meeting" | "video", ...config }
  const [sessionStatus, setSessionStatus] = useState(""); // "", "joining", "joined", "error", "left"
  const [statusMessage, setStatusMessage] = useState("");
  const [error, setError] = useState("");
  const [micOn, setMicOn] = useState(false);

  const iframeRef = useRef(null);
  const iframeReadyRef = useRef(false);
  const frameTimerRef = useRef(null);
  const activeSessionRef = useRef(null);
  activeSessionRef.current = session;

  const postToFrame = (msg, transfer = []) => {
    const win = iframeRef.current?.contentWindow;
    if (!win || !iframeReadyRef.current) return false;
    try {
      if (transfer.length) win.postMessage({ source: "inspiretech-zoom-host", ...msg }, window.location.origin, transfer);
      else win.postMessage({ source: "inspiretech-zoom-host", ...msg }, window.location.origin);
      return true;
    } catch {
      return false;
    }
  };

  const stopFrameLoop = () => {
    if (frameTimerRef.current) {
      window.clearInterval(frameTimerRef.current);
      frameTimerRef.current = null;
    }
  };

  const startFrameLoop = () => {
    stopFrameLoop();
    let lastPush = 0;
    frameTimerRef.current = window.setInterval(() => {
      const now = performance.now();
      if (now - lastPush < 66) return; // ~15 fps cap
      const video = getOutputVideoElement?.();
      if (!video || video.readyState < 2 || !video.videoWidth) return;
      lastPush = now;
      try {
        if (typeof VideoFrame === "function") {
          const frame = new VideoFrame(video);
          postToFrame({ type: "character_frame", frame }, [frame]);
        } else {
          // Fallback for browsers without VideoFrame
          const canvas = document.createElement("canvas");
          canvas.width = video.videoWidth;
          canvas.height = video.videoHeight;
          canvas.getContext("2d")?.drawImage(video, 0, 0);
          createImageBitmap(canvas).then((bmp) => {
            postToFrame({ type: "character_frame", bitmap: bmp }, [bmp]);
          }).catch(() => {});
        }
      } catch { /* drop frame */ }
    }, 66);
  };

  useEffect(() => {
    void loadConfig();
    return () => {
      stopFrameLoop();
      postToFrame({ type: "leave" });
      postToFrame({ type: "stop" });
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const onMessage = (e) => {
      if (e.origin !== window.location.origin) return;
      const d = e.data || {};
      if (d.source !== "inspiretech-zoom-bridge") return;
      if (d.type === "ready") {
        iframeReadyRef.current = true;
        const s = activeSessionRef.current;
        if (s) postToFrame(s.mode === "meeting" ? { type: "join", ...s.params } : { type: "start", ...s.params });
        if (s?.mode === "video" && s.characterStream) startFrameLoop();
      } else if (d.type === "status") {
        setSessionStatus(d.status);
        if (d.message) setStatusMessage(d.message);
        if (d.status === "error" && d.message) setError(d.message);
        if (d.status === "left") {
          stopFrameLoop();
          setSession(null);
          iframeReadyRef.current = false;
        }
      } else if (d.type === "audio") {
        setMicOn(Boolean(d.enabled));
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const loadConfig = async () => {
    try {
      const data = await zoomApi("/api/zoom/config", { token: accessToken });
      setConfig(data);
      if (data.accountApiConfigured) void loadMeetings();
    } catch (e) {
      setError(e.message);
    }
  };

  const loadMeetings = async () => {
    setMeetingsBusy(true);
    setError("");
    try {
      const data = await zoomApi("/api/zoom/meetings", { token: accessToken });
      setMeetings(Array.isArray(data.meetings) ? data.meetings : []);
    } catch (e) {
      setError(e.message);
    } finally {
      setMeetingsBusy(false);
    }
  };

  const createMeeting = async () => {
    setMeetingsBusy(true);
    setError("");
    try {
      const data = await zoomApi("/api/zoom/meetings", {
        token: accessToken,
        method: "POST",
        body: { topic: `InspireTech Live — ${userName}` },
      });
      const m = data.meeting;
      if (m) {
        setMeetings((prev) => [m, ...prev]);
        void joinMeeting({ meetingNumber: m.meetingNumber, password: m.password, role: 1 });
      }
    } catch (e) {
      setError(e.message);
    } finally {
      setMeetingsBusy(false);
    }
  };

  const joinMeeting = async ({ meetingNumber: mn, password, role: r = 0 }) => {
    setError("");
    setStatusMessage("Authorizing Zoom Meeting SDK…");
    try {
      const num = String(mn || meetingNumber || "").replace(/\D/g, "");
      const pass = password !== undefined ? password : passcode;
      const data = await zoomApi("/api/zoom/meeting-signature", {
        token: accessToken,
        method: "POST",
        body: { meetingNumber: num, role: r },
      });
      iframeReadyRef.current = false;
      setSessionStatus("joining");
      setSession({
        mode: "meeting",
        params: {
          signature: data.signature,
          meetingNumber: data.meetingNumber,
          password: pass || "",
          userName: userName.trim() || "InspireTech User",
        },
      });
    } catch (e) {
      setError(e.message);
      setSessionStatus("error");
    }
  };

  const joinStream = async () => {
    setError("");
    setStatusMessage("Preparing live character stream…");
    try {
      if (!selectedFile && !isRunning) {
        setError("Select a character reference photo in Studio first so your character stream has a source.");
        return;
      }
      if (!isRunning) {
        await onStartTransformation?.();
      }
      // Wait briefly for live output video dimensions to be available
      const deadline = Date.now() + 15000;
      while (Date.now() < deadline) {
        const v = getOutputVideoElement?.();
        if (v && v.readyState >= 2 && v.videoWidth > 0) break;
        await new Promise((r) => setTimeout(r, 300));
      }
      const cleanTopic = topic.trim() || "inspiretech-live";
      const data = await zoomApi("/api/zoom/video-signature", {
        token: accessToken,
        method: "POST",
        body: { topic: cleanTopic, roleType: streamRole, userKey: (userName || "user").replace(/\s+/g, "-") },
      });
      iframeReadyRef.current = false;
      setMicOn(false);
      setSessionStatus("joining");
      setSession({
        mode: "video",
        characterStream: true,
        params: {
          topic: data.topic,
          signature: data.signature,
          userName: userName.trim() || "InspireTech User",
          password: streamPasscode || "",
        },
      });
    } catch (e) {
      setError(e.message);
      setSessionStatus("error");
    }
  };

  const leaveSession = () => {
    stopFrameLoop();
    postToFrame(session?.mode === "meeting" ? { type: "leave" } : { type: "stop" });
    setSession(null);
    iframeReadyRef.current = false;
    setSessionStatus("left");
    setMicOn(false);
  };

  const iframeSrc = session
    ? `${pageUrl(session.mode === "meeting" ? "zoom-meeting.html" : "zoom-video.html")}?origin=${encodeURIComponent(window.location.origin)}`
    : "";

  return (
    <div className="itc-zm-shell">
      <div className="itc-zm-topbar">
        <button type="button" className="itc-cw-icon-btn" onClick={onBack} aria-label="Back to calling apps">‹</button>
        <span className="itc-zm-logo">Z</span>
        <div className="itc-cw-topbar-title">
          <strong>Zoom</strong>
          <span className="itc-cw-status-sub">Official Zoom SDK · Meetings & custom character video</span>
        </div>
        <span className="itc-zm-sdk-tag">Native SDK</span>
      </div>

      <div className="itc-cw-segment" role="tablist" aria-label="Zoom mode">
        <button type="button" role="tab" aria-selected={tab === "meetings"} className={tab === "meetings" ? "is-active" : ""} onClick={() => { setTab("meetings"); setError(""); }}>
          Meetings
        </button>
        <button type="button" role="tab" aria-selected={tab === "stream"} className={tab === "stream" ? "is-active" : ""} onClick={() => { setTab("stream"); setError(""); }}>
          Character stream
        </button>
      </div>

      {tab === "meetings" ? (
        <div className="itc-zm-body" key="m">
          {config && !config.meetingConfigured && (
            <div className="itc-zm-setup-box">
              <strong>Connect Zoom Meeting SDK credentials</strong>
              <p>Add your Zoom Marketplace <b>Meeting SDK</b> app <code>Client ID</code> and <code>Client Secret</code> as backend env vars <code>ZOOM_SDK_KEY</code> and <code>ZOOM_SDK_SECRET</code>, then redeploy.</p>
            </div>
          )}

          {config?.accountApiConfigured && (
            <div className="itc-zm-section-card">
              <div className="itc-zm-row-between">
                <strong>Your Zoom meetings</strong>
                <div className="itc-zm-btn-group">
                  <button type="button" className="itc-cw-small-btn" disabled={meetingsBusy} onClick={() => void loadMeetings()}>{meetingsBusy ? "…" : "Refresh"}</button>
                  <button type="button" className="itc-cw-small-btn itc-zm-accent" disabled={meetingsBusy} onClick={() => void createMeeting()}>+ New meeting</button>
                </div>
              </div>
              {meetings.length === 0 && !meetingsBusy && <p className="itc-zm-muted">No scheduled meetings found on this account. Create one above — no link to send.</p>}
              <div className="itc-zm-list">
                {meetings.map((m) => (
                  <button key={m.id} type="button" className="itc-zm-meeting-item" onClick={() => void joinMeeting({ meetingNumber: m.meetingNumber, password: m.password, role: 0 })}>
                    <div>
                      <strong>{m.topic}</strong>
                      <span>{m.meetingNumber}{m.startTime ? ` · ${new Date(m.startTime).toLocaleString()}` : ""}</span>
                    </div>
                    <span className="itc-zm-join-pill">Join</span>
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className="itc-zm-section-card">
            <h4>Join a native Zoom meeting</h4>
            <p className="itc-zm-muted">Runs official Zoom Meeting SDK inside InspireTech — Zoom participants join normally, no link is sent to them.</p>
            <div className="itc-zm-grid2">
              <div>
                <label className="itc-cw-field-label">Meeting number</label>
                <input className="itc-cw-input" value={meetingNumber} onChange={(e) => setMeetingNumber(e.target.value)} placeholder="123 456 7890" inputMode="numeric" />
              </div>
              <div>
                <label className="itc-cw-field-label">Passcode</label>
                <input className="itc-cw-input" value={passcode} onChange={(e) => setPasscode(e.target.value)} placeholder="Optional" />
              </div>
            </div>
            <label className="itc-cw-field-label" style={{ marginTop: 10 }}>Display name</label>
            <input className="itc-cw-input" value={userName} onChange={(e) => setUserName(e.target.value)} placeholder="Your name" />

            <div className="itc-zm-info-tip">
              To put your transformed character in a native Zoom meeting, choose <b>InspireTech Camera</b> in Zoom's camera settings on PC (or desktop virtual camera).
            </div>

            <button
              type="button"
              className="itc-cw-primary-btn itc-zm-primary"
              disabled={!config?.meetingConfigured || !meetingNumber.trim()}
              onClick={() => void joinMeeting({ meetingNumber, password: passcode, role: 0 })}
            >
              Join native Zoom meeting
            </button>
          </div>
        </div>
      ) : (
        <div className="itc-zm-body" key="s">
          {config && !config.videoSdkConfigured && (
            <div className="itc-zm-setup-box">
              <strong>Connect Zoom Video SDK credentials</strong>
              <p>Add your <b>Video SDK</b> app credentials as <code>ZOOM_VIDEO_SDK_KEY</code> and <code>ZOOM_VIDEO_SDK_SECRET</code> in backend env vars. (Only Video SDK sessions support sending a custom character video stream via Zoom's official video processor.)</p>
            </div>
          )}

          <div className="itc-zm-section-card">
            <h4>Custom character video session</h4>
            <p className="itc-zm-muted">
              Uses Zoom's official <b>Video SDK custom video processor</b> to replace your camera feed with your live transformation. No invite link is sent — participants join the named Video SDK session from Zoom Video SDK apps.
            </p>

            <div className="itc-zm-preview-strip">
              {imagePreview && <img src={imagePreview} alt="Character reference" className="itc-zm-thumb" />}
              <div className="itc-cw-preview-meta">
                <strong>{isRunning ? "Live character is running" : selectedFile ? "Character reference ready" : "Pick a reference image"}</strong>
                <span>{isRunning ? "Your transformation feeds straight into Zoom video" : selectedFile ? "We will start your transformation before joining" : "Choose a photo in Studio first"}</span>
              </div>
            </div>

            <label className="itc-cw-field-label">Session name (topic)</label>
            <input className="itc-cw-input" value={topic} onChange={(e) => setTopic(e.target.value)} placeholder="inspiretech-live" />

            <div className="itc-zm-grid2" style={{ marginTop: 10 }}>
              <div>
                <label className="itc-cw-field-label">Session passcode (optional)</label>
                <input className="itc-cw-input" value={streamPasscode} onChange={(e) => setStreamPasscode(e.target.value)} placeholder="Max 10 chars" maxLength={10} />
              </div>
              <div>
                <label className="itc-cw-field-label">Join role</label>
                <select className="itc-cw-input" value={streamRole} onChange={(e) => setStreamRole(Number(e.target.value))}>
                  <option value={1}>Host (starts session)</option>
                  <option value={0}>Participant</option>
                </select>
              </div>
            </div>

            <label className="itc-cw-field-label" style={{ marginTop: 10 }}>Display name</label>
            <input className="itc-cw-input" value={userName} onChange={(e) => setUserName(e.target.value)} />

            <button
              type="button"
              className="itc-cw-primary-btn itc-zm-primary"
              disabled={!config?.videoSdkConfigured || sessionStatus === "joining"}
              onClick={() => void joinStream()}
            >
              {sessionStatus === "joining" ? "Starting character session…" : "Start & join with character video"}
            </button>
          </div>
        </div>
      )}

      {error && <div className="itc-call-share-error" style={{ margin: "0 14px 12px" }}>{error}</div>}
      {statusMessage && !session && !error && <div className="itc-zm-status-line">{statusMessage}</div>}

      {session && (
        <div className="itc-zm-session-overlay">
          <div className="itc-zm-session-bar">
            <div className="itc-zm-session-meta">
              <span className={`itc-cw-dot ${sessionStatus === "joined" ? "is-green" : sessionStatus === "error" ? "is-red" : "is-amber"}`} />
              <span>
                {sessionStatus === "joined"
                  ? session.mode === "meeting"
                    ? "In Zoom meeting"
                    : "Character stream live in Zoom"
                  : sessionStatus === "error"
                  ? "Zoom session error"
                  : "Connecting to Zoom…"}
              </span>
            </div>
            <div className="itc-zm-btn-group">
              {session.mode === "video" && (
                <button
                  type="button"
                  className={`itc-cw-small-btn${micOn ? " itc-zm-accent" : ""}`}
                  onClick={() => postToFrame({ type: "toggleAudio", enabled: !micOn })}
                >
                  {micOn ? "Mic on" : "Mic off"}
                </button>
              )}
              <button type="button" className="itc-cw-small-btn itc-zm-leave" onClick={leaveSession}>
                {sessionStatus === "error" ? "Close" : "Leave"}
              </button>
            </div>
          </div>
          {sessionStatus === "error" && error && (
            <div className="itc-zm-error-banner">{error}</div>
          )}
          <iframe
            ref={iframeRef}
            src={iframeSrc}
            title="Zoom native session"
            allow="camera; microphone; fullscreen; display-capture; autoplay; clipboard-write; speaker-selection; screen-wake-lock"
            style={{ border: 0, width: "100%", flex: 1, display: "block", minHeight: 0 }}
            onLoad={() => {
              iframeReadyRef.current = true;
              const s = activeSessionRef.current;
              if (s) postToFrame(s.mode === "meeting" ? { type: "join", ...s.params } : { type: "start", ...s.params });
              if (s?.mode === "video" && s.characterStream) startFrameLoop();
            }}
          />
        </div>
      )}
    </div>
  );
}

