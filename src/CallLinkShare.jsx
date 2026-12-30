import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  createCallLink,
  CallLinkClient,
  endCallLink,
  buildCallShareMessage,
} from "./callLink.js";
import {
  copyText,
  getCallAppIconSrc,
  getCallingApps,
  getPreferredApps,
  openWithApp,
  pickContact,
  preloadCallAppIcons,
  savePreferredApps,
} from "./callApps.js";
import "./callLink.css";

const FALLBACK_APPS = [
  { packageName: "com.whatsapp", label: "WhatsApp", category: "calling" },
  { packageName: "org.telegram.messenger", label: "Telegram", category: "calling" },
  { packageName: "org.thoughtcrime.securesms", label: "Signal", category: "calling" },
  { packageName: "com.beint.zangi", label: "Zangi", category: "calling" },
  { packageName: "com.facebook.orca", label: "Messenger", category: "calling" },
  { packageName: "com.viber.voip", label: "Viber", category: "calling" },
  { packageName: "us.zoom.videomeetings", label: "Zoom", category: "calling" },
  { packageName: "com.google.android.apps.tachyon", label: "Google Meet", category: "calling" },
  { packageName: "com.discord", label: "Discord", category: "calling" },
];

export function CallAppIcon({
  app,
  packageName,
  icon,
  size = "md",
  preferBundled = false,
  className = "",
}) {
  const packageId = packageName || app?.packageName || "";
  const bundledSrc = getCallAppIconSrc(packageId);
  const rawIcon = icon || app?.icon || "";
  const nativeSrc = rawIcon
    ? String(rawIcon).startsWith("data:")
      ? String(rawIcon)
      : `data:image/png;base64,${rawIcon}`
    : "";
  const sources = (preferBundled ? [bundledSrc, nativeSrc] : [nativeSrc, bundledSrc]).filter(Boolean);
  const [failedSources, setFailedSources] = useState([]);
  const src = sources.find((source) => !failedSources.includes(source)) || "";
  const isNativeImage = Boolean(src && src === nativeSrc);

  return (
    <span
      className={`itc-call-app-icon-box is-${size}${isNativeImage ? " is-native" : ""}${src ? "" : " is-generic"}${className ? ` ${className}` : ""}`}
      aria-hidden="true"
    >
      {src ? (
        <img
          key={src}
          src={src}
          alt=""
          draggable={false}
          loading="eager"
          decoding="sync"
          onError={() => setFailedSources((current) => (current.includes(src) ? current : [...current, src]))}
        />
      ) : (
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6A19.79 19.79 0 0 1 2.12 4.18 2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72c.13.96.36 1.9.7 2.81a2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45c.91.34 1.85.57 2.81.7A2 2 0 0 1 22 16.92z" />
        </svg>
      )}
    </span>
  );
}

function digitsOnly(value) {
  return String(value || "").replace(/[^\d+]/g, "");
}

export default function CallLinkShare({
  open,
  onClose,
  accessToken,
  transformedStream,
  isRunning,
  sceneLabel = "",
  onActiveCallChange,
  mode = "quick",
  referenceSlots = [],
  selectedFile = null,
  onSelectReference,
  onUploadReference,
  onStartTransformation,
  startDisabled = false,
  onRoomCreated,
  initialPackageName = "",
}) {
  const guestVideoRef = useRef(null);
  const clientRef = useRef(null);
  const roomRef = useRef(null);
  const creatingRef = useRef(false);
  const autoSentRef = useRef("");
  const [room, setRoom] = useState(null);
  const [apps, setApps] = useState(FALLBACK_APPS);
  const [preferred, setPreferred] = useState(() => getPreferredApps());
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);
  const [minimized, setMinimized] = useState(false);
  const [guestConnected, setGuestConnected] = useState(false);
  const [dialNumber, setDialNumber] = useState("");
  const [contactName, setContactName] = useState("");
  const [targetApp, setTargetApp] = useState(() => getPreferredApps()[0] || "com.whatsapp");
  const [pendingSend, setPendingSend] = useState(null);

  useEffect(() => {
    preloadCallAppIcons();
  }, []);

  useEffect(() => {
    if (!open) return undefined;
    let cancelled = false;
    getCallingApps()
      .then((list) => {
        if (cancelled) return;
        setApps(list);
        const preferredList = getPreferredApps();
        const available = list.map((app) => app.packageName);
        const initialTarget = initialPackageName && available.includes(initialPackageName)
          ? initialPackageName
          : "";
        const nextTarget =
          initialTarget || preferredList.find((pkg) => available.includes(pkg)) || available[0] || preferredList[0] || "com.whatsapp";
        setTargetApp((current) => (initialTarget || (available.includes(current) ? current : nextTarget)));
      })
      .catch(() => {});
    if (initialPackageName) setTargetApp(initialPackageName);
    return () => {
      cancelled = true;
    };
  }, [open, initialPackageName]);

  const stopCall = useCallback(
    async ({ notifyServer = true } = {}) => {
      const current = clientRef.current;
      clientRef.current = null;
      current?.close({ notify: true });
      const activeRoom = roomRef.current;
      roomRef.current = null;
      creatingRef.current = false;
      autoSentRef.current = "";
      if (notifyServer && activeRoom?.roomId && accessToken) {
        void endCallLink({ roomId: activeRoom.roomId, token: accessToken }).catch(() => {});
      }
      if (guestVideoRef.current) guestVideoRef.current.srcObject = null;
      setRoom(null);
      setGuestConnected(false);
      setStatus("");
      setPendingSend(null);
      onActiveCallChange?.(false);
    },
    [accessToken, onActiveCallChange]
  );

  useEffect(() => {
    if (room && !isRunning) {
      void stopCall();
    }
  }, [isRunning, room, stopCall]);

  useEffect(() => {
    if (!open || !isRunning || !transformedStream) return;
    if (creatingRef.current || roomRef.current) return;
    creatingRef.current = true;
    setError("");
    setStatus("Creating your call link…");

    const create = async () => {
      try {
        const created = await createCallLink({
          token: accessToken,
          label: sceneLabel || "Live transformation",
          transformActive: true,
        });
        if (!creatingRef.current) return;
        roomRef.current = created;
        setRoom(created);
        setStatus("Link ready — send it from your chosen app");
        onActiveCallChange?.(true);
        onRoomCreated?.(created);

        const client = new CallLinkClient({
          roomId: created.roomId,
          role: "host",
          token: created.hostToken,
          accessToken,
          iceServers: created.iceServers,
          onStatus: (text) => {
            if (roomRef.current) setStatus(text);
          },
          onEvent: (event) => {
            if (!roomRef.current) return;
            if (event.type === "peer-joined" || event.type === "welcome") {
              setGuestConnected(Boolean(event.room?.guestConnected) || event.type === "peer-joined");
            } else if (event.type === "peer-left" || event.type === "hangup" || event.type === "room-ended") {
              setGuestConnected(false);
            }
          },
          onRemoteStream: (stream) => {
            if (!roomRef.current) return;
            setGuestConnected(true);
            if (guestVideoRef.current) {
              guestVideoRef.current.srcObject = stream;
              void guestVideoRef.current.play?.().catch(() => {});
            }
          },
        });
        clientRef.current = client;
        client.setHostStream(transformedStream);
        client.connect();
      } catch (err) {
        creatingRef.current = false;
        setError(err.message || "Could not create call link");
        setStatus("");
      }
    };

    void create();
  }, [open, isRunning, transformedStream, accessToken, sceneLabel, onActiveCallChange, onRoomCreated]);

  useEffect(() => {
    if (room && transformedStream) {
      clientRef.current?.setHostStream(transformedStream);
    }
  }, [transformedStream, room]);

  useEffect(() => {
    return () => {
      clientRef.current?.close({ notify: true });
      clientRef.current = null;
    };
  }, []);

  const message = room ? buildCallShareMessage(room.url, sceneLabel) : "";
  const orderedApps = [...apps].sort((a, b) => {
    if (a.packageName === targetApp) return -1;
    if (b.packageName === targetApp) return 1;
    const ai = preferred.indexOf(a.packageName);
    const bi = preferred.indexOf(b.packageName);
    return (ai === -1 ? 999 : ai) - (bi === -1 ? 999 : bi);
  });
  const preferredApps = orderedApps.filter((app) => preferred.includes(app.packageName));
  const basePreferred = preferredApps.length ? preferredApps : orderedApps.slice(0, 4);
  const targetAppEntry = orderedApps.find((app) => app.packageName === targetApp);
  const visiblePreferred = [
    ...(targetAppEntry ? [targetAppEntry] : []),
    ...basePreferred.filter((app) => app.packageName !== targetApp),
  ].slice(0, 6);

  const togglePreferred = (packageName) => {
    setPreferred((current) => {
      const next = current.includes(packageName)
        ? current.filter((value) => value !== packageName)
        : [...current, packageName];
      const saved = savePreferredApps(next);
      if (!saved.includes(targetApp) && saved[0]) setTargetApp(saved[0]);
      return saved;
    });
  };

  const markPrimary = (packageName) => {
    const saved = savePreferredApps([packageName, ...preferred.filter((value) => value !== packageName)]);
    setPreferred(saved);
    setTargetApp(packageName);
  };

  const handleCopy = async () => {
    if (!room) return;
    const ok = await copyText(room.url);
    if (ok) {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    }
  };

  const doOpenApp = useCallback(async (app, phone = "", modeOverride = "share") => {
    if (!room) return { launched: false };
    await copyText(room.url);
    setStatus(`Opening ${app.label} with your call link…`);
    const result = await openWithApp({
      packageName: app.packageName,
      mode: modeOverride,
      url: room.url,
      text: buildCallShareMessage(room.url, sceneLabel),
      phone,
    });
    if (result?.error) setStatus(result.error);
    return result || { launched: false };
  }, [room, sceneLabel]);

  useEffect(() => {
    if (!room || !pendingSend) return;
    const key = `${room.roomId}:${pendingSend.packageName}:${pendingSend.phone || ""}`;
    if (autoSentRef.current === key) return;
    autoSentRef.current = key;
    const app = apps.find((entry) => entry.packageName === pendingSend.packageName) ||
      { packageName: pendingSend.packageName, label: pendingSend.label || "app" };
    void doOpenApp(app, pendingSend.phone || "", pendingSend.phone ? "share" : "share").then(() => {
      setPendingSend(null);
    });
  }, [room, pendingSend, apps, doOpenApp]);

  if (!open) return null;

  const handleOpenApp = async (app) => {
    if (!room) return;
    await doOpenApp(app, digitsOnly(dialNumber), "share");
  };

  const handleDirectCall = async () => {
    if (!room || !dialNumber.trim()) return;
    const digits = digitsOnly(dialNumber);
    const result = await openWithApp({
      packageName: "com.android.dialer",
      mode: "dial",
      url: room.url,
      text: message,
      phone: digits,
    });
    if (result?.error) setStatus(result.error);
    else setStatus(`Dialing ${digits} — send them the copied link`);
  };

  const handlePickContact = async () => {
    const contact = await pickContact();
    if (contact?.phone) setDialNumber(contact.phone);
    if (contact?.name) setContactName(contact.name);
    if (!contact) setStatus("Contact picker unavailable here — enter a number manually.");
  };

  const handleGuidedStart = async () => {
    setError("");
    const app = apps.find((entry) => entry.packageName === targetApp) || visiblePreferred[0] || apps[0];
    if (!app) {
      setError("Choose a calling app first.");
      return;
    }
    markPrimary(app.packageName);
    const phone = digitsOnly(dialNumber);
    const request = { packageName: app.packageName, label: app.label, phone, name: contactName.trim() };
    if (!isRunning) {
      setPendingSend(request);
      setStatus("Starting your transformation… the call link will open in your app when it’s live.");
      try {
        await onStartTransformation?.();
      } catch (err) {
        setPendingSend(null);
        setError(err?.message || "Could not start transformation");
      }
      return;
    }
    if (room) {
      await doOpenApp(app, phone, "share");
      return;
    }
    setPendingSend(request);
    setStatus("Waiting for your call link…");
  };

  if (minimized && room) {
    return (
      <button type="button" className="itc-call-minimized-pill" onClick={() => setMinimized(false)}>
        <span className="itc-call-status-dot is-live" />
        {guestConnected ? "Live call in progress" : "Call link active"}
      </button>
    );
  }

  const targetAppMeta = apps.find((entry) => entry.packageName === targetApp);

  return (
    <div className="itc-call-share-backdrop" role="dialog" aria-label="Create call link">
      <div className="itc-call-share-panel">
        <header className="itc-call-share-header">
          <div>
            <h2>{mode === "guided" ? "Guided call" : "Create call link"}</h2>
            <p>They see your live transformation · you see their real camera</p>
          </div>
          <div className="itc-call-share-header-actions">
            {room && (
              <button type="button" className="itc-call-minimize-btn" onClick={() => setMinimized(true)}>
                Minimize
              </button>
            )}
            <button type="button" className="itc-call-close-btn" onClick={onClose} aria-label="Close">
              ✕
            </button>
          </div>
        </header>

        {mode === "guided" && (
          <div className="itc-call-guide">
            <div>
              <p className="itc-call-guide-title">Call someone with your live look</p>
              <p className="itc-call-guide-sub">
                Pick an app, sign in there if needed, choose your reference, then start. We’ll open the app with your InspireTech call link — the recipient sees the transformation in the link.
              </p>
            </div>

            <div className="itc-call-step">
              <div className="itc-call-step-label">1. Choose calling app</div>
              <div className="itc-call-app-prefs">
                {visiblePreferred.map((app) => {
                  const selected = preferred.includes(app.packageName);
                  const primary = targetApp === app.packageName;
                  return (
                    <div
                      key={app.packageName}
                      className={`itc-call-pref-card${selected ? " is-selected" : ""}${primary ? " is-primary" : ""}`}
                    >
                      <button
                        type="button"
                        className="itc-call-pref-select"
                        onClick={() => markPrimary(app.packageName)}
                        aria-pressed={primary}
                        title={`Use ${app.label}`}
                      >
                        <CallAppIcon app={app} size="xs" />
                        <span>{app.label}</span>
                      </button>
                      <button
                        type="button"
                        className={`itc-call-pref-star${selected ? " is-on" : ""}`}
                        onClick={() => togglePreferred(app.packageName)}
                        aria-label={selected ? `Remove ${app.label} from favorites` : `Add ${app.label} to favorites`}
                        title={selected ? "Remove from favorites" : "Add to favorites"}
                      >
                        {selected ? "★" : "☆"}
                      </button>
                      <button
                        type="button"
                        className="itc-call-chip-open"
                        aria-label={`Open ${app.label}`}
                        title={`Open ${app.label}`}
                        onClick={() => {
                          void openWithApp({ packageName: app.packageName, mode: "share", url: "https://www.inspirestream.xyz", text: "Sign in to continue." });
                        }}
                      >
                        ↗
                      </button>
                    </div>
                  );
                })}
              </div>
              <div className="itc-call-guide-note">Tap an app to select it · ★ saves favorites · ↗ opens the app to sign in.</div>
            </div>

            <div className="itc-call-step">
              <div className="itc-call-step-label">2. Reference image</div>
              <div className="itc-call-ref-row">
                {[0, 1, 2].map((index) => {
                  const slot = referenceSlots[index];
                  const isActive = Boolean(slot?.file && selectedFile === slot.file);
                  if (!slot?.preview) {
                    return (
                      <button key={index} type="button" className="itc-call-ref-slot is-empty" onClick={() => onUploadReference?.(index)}>
                        + Ref {index + 1}
                      </button>
                    );
                  }
                  return (
                    <button
                      key={index}
                      type="button"
                      className={`itc-call-ref-slot${isActive ? " is-selected" : ""}`}
                      onClick={() => onSelectReference?.(index)}
                      title={isActive ? "Selected reference" : "Use this reference"}
                    >
                      <img src={slot.preview} alt={`Reference ${index + 1}`} />
                    </button>
                  );
                })}
                <button type="button" className="itc-call-ref-slot is-empty" onClick={() => onUploadReference?.(0)}>
                  Upload
                </button>
              </div>
            </div>

            <div className="itc-call-step">
              <div className="itc-call-step-label">3. Who to call</div>
              <div className="itc-call-contact-stack">
                <input
                  type="text"
                  className="itc-call-contact-name"
                  value={contactName}
                  onChange={(event) => setContactName(event.target.value)}
                  placeholder="Contact name (optional)"
                  aria-label="Contact name"
                />
                <div className="itc-call-contact-row">
                  <input
                    type="tel"
                    inputMode="tel"
                    value={dialNumber}
                    onChange={(event) => setDialNumber(event.target.value)}
                    placeholder="Phone number or leave blank to pick in the app"
                    aria-label="Phone number"
                  />
                  <button type="button" className="itc-call-secondary-btn" onClick={handlePickContact}>
                    Pick contact
                  </button>
                </div>
              </div>
            </div>

            <button
              type="button"
              className="itc-call-primary-action"
              onClick={handleGuidedStart}
              disabled={startDisabled && !isRunning}
            >
              {isRunning ? `Send live link via ${targetAppMeta?.label || "app"}` : `Start transformation & open ${targetAppMeta?.label || "app"}`}
            </button>
            {startDisabled && !isRunning && (
              <div className="itc-call-share-notice">
                Choose a reference photo and make sure credits and network are ready before starting, or upload a reference above.
              </div>
            )}
            <div className="itc-call-guide-note">
              Calling apps such as WhatsApp, Telegram, Signal and Zangi don’t allow third-party camera injection into native calls. InspireTech opens your app with a private live-room link so your recipient sees the transformation in their browser.
            </div>
          </div>
        )}

        {!isRunning && mode !== "guided" && (
          <div className="itc-call-share-notice">Start your transformation first, then create a call link.</div>
        )}

        {error && <div className="itc-call-share-error">{error}</div>}
        {status && <div className="itc-call-share-status">{status}</div>}

        {guestConnected && (
          <div className="itc-call-guest-card">
            <div className="itc-call-guest-video-wrap">
              <video ref={guestVideoRef} autoPlay playsInline className="itc-call-guest-video" />
              <span className="itc-call-self-tag">Their real camera</span>
            </div>
            <div className="itc-call-guest-meta">
              <strong>Connected</strong>
              <span>They’re watching your transformed feed</span>
            </div>
          </div>
        )}

        {room && (
          <>
            <div className="itc-call-link-box">
              <span className="itc-call-link-text">{room.url}</span>
              <button type="button" className="itc-call-copy-btn" onClick={handleCopy}>
                {copied ? "Copied" : "Copy"}
              </button>
            </div>

            <div className="itc-call-section-title">Send with an app</div>
            <div className="itc-call-app-list">
              {orderedApps.map((app) => (
                <button
                  key={app.packageName || app.label}
                  type="button"
                  className="itc-call-app-item"
                  onClick={() => handleOpenApp(app)}
                  title={app.label}
                >
                  <CallAppIcon app={app} size="sm" />
                  <span className="itc-call-app-label">{app.label}</span>
                  <span className="itc-call-app-arrow" aria-hidden="true">↗</span>
                </button>
              ))}
            </div>

            <div className="itc-call-direct-row">
              <input
                type="tel"
                inputMode="tel"
                value={dialNumber}
                onChange={(event) => setDialNumber(event.target.value)}
                placeholder="Optional phone number"
                aria-label="Phone number to dial"
              />
              <button type="button" onClick={handleDirectCall} disabled={!dialNumber.trim()}>
                Dial
              </button>
            </div>

            <div className="itc-call-panel-footer">
              <span className="itc-call-hint">Recipient opens the link in any browser or the InspireTech app.</span>
              <button
                type="button"
                className="itc-call-end-btn"
                onClick={() => {
                  void stopCall();
                  onClose?.();
                }}
              >
                End call
              </button>
            </div>
          </>
        )}

        {!room && !isRunning && mode !== "guided" && (
          <div className="itc-call-panel-footer">
            <span className="itc-call-hint">Keep this panel closed until your look is live.</span>
          </div>
        )}
      </div>
    </div>
  );
}


