import React, { useState, useRef, useEffect, useCallback } from "react";
import { Link, useNavigate } from "react-router-dom";
import AccessGate from "./AccessGate.jsx";
import CallLinkShare, { CallAppIcon } from "./CallLinkShare.jsx";
import { KNOWN_CALL_APPS, MOBILE_CALL_APP_PACKAGES } from "./callApps.js";
import {
  CallAppsDirectory,
  TelegramConnectWorkspace,
  ExternalCallAppWorkspace,
} from "./CallAppsWorkspace.jsx";
import WhatsAppWorkspace from "./WhatsAppWorkspace.jsx";
import MessengerWorkspace from "./MessengerWorkspace.jsx";
import ZangiWorkspace from "./ZangiWorkspace.jsx";
import IosInstallCard from "./IosInstallCard.jsx";
import { ElevenLabsVoiceController } from "./elevenLabsVoiceController.js";
import { MobileVoiceCard, VoiceQuickBar } from "./MobileVoicePanel.jsx";
import SignalWorkspace from "./SignalWorkspace.jsx";
import ZoomWorkspace from "./ZoomWorkspace.jsx";
import { telegramApi } from "./telegram.js";
import { CallAudioClient } from "./callAudioBridge.js";
import "./telegramChat.css";
import { LogoLockup } from "./Logo.jsx";
import { WHATSAPP_NUMBER, WHATSAPP_DEFAULT_MESSAGE, WHATSAPP_TRIAL_PURCHASE_MESSAGE } from "./siteConfig.js";
import WhatsAppLink from "./WhatsAppLink.jsx";
import brandMarkSrc from "./assets/brand-mark.png";
import { theme } from "./theme.js";
import {
  LEDGER_URL,
  checkAccessToken,
  normalizeAccessToken,
} from "./ledgerClient.js";
import {
  DISPLAY_CREDITS_PER_SECOND,
  DISPLAY_NAIRA_PER_USD,
  EFFECTIVE_CREDITS_PER_SECOND,
  HEARTBEAT_INTERVAL_MS,
  LOW_CREDIT_THRESHOLD,
  BACKGROUND_MIN_PURCHASE_CREDITS,
  VOICE_MIN_PURCHASE_CREDITS,
  TOP_UP_OPTIONS,
  formatUsdFromCredits,
  formatUsdFromNaira,
  formatNaira,
  formatLiveTimeFromCredits,
  formatRemainingLiveTime,
} from "./pricing.js";
import { checkForNewerShellRelease } from "./shellUpdate.js";
import { fileToViduDataUri, startViduEditing } from "./viduEditing.js";
import {
  assessNetworkQuality,
  NETWORK_QUALITY,
  networkQualityLabel,
} from "./networkCheck.js";
import {
  BACKGROUND_SCENES,
  OUTPUT_QUALITY_OPTIONS,
  OUTPUT_QUALITY_STORAGE_KEY,
  STUDIO_PANEL_SECTIONS,
  getOutputQualityConfig,
  readStoredOutputQuality,
  studioNavSections,
} from "./backgroundScenes.js";

const { colors: c, gradients: g, fonts: f, radius: r, shadow: s } = theme;
const fd = f.display;

const MOBILE_NAV_ITEMS = [
  { id: "dashboard", label: "Home", ariaLabel: "Dashboard", icon: "home" },
  { id: "studio", label: "Studio", ariaLabel: "Studio", icon: "studio" },
  { id: "apps", label: "Apps", ariaLabel: "Calling apps", icon: "apps" },
  { id: "credits", label: "Credits", ariaLabel: "Credit purchase", icon: "wallet" },
];

const MOBILE_CURATED_CALL_APPS = MOBILE_CALL_APP_PACKAGES
  .map((packageName) => KNOWN_CALL_APPS.find((app) => app.packageName === packageName))
  .filter(Boolean);

const MOBILE_ICON_PATHS = {
  home: <><path d="M3 10.5 12 3l9 7.5" /><path d="M5 9.5V21h14V9.5" /><path d="M9 21v-6h6v6" /></>,
  studio: <><rect x="3" y="5" width="13" height="14" rx="3" /><path d="m16 10 5-3v10l-5-3" /></>,
  apps: <><rect x="3" y="3" width="7" height="7" rx="2" /><rect x="14" y="3" width="7" height="7" rx="2" /><rect x="3" y="14" width="7" height="7" rx="2" /><rect x="14" y="14" width="7" height="7" rx="2" /></>,
  wallet: <><rect x="3" y="5" width="18" height="15" rx="3" /><path d="M3 9h18" /><path d="M16 14h2" /></>,
  bolt: <path d="M13 2 4 14h7l-1 8 9-12h-7l1-8Z" />,
  sparkles: <><path d="m12 3 1.7 4.3L18 9l-4.3 1.7L12 15l-1.7-4.3L6 9l4.3-1.7L12 3Z" /><path d="m19 14 .8 2.2L22 17l-2.2.8L19 20l-.8-2.2L16 17l2.2-.8L19 14Z" /></>,
  arrow: <><path d="M5 12h14" /><path d="m13 6 6 6-6 6" /></>,
  chevron: <path d="m9 5 7 7-7 7" />,
  back: <path d="m15 18-6-6 6-6" />,
  check: <path d="m5 12 4 4L19 6" />,
  shield: <><path d="M12 3 4 6v6c0 5 3.4 8.2 8 9 4.6-.8 8-4 8-9V6l-8-3Z" /><path d="m9 12 2 2 4-4" /></>,
  image: <><rect x="3" y="3" width="18" height="18" rx="3" /><circle cx="8.5" cy="8.5" r="1.5" /><path d="m21 15-5-5L5 21" /></>,
  camera: <><path d="M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3Z" /><circle cx="12" cy="13" r="3.5" /></>,
};

function MobileUiIcon({ name, size = 18 }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {MOBILE_ICON_PATHS[name] || MOBILE_ICON_PATHS.bolt}
    </svg>
  );
}

function formatStatusDisplay(raw) {
  const exact = {
    "SYSTEM STANDBY": "Ready",
    "DEVICE READY // AWAITING DISPATCH": "Camera ready",
    "PAYLOAD READY FOR TRANSMISSION": "Reference loaded",
    "PROVISIONING MEDIA INPUTS...": "Starting camera…",
    "HANDSHAKING WITH VIDU REALTIME EDITING...": "Connecting…",
    "CONNECTED — WAITING FOR TRANSFORM…": "Connected · waiting for video…",
    "GENERATING TRANSFORM…": "Generating…",
    "COMPUTE LINK ONLINE // REALTIME TRANSFORMATION TERMINAL": "Live",
    "PROMPT UPDATED // LIVE TRANSFORMATION": "Prompt updated",
    "SCENE UPDATED // LIVE TRANSFORMATION": "Scene updated",
    "PIPELINE DISCONNECTED": "Stopped",
    "PIPELINE TERMINATED": "Stopped",
    "CONNECT TIMEOUT — NO TRANSFORM VIDEO": "Timed out · no transform",
    "INSTALLING DRIVERS — APPROVE UAC": "Installing drivers…",
    "CHECKOUT CANCELLED": "Checkout cancelled",
    "REDIRECTING TO CHECKOUT...": "Opening checkout…",
    "OPENING CHECKOUT": "Opening checkout…",
    "TRIAL CHECKOUT LOCKED — CONTACT ADMIN TO PURCHASE": "Trial ended · contact admin to buy",
    "VIDU RECONNECTING…": "Reconnecting…",
  };
  if (exact[raw]) return exact[raw];
  if (raw.startsWith("OPENING CHECKOUT")) return "Opening checkout…";
  if (raw.startsWith("TRIAL ENDED")) return "Trial ended · message WhatsApp";
  if (raw.startsWith("OUT OF CREDITS")) return "Out of credits";
  if (raw.startsWith("HARDWARE ERROR")) return raw.replace(/^HARDWARE ERROR:\s*/i, "Camera error · ");
  if (raw.startsWith("DRIVER SETUP FAILED")) return "Driver setup failed";
  if (raw.startsWith("PAYMENT")) return raw.toLowerCase().replace(/^\w/, (ch) => ch.toUpperCase());
  if (raw === raw.toUpperCase() && /[A-Z]/.test(raw)) {
    return raw
      .toLowerCase()
      .replace(/\s*\/\/\s*/g, " · ")
      .replace(/\s*—\s*/g, " · ")
      .replace(/^\w/, (ch) => ch.toUpperCase());
  }
  return raw;
}

// How long a live transformation session is allowed to run before auto-stopping.
// Paid users: no UX cap (credits decide).
// Trial accounts: 60s max plus a client-side backup stop.
const TRIAL_MAX_SESSION_SECONDS = 60;

// --- Real credit ledger backend --------------------------------------------
// See /ledger-backend. The browser NEVER decides the balance — it only ever
// displays whatever this server last reported. Pricing tiers live in pricing.js.

// --- WhatsApp contact (shown on the access-token gate) ---------------------
// Configured in src/siteConfig.js

// --- Voice changer -----------------------------------------------------------
// Converts your actual mic audio into a different voice (same words, same
// timing) via ElevenLabs Speech-to-Speech, proxied through the ledger backend
// so the API key never reaches the browser. Works in rolling chunks, not
// sample-by-sample — there's always at least one chunk's worth of delay,
// since ElevenLabs' Voice Changer converts complete clips, not a continuous
// stream. Shorter chunks = snappier turnaround but slightly choppier/lower-
// context conversion; longer chunks = smoother conversion but more delay.
const VOICE_CHUNK_MS = 500;
const MOBILE_LAYOUT_MAX_WIDTH = 900;

function isMobileUserAgent() {
  if (typeof navigator === "undefined") return false;
  return /iPhone|iPad|iPod|Android|Mobile/i.test(navigator.userAgent || "");
}

function isNativeMobileApp() {
  if (typeof window === "undefined") return false;
  if (window.Capacitor?.isNativePlatform?.()) return true;
  return Boolean(window.androidBridge);
}

function getStreamFacingMode(stream) {
  return stream?.getVideoTracks?.()[0]?.getSettings?.()?.facingMode || "";
}

// The realtime renderer pre-flips the input so movement matches what you see.
// Desktop webcams usually omit facingMode, so default to mirrored.
function resolveMirrorMode(stream) {
  const facingMode = getStreamFacingMode(stream);
  if (facingMode === "environment") return false;
  if (facingMode === "user") return "auto";
  return true;
}

function resolveLocalPreviewMirror(stream) {
  return resolveMirrorMode(stream) !== false;
}

function drawVideoFrame(ctx, video, destWidth, destHeight, fit = "cover", options = {}) {
  const { fast = false } = options;
  const srcW = video.videoWidth;
  const srcH = video.videoHeight;
  if (!srcW || !srcH) return;

  ctx.imageSmoothingEnabled = true;
  if (typeof ctx.imageSmoothingQuality !== "undefined") {
    ctx.imageSmoothingQuality = fast ? "medium" : "high";
  }

  ctx.fillStyle = "#000";
  ctx.fillRect(0, 0, destWidth, destHeight);

  if (srcW === destWidth && srcH === destHeight) {
    ctx.drawImage(video, 0, 0);
    return;
  }

  if (fit === "stretch") {
    ctx.drawImage(video, 0, 0, destWidth, destHeight);
    return;
  }

  const srcAspect = srcW / srcH;
  const dstAspect = destWidth / destHeight;

  if (fit === "contain") {
    let dw;
    let dh;
    let dx;
    let dy;
    if (srcAspect > dstAspect) {
      dw = destWidth;
      dh = destWidth / srcAspect;
      dx = 0;
      dy = (destHeight - dh) / 2;
    } else {
      dh = destHeight;
      dw = destHeight * srcAspect;
      dx = (destWidth - dw) / 2;
      dy = 0;
    }
    ctx.drawImage(video, dx, dy, dw, dh);
    return;
  }

  let sx;
  let sy;
  let sw;
  let sh;
  if (srcAspect > dstAspect) {
    sh = srcH;
    sw = srcH * dstAspect;
    sx = (srcW - sw) / 2;
    sy = 0;
  } else {
    sw = srcW;
    sh = srcW / dstAspect;
    sx = 0;
    sy = (srcH - sh) / 2;
  }
  ctx.drawImage(video, sx, sy, sw, sh, 0, 0, destWidth, destHeight);
}

const REFERENCE_UPLOAD_MAX_EDGE = 1920;
/** Abort if the transformed video never arrives. */
const TRANSFORM_CONNECT_TIMEOUT_MS = 8000;
/** Desktop: WebRTC + first frame often needs longer than web (cold start / scene upload). */
const TRANSFORM_CONNECT_TIMEOUT_DESKTOP_MS = 20000;
/** Absolute ceiling while realtime.connect() itself is still in flight. */
const TRANSFORM_HANDSHAKE_CEILING_MS = 45000;
const TRANSFORM_HANDSHAKE_CEILING_DESKTOP_MS = 60000;

function drawIdleVirtualCamFrame(ctx, width, height) {
  ctx.fillStyle = "#000000";
  ctx.fillRect(0, 0, width, height);
  const fontSize = Math.max(14, Math.round(width * 0.022));
  const padX = Math.max(16, Math.round(width * 0.025));
  const padY = Math.max(12, Math.round(height * 0.03));
  ctx.fillStyle = "rgba(255, 255, 255, 0.88)";
  ctx.font = `600 ${fontSize}px "Segoe UI", system-ui, sans-serif`;
  ctx.textAlign = "right";
  ctx.textBaseline = "top";
  ctx.fillText("InspireTech Camera", width - padX, padY);
}

async function loadImageFile(file) {
  const objectUrl = URL.createObjectURL(file);
  try {
    return await new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error("Could not decode image"));
      img.src = objectUrl;
    });
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

function drawHtmlImageCover(ctx, img, destX, destY, destWidth, destHeight) {
  const srcW = img.naturalWidth || 1;
  const srcH = img.naturalHeight || 1;
  const srcAspect = srcW / srcH;
  const dstAspect = destWidth / destHeight;
  let sx;
  let sy;
  let sw;
  let sh;
  if (srcAspect > dstAspect) {
    sh = srcH;
    sw = srcH * dstAspect;
    sx = (srcW - sw) / 2;
    sy = 0;
  } else {
    sw = srcW;
    sh = srcW / dstAspect;
    sx = 0;
    sy = (srcH - sh) / 2;
  }
  ctx.drawImage(img, sx, sy, sw, sh, destX, destY, destWidth, destHeight);
}

/**
 * Vidu accepts only one reference image. Scene presets are empty rooms, so we
 * composite the character photo onto the scene JPG — same structure as a
 * reference photo that already has person + environment.
 */
async function composeSceneReferenceImage(sceneFile, characterFile, { portrait = false } = {}) {
  const [sceneImg, charImg] = await Promise.all([
    loadImageFile(sceneFile),
    loadImageFile(characterFile),
  ]);
  // Match feed orientation so portrait mobile sessions don't get a landscape reference frame.
  const width = portrait ? 1080 : 1920;
  const height = portrait ? 1920 : 1080;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Could not compose scene reference");

  drawHtmlImageCover(ctx, sceneImg, 0, 0, width, height);

  // Place the character large in-frame (portrait-scale), same visual weight as a solo reference.
  const charMaxH = Math.round(height * 0.92);
  const charAspect = (charImg.naturalWidth || 1) / (charImg.naturalHeight || 1);
  let charH = charMaxH;
  let charW = Math.round(charH * charAspect);
  if (charW > width * 0.72) {
    charW = Math.round(width * 0.72);
    charH = Math.round(charW / charAspect);
  }
  const charX = Math.round((width - charW) / 2);
  const charY = height - charH;
  ctx.drawImage(charImg, charX, charY, charW, charH);

  const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.93));
  if (!blob) throw new Error("Could not encode scene reference");
  const sceneStem = sceneFile.name.replace(/\.[^.]+$/, "") || "scene";
  return new File([blob], `${sceneStem}-with-character.jpg`, { type: "image/jpeg" });
}

async function prepareReferenceImageForUpload(file, { enhance = false } = {}) {
  if (!file || typeof document === "undefined") return file;
  if (!String(file.type || "").startsWith("image/")) return file;
  if (!enhance && file.size < 450_000 && /jpe?g$/i.test(file.type)) return file;

  const objectUrl = URL.createObjectURL(file);
  try {
    const image = await new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error("Could not decode reference image"));
      img.src = objectUrl;
    });
    const maxEdge = Math.max(image.naturalWidth || 0, image.naturalHeight || 0);
    const edgeLimit = enhance ? Math.max(REFERENCE_UPLOAD_MAX_EDGE, 2560) : REFERENCE_UPLOAD_MAX_EDGE;
    const baseScale = maxEdge > edgeLimit ? edgeLimit / maxEdge : 1;
    const quality = enhance ? 0.99 : 0.96;

    const encode = async (targetWidth, targetHeight, targetQuality) => {
      const canvas = document.createElement("canvas");
      canvas.width = targetWidth;
      canvas.height = targetHeight;
      const ctx = canvas.getContext("2d");
      if (!ctx) return null;
      ctx.drawImage(image, 0, 0, targetWidth, targetHeight);
      return new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", targetQuality));
    };

    let width = Math.max(1, Math.round((image.naturalWidth || 1) * baseScale));
    let height = Math.max(1, Math.round((image.naturalHeight || 1) * baseScale));
    let blob = await encode(width, height, quality);
    if (!blob) return file;

    // Vidu rejects references over 4 MB — step down if enhanced output is too heavy.
    let attempts = 0;
    while (blob.size > 3.9 * 1024 * 1024 && attempts < 3) {
      width = Math.max(1, Math.round(width * 0.8));
      height = Math.max(1, Math.round(height * 0.8));
      blob = await encode(width, height, 0.9);
      attempts += 1;
      if (!blob) return file;
    }

    const baseName = file.name.replace(/\.[^.]+$/, "") || "reference";
    return new File([blob], `${baseName}.jpg`, { type: "image/jpeg" });
  } catch {
    return file;
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

async function assetUrlToDataUri(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Could not load background image (HTTP ${res.status}).`);
  const blob = await res.blob();
  if (blob.size > 4 * 1024 * 1024) {
    throw new Error("Background image is too large for Vidu — keep it under 4 MB.");
  }
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(new Error("Could not read the background image."));
    reader.readAsDataURL(blob);
  });
}

async function fetchSceneImageFile(scene) {
  if (!scene?.image) throw new Error("Scene has no preview image.");
  const res = await fetch(scene.image);
  if (!res.ok) throw new Error(`Could not load scene image (HTTP ${res.status}).`);
  const blob = await res.blob();
  return new File([blob], `${scene.id}.jpg`, { type: blob.type || "image/jpeg" });
}

// Keep prompts short and focused - long stacks can yield no edit.
const DEFAULT_TRANSFORMATION_PROMPT =
  "Substitute the character in the video with the person in the reference image.";
const CHARACTER_WITH_REF_PROMPT =
  "Substitute the character in the video with the person in the reference image, including face, hands, fingers, hair, clothing, and body shape. Follow the live person's pose and gestures. Keep the mouth still when silent and lip-sync only while speaking.";
const CHARACTER_SWAP_PATTERN =
  /substitute the character|replace the character|transform into this character|person in the reference image|character from the reference image|with this character/i;
const BACKGROUND_INTENT_PATTERN =
  /background|office|beach|studio|city|skyline|environment|room|setting|scene|backdrop|interior|outdoor|setup|suite|hotel|luxury|presidential|executive|broadcast|penthouse/i;
const DEFAULT_BACKGROUND_PROMPT =
  "Change the background to a bright modern office with desk, chair, window light, and soft afternoon shadows.";
const REFERENCE_BACKGROUND_PROMPT =
  "Change the background to match the environment in the reference image, filling the frame behind the person and removing the original webcam room.";

function ensureCharacterFidelity(promptText) {
  const text = String(promptText || "").trim();
  if (!text) return CHARACTER_WITH_REF_PROMPT;
  if (CHARACTER_SWAP_PATTERN.test(text) && /hands?|fingers?/i.test(text)) {
    return text.endsWith(".") ? text : `${text}.`;
  }
  if (CHARACTER_SWAP_PATTERN.test(text)) return CHARACTER_WITH_REF_PROMPT;
  return `${text.endsWith(".") ? text.slice(0, -1) : text}. ${CHARACTER_WITH_REF_PROMPT}`;
}
function hasBackgroundIntent(text) {
  return BACKGROUND_INTENT_PATTERN.test(String(text || "").trim());
}

function normalizeBackgroundClause(text) {
  let clause = String(text || "").trim();
  if (!clause) return DEFAULT_BACKGROUND_PROMPT;

  clause = clause
    .replace(/^change (my |the )?(entire )?background (to|with)\s*/i, "")
    .replace(/^replace (my |the )?(entire )?background (to|with)\s*/i, "")
    .replace(/^place them in\s*/i, "")
    .replace(/^put me in\s*/i, "")
    .replace(/^set the background to\s*/i, "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/\.$/, "");

  if (!clause) return DEFAULT_BACKGROUND_PROMPT;
  if (/^change the background to/i.test(clause)) {
    return clause.endsWith(".") ? clause : `${clause}.`;
  }
  return `Change the background to ${clause}.`;
}

function composeBackgroundOnlyPrompt(userText) {
  // Pure scene swap — no "keep person unchanged" clause (that anchors to the live webcam body).
  return normalizeBackgroundClause(userText);
}

function composeReferenceBackgroundPrompt() {
  return REFERENCE_BACKGROUND_PROMPT;
}

function composeLayeredPrompt(userText, hasReferenceImage = true, options = {}) {
  const { useReferenceBackground = false } = options;
  const trimmed = String(userText || "").trim();
  if (!hasReferenceImage) return composeTransformationPrompt(trimmed, false, options);
  const backgroundClause = useReferenceBackground
    ? composeReferenceBackgroundPrompt(options)
    : composeBackgroundOnlyPrompt(trimmed || DEFAULT_BACKGROUND_PROMPT);
  // Vidu: one focused edit per sentence - character swap.
  return `${backgroundClause} ${CHARACTER_WITH_REF_PROMPT}`;
}

/** Scene library uses a composite (character + room) — same layered prompt as reference photo background. */
function composeSceneLibraryPrompt() {
  return composeLayeredPrompt("", true, { useReferenceBackground: true });
}

function composeTransformationPrompt(userText, hasReferenceImage = true, options = {}) {
  const { useReferenceBackground = false } = options;
  const trimmed = String(userText || "").trim();
  const refBackground = useReferenceBackground && hasReferenceImage;
  const wantsBackground = refBackground || hasBackgroundIntent(trimmed);

  if (!hasReferenceImage) {
    if (!trimmed) return DEFAULT_BACKGROUND_PROMPT;
    if (wantsBackground) return normalizeBackgroundClause(trimmed);
    return trimmed;
  }

  if (refBackground) {
    return composeLayeredPrompt(trimmed, true, options);
  }

  if (!trimmed || trimmed === DEFAULT_TRANSFORMATION_PROMPT) {
    return wantsBackground
      ? composeLayeredPrompt(trimmed || DEFAULT_BACKGROUND_PROMPT, true, options)
      : ensureCharacterFidelity(CHARACTER_WITH_REF_PROMPT);
  }

  if (wantsBackground) {
    return composeLayeredPrompt(trimmed, true, options);
  }

  if (CHARACTER_SWAP_PATTERN.test(trimmed)) {
    return ensureCharacterFidelity(trimmed);
  }

  return ensureCharacterFidelity(`${DEFAULT_TRANSFORMATION_PROMPT} ${trimmed}`);
}


// Real-time voice conversion server (voice-rt-server on RunPod) — a
// continuous WebSocket alternative to the ElevenLabs chunk-based pipeline
// above. See /voice-rt-server/README.md for what this actually is and why
// it's architecturally different (no per-chunk delay).
const VOICE_RT_URL = import.meta.env?.VITE_VOICE_RT_URL || "";
const VOICE_RT_FRAME_SAMPLES_DEFAULT = 6400; // 400ms @ 16kHz — must match voice-rt-server FRAME_MS (synced from /voices)

const VOICE_UPGRADE_MESSAGE = `Voice changer requires a plan of at least ${VOICE_MIN_PURCHASE_CREDITS.toLocaleString()} credits/month. Upgrade in Credits below.`;
const BACKGROUND_UPGRADE_MESSAGE = `Background prompt and reference background require a plan of at least ${BACKGROUND_MIN_PURCHASE_CREDITS.toLocaleString()} credits/month. Upgrade in Credits below.`;

function formatTelegramChatTime(ts, withDate = false) {
  if (!ts) return "";
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return "";
  const now = new Date();
  const sameDay = d.toDateString() === now.toDateString();
  if (withDate && !sameDay) return d.toLocaleDateString([], { month: "short", day: "numeric" });
  return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

export default function App() {
  const navigate = useNavigate();
  const [isRunning, setIsRunning] = useState(false);
  const [outputStream, setOutputStream] = useState(null);
  const [callLinkOpen, setCallLinkOpen] = useState(false);
  const [callLinkMode, setCallLinkMode] = useState("quick");
  const [mobileWorkspace, setMobileWorkspace] = useState("dashboard");
  const [mobileTab, setMobileTab] = useState("dashboard");
  const [mobileBackTarget, setMobileBackTarget] = useState("dashboard");
  const [selectedCallApp, setSelectedCallApp] = useState(null);
  const [telegramHandle, setTelegramHandle] = useState("");
  const [telegramCode, setTelegramCode] = useState("");
  const [telegramConnected, setTelegramConnected] = useState(false);
  const [callAppError, setCallAppError] = useState("");
  const [callMicMuted, setCallMicMuted] = useState(false);
  const [callSpeakerMuted, setCallSpeakerMuted] = useState(false);
  const [callAudioState, setCallAudioState] = useState({ status: "", message: "" });
  const callAudioClientRef = useRef(null);
  const [vcEnabled, setVcEnabled] = useState(false);
  const [vcBusy, setVcBusy] = useState(false);
  const [vcStatus, setVcStatus] = useState("off");
  const [vcMessage, setVcMessage] = useState("");
  const [vcError, setVcError] = useState("");
  const [vcVoices, setVcVoices] = useState([]);
  const [vcVoicesLoading, setVcVoicesLoading] = useState(false);
  const [vcVoicesError, setVcVoicesError] = useState("");
  const [vcSelectedVoiceId, setVcSelectedVoiceId] = useState("");
  const [vcPreviewBusyId, setVcPreviewBusyId] = useState("");
  const [vcPreviewPlayingId, setVcPreviewPlayingId] = useState("");
  const [vcStatusInfo, setVcStatusInfo] = useState(null);
  const [vcCloneBusy, setVcCloneBusy] = useState(false);
  const [vcCloneError, setVcCloneError] = useState("");
  const [vcCloneSuccess, setVcCloneSuccess] = useState("");
  const vcEnabledRef = useRef(false);
  const vcSelectedVoiceIdRef = useRef("");
  const vcVoicesRef = useRef([]);
  const vcCtrlRef = useRef(null);
  const vcCallStreamRef = useRef(null);
  const vcViduStreamRef = useRef(null);
  const vcPreviewAudioRef = useRef(null);
  const vcPreviewUrlRef = useRef("");
  const vcBusyRef = useRef(false);
  const vcHandleStateRef = useRef(null);
  const nativeCallActiveRef = useRef(false);
  const [telegramStatus, setTelegramStatus] = useState({ configured: false, connected: false, account: null });
  const [telegramContacts, setTelegramContacts] = useState([]);
  const [telegramBusy, setTelegramBusy] = useState(false);
  const [telegramPassword, setTelegramPassword] = useState("");
  const [telegramNeedsPassword, setTelegramNeedsPassword] = useState(false);
  const [selectedTelegramContact, setSelectedTelegramContact] = useState(null);
  const [telegramMessages, setTelegramMessages] = useState([]);
  const [telegramDraft, setTelegramDraft] = useState("");
  const [telegramChatBusy, setTelegramChatBusy] = useState(false);
  const [telegramChatSearch, setTelegramChatSearch] = useState("");
  const [telegramCall, setTelegramCall] = useState(null);
  const [telegramRemoteReady, setTelegramRemoteReady] = useState(false);
  const telegramRemoteImgRef = useRef(null);
  const telegramRemoteUrlRef = useRef("");
  const telegramMessagesEndRef = useRef(null);
  const telegramCallVideoRef = useRef(null);
  const suppressMobileTheaterRef = useRef(false);
  const lastTransformFailRef = useRef("");
  const [referenceHoldVisible, setReferenceHoldVisible] = useState(false);
  const [, setWhatsappStatus] = useState(null);
  const [whatsappConnected, setWhatsappConnected] = useState(false);
  const [whatsappCall, setWhatsappCall] = useState(null);
  const [whatsappRemoteReady, setWhatsappRemoteReady] = useState(false);
  const whatsappCallVideoRef = useRef(null);
  const whatsappRemoteImgRef = useRef(null);
  const whatsappRemoteUrlRef = useRef("");
  const whatsappWantKeyRef = useRef(false);
  const [, setMessengerStatus] = useState(null);
  const [messengerConnected, setMessengerConnected] = useState(false);
  const [messengerCall, setMessengerCall] = useState(null);
  const [messengerRemoteReady, setMessengerRemoteReady] = useState(false);
  const messengerCallVideoRef = useRef(null);
  const messengerRemoteImgRef = useRef(null);
  const messengerRemoteUrlRef = useRef("");
  const [, setSignalStatus] = useState(null);
  const [signalConnected, setSignalConnected] = useState(false);
  const referenceRevealTimerRef = useRef(null);
  const elapsedSecondsRef = useRef(0);
  const [status, setStatus] = useState("SYSTEM STANDBY");
  const [selectedFile, setSelectedFile] = useState(null);
  const [imagePreview, setImagePreview] = useState(null);
  const [referenceSlots, setReferenceSlots] = useState([null, null, null]);

  const [latency, setLatency] = useState("0 ms");
  const [fps, setFps] = useState(0);

  const [elapsedSeconds, setElapsedSeconds] = useState(0);

  const [outputQuality, setOutputQuality] = useState(readStoredOutputQuality);
  const [enhanceMask, setEnhanceMask] = useState(true);
  const [inferenceWeight, setInferenceWeight] = useState(98);
  const [useReferenceBackground, setUseReferenceBackground] = useState(false);
  const [transformationPrompt, setTransformationPrompt] = useState(DEFAULT_TRANSFORMATION_PROMPT);
  const [activeBackgroundSceneId, setActiveBackgroundSceneId] = useState("");
  const callSceneLabel = activeBackgroundSceneId
    ? BACKGROUND_SCENES.find((scene) => scene.id === activeBackgroundSceneId)?.label || ""
    : "";
  const [applyingSceneId, setApplyingSceneId] = useState("");
  const [sceneTransitionActive, setSceneTransitionActive] = useState(false);
  const [backgroundUpdatedNote, setBackgroundUpdatedNote] = useState("");
  const [showCustomPrompt, setShowCustomPrompt] = useState(false);
  const [promptApplyBusy, setPromptApplyBusy] = useState(false);
  const [promptApplyNote, setPromptApplyNote] = useState("");

  // --- Voice changer state ---
  const [voiceChangerEnabled, setVoiceChangerEnabled] = useState(false);
  const [voices, setVoices] = useState([]);
  const [selectedVoiceId, setSelectedVoiceId] = useState("");
  const [voiceLoadError, setVoiceLoadError] = useState("");
  const [voicesLoading, setVoicesLoading] = useState(true);

  // 'elevenlabs' = chunk-based (working today, has inherent per-chunk delay).
  // 'realtime' = continuous WebSocket via voice-rt-server (requires that
  // separate service to actually be deployed — see /voice-rt-server).
  const [voiceEngine, setVoiceEngine] = useState("elevenlabs");
  const [rtcVoices, setRtcVoices] = useState([]);
  const [rtcSelectedVoiceId, setRtcSelectedVoiceId] = useState("");
  const [rtcLoadError, setRtcLoadError] = useState("");
  const [rtcVoicesLoading, setRtcVoicesLoading] = useState(true);
  const [rtcFrameSamples, setRtcFrameSamples] = useState(VOICE_RT_FRAME_SAMPLES_DEFAULT);
  const [voicePreviewLoading, setVoicePreviewLoading] = useState(false);
  const [voicePreviewError, setVoicePreviewError] = useState("");

  const [videoDevices, setVideoDevices] = useState([]);
  const [selectedVideoDeviceId, setSelectedVideoDeviceId] = useState("");
  const [audioDevices, setAudioDevices] = useState([]);
  const [selectedAudioDeviceId, setSelectedAudioDeviceId] = useState("");
  const [routeAudioToVirtualCable, setRouteAudioToVirtualCable] = useState(() => {
    try {
      return window.localStorage.getItem("inspiretech_route_virtual_audio") === "1";
    } catch {
      return false;
    }
  });
  const [cameraActive, setCameraActive] = useState(false);
  const [mirrorLocalPreview, setMirrorLocalPreview] = useState(false);
  const [mobileMicEnabled, setMobileMicEnabled] = useState(() => {
    try {
      return window.localStorage.getItem("inspiretech_mobile_mic") !== "0";
    } catch {
      return true;
    }
  });
  const [mobileCameraPrimed, setMobileCameraPrimed] = useState(false);
  const selectedVideoDeviceIdRef = useRef("");
  const selectedVideoDeviceLabelRef = useRef("");
  const selectedAudioDeviceIdRef = useRef("");

  // --- Access token (given to you by the admin — see ledger-backend README) ---
  const [accessToken, setAccessToken] = useState(() => {
    try {
      return window.localStorage.getItem("inspiretech_access_token") || "";
    } catch {
      return "";
    }
  });
  const [sessionReady, setSessionReady] = useState(() => {
    try {
      return !window.localStorage.getItem("inspiretech_access_token");
    } catch {
      return true;
    }
  });
  const accessCheckPausedRef = useRef(false);
  const gateJustAuthenticatedRef = useRef(false);
  const [tokenError, setTokenError] = useState("");
  const [gateLoading, setGateLoading] = useState(false);
  const [gateSetupMessage, setGateSetupMessage] = useState("");
  const [driverSetupFailed, setDriverSetupFailed] = useState(false);
  const [driverSetupBusy, setDriverSetupBusy] = useState(false);
  const [driverCameraInstalled, setDriverCameraInstalled] = useState(null);
  const [driverAudioInstalled, setDriverAudioInstalled] = useState(null);
  const [vbCableBundled, setVbCableBundled] = useState(null);
  const [appUpdateOpen, setAppUpdateOpen] = useState(false);
  const [appUpdateInfo, setAppUpdateInfo] = useState(null);
  const [appUpdatePhase, setAppUpdatePhase] = useState("available");
  const [appUpdateProgress, setAppUpdateProgress] = useState(0);
  const [appUpdateBusy, setAppUpdateBusy] = useState(false);
  const [appUpdateError, setAppUpdateError] = useState("");
  const [desktopAppVersion, setDesktopAppVersion] = useState("");
  const [companionNavSection, setCompanionNavSection] = useState("studio");
  const appUpdateManualCheckRef = useRef(false);
  const appUpdateResolvedRef = useRef(false);

  const isCompanionApp = () =>
    typeof window !== "undefined" && Boolean(window.inspiretechCompanion?.isDesktop);
  const companionToolbar = isCompanionApp();

  const getClientId = () => {
    const storageKey = "inspiretech_client_id";
    try {
      let clientId = window.localStorage.getItem(storageKey);
      if (!clientId) {
        clientId = crypto.randomUUID();
        window.localStorage.setItem(storageKey, clientId);
      }
      return clientId;
    } catch {
      return "anonymous";
    }
  };

  const getClientPlatform = () => {
    if (isCompanionApp()) return "windows-app";
    if (isNativeMobileApp()) return "mobile";
    const ua = typeof navigator !== "undefined" ? navigator.userAgent || "" : "";
    if (/iPhone|iPad|iPod|Android|Mobile/i.test(ua)) return "mobile";
    if (typeof window !== "undefined" && window.matchMedia(`(max-width: ${MOBILE_LAYOUT_MAX_WIDTH}px)`).matches) {
      return "mobile";
    }
    return "desktop-web";
  };

  const authHeaders = (tokenOverride) => {
    const token = normalizeAccessToken(tokenOverride ?? accessToken);
    return {
      "X-Access-Token": token,
      "X-Client-Platform": getClientPlatform(),
    };
  };

  const saveAccessToken = (token) => {
    setAccessToken(token);
    try {
      window.localStorage.setItem("inspiretech_access_token", token);
    } catch {
      // localStorage unavailable — token just won't persist across reloads
    }
  };

  const clearAccessToken = () => {
    setAccessToken("");
    setVoiceChangerAccess(false);
    setBackgroundChangerAccess(false);
    setTierAccessLoaded(false);
    try {
      window.localStorage.removeItem("inspiretech_access_token");
    } catch {
      // ignore
    }
  };

  // --- Real credit balance state (sourced from the ledger backend) ---
  const [credits, setCredits] = useState(0);
  const [creditsLoaded, setCreditsLoaded] = useState(false);
  const [voiceChangerAccess, setVoiceChangerAccess] = useState(false);
  const [backgroundChangerAccess, setBackgroundChangerAccess] = useState(false);
  const [tierAccessLoaded, setTierAccessLoaded] = useState(false);
  const [allowPurchase, setAllowPurchase] = useState(true);
  const [isTrialAccount, setIsTrialAccount] = useState(false);
  const [ledgerUnreachable, setLedgerUnreachable] = useState(false);
  const [networkQuality, setNetworkQuality] = useState({
    level: NETWORK_QUALITY.UNKNOWN,
    latencyMs: null,
    message: "Checking connection…",
    checkedAt: 0,
  });
  const [networkChecked, setNetworkChecked] = useState(false);
  const [sessionCreditsUsed, setSessionCreditsUsed] = useState(0);
  const [showAddCredits, setShowAddCredits] = useState(false);
  const [selectedTopUp, setSelectedTopUp] = useState(null);
  const [checkoutContactError, setCheckoutContactError] = useState("");
  const [isPoppedOut, setIsPoppedOut] = useState(false);
  const [mobileOutputFocus, setMobileOutputFocus] = useState(false);
  const [theaterControlsVisible, setTheaterControlsVisible] = useState(true);
  const [mobileControlsOpen, setMobileControlsOpen] = useState(false);
  const [isMobileLayout, setIsMobileLayout] = useState(() =>
    typeof window !== "undefined"
      ? window.matchMedia(`(max-width: ${MOBILE_LAYOUT_MAX_WIDTH}px)`).matches
      : false
  );
  const isMobileWebStudio = isMobileLayout && !companionToolbar;
  const proStudioShell = !isMobileLayout && !isMobileWebStudio;
  const studioNavItems = studioNavSections(companionToolbar);
  const pipSupported = typeof document !== "undefined" && document.pictureInPictureEnabled;
  const outputTheaterSupported = typeof document !== "undefined";

  const localVideoRef = useRef(null);
  const outputVideoRef = useRef(null);
  const outputCaptureVideoRef = useRef(null);
  const outputStreamSyncTimerRef = useRef(null);
  const companionCanvasRef = useRef(null);
  const companionCaptureIntervalRef = useRef(null);
  const companionAudioRef = useRef(null);
  const desktopCaptureFrameRef = useRef(null); // requestAnimationFrame id, only used inside the Electron shell
  const fileInputRef = useRef(null);
  const referenceSlotInputRef = useRef(null);
  const pendingReferenceSlotRef = useRef(0);
  const localStreamRef = useRef(null);
  const viduControllerRef = useRef(null);
  const sceneDataUriCacheRef = useRef(new Map());
  const referenceImageRefId = useRef(null);
  const referenceImageSourceRef = useRef(null);
  const referenceBoundToFileRef = useRef(null);
  const referenceUploadGenerationRef = useRef(0);
  const imagePreviewUrlRef = useRef(null);
  const fpsIntervalRef = useRef(null);
  const outputMetricsRef = useRef({ frameTimes: [] });
  const clockTimerRef = useRef(null); // the local 5-min UX countdown (not billing)
  const heartbeatTimerRef = useRef(null); // the real billing tick, talking to the server
  const billingSessionIdRef = useRef(null);
  const billingCreditsStartRef = useRef(0);
  const creditsRef = useRef(0);
  const isTrialAccountRef = useRef(false);
  const allowPurchaseRef = useRef(true);
  const sessionCreditsUsedRef = useRef(0);
  const heartbeatFailCountRef = useRef(0);
  const heartbeatInFlightRef = useRef(false);
  const decartGenerationSecondsRef = useRef(0);
  const decartSecondsAtBillingStartRef = useRef(0);
  const billingStartInFlightRef = useRef(false);
  const billingEndInFlightRef = useRef(null);
  const billingOpenFallbackRef = useRef(null);
  const transformOutputReadyRef = useRef(false);
  const firstFrameBillingCancelRef = useRef(null);
  const connectAttemptRef = useRef(0);
  const theaterControlsTimerRef = useRef(null);
  const creditSectionRef = useRef(null);
  const startInProgressRef = useRef(false);
  const isRunningRef = useRef(false);
  const mobileOutputFocusRef = useRef(false);
  const isMobileLayoutRef = useRef(
    typeof window !== "undefined"
      ? window.matchMedia(`(max-width: ${MOBILE_LAYOUT_MAX_WIDTH}px)`).matches
      : false
  );
  const nativeVideoFullscreenRef = useRef(false);
  const trialSessionCapRef = useRef(0);
  const preparedReferenceFileRef = useRef(null);
  const referenceDataUriCacheRef = useRef({ file: null, enhance: null, promise: null });
  const stopTransformationRef = useRef(() => {});

  const setRunningState = (value) => {
    isRunningRef.current = value;
    setIsRunning(value);
  };

  const setMobileTheaterFocus = (value) => {
    mobileOutputFocusRef.current = value;
    setMobileOutputFocus(value);
  };

  const shouldUseMobileTheater = () =>
    isMobileLayoutRef.current || isMobileUserAgent();

  // --- Voice changer refs ---
  const voiceChangerActiveRef = useRef(false);
  const voiceRecorderRef = useRef(null);
  const audioContextRef = useRef(null);
  const voiceDestinationRef = useRef(null);
  const voiceSessionRef = useRef(null);
  const analyserRef = useRef(null);
  const voiceLevelIntervalRef = useRef(null);
  const chunkHadSpeechRef = useRef(false);
  const speechSamplesInChunkRef = useRef(0);
  const chunkSampleChecksRef = useRef(0);
  const noiseFloorRef = useRef(0.005); // adaptive ambient-noise estimate, updated continuously while quiet
  const rtcSocketRef = useRef(null);
  const rtcWorkletNodeRef = useRef(null);
  const rtcMicSourceRef = useRef(null);
  const voiceRtUrlRef = useRef(VOICE_RT_URL); // synced from ledger; fallback to build-time VITE_VOICE_RT_URL
  const voicePreviewAudioRef = useRef(null);
  const voicePreviewObjectUrlRef = useRef(null);

  const getCameraTargetSize = () => {
    const { virtualWidth, virtualHeight } = getOutputQualityConfig(outputQuality);
    if (isMobileLayout || isMobileUserAgent()) {
      return { width: Math.min(virtualWidth, virtualHeight), height: Math.max(virtualWidth, virtualHeight) };
    }
    return { width: virtualWidth, height: virtualHeight };
  };

  const buildVideoConstraints = (deviceId, { strictDevice = false, relaxed = false } = {}) => {
    const { width: targetWidth, height: targetHeight } = getCameraTargetSize();
    const constraints = {
      frameRate: relaxed ? { ideal: 30 } : { ideal: 30, max: 30 },
      width: relaxed ? { ideal: targetWidth } : { ideal: targetWidth, max: targetWidth },
      height: relaxed ? { ideal: targetHeight } : { ideal: targetHeight, max: targetHeight },
    };
    if ((isMobileLayout || isMobileUserAgent()) && !deviceId) {
      constraints.facingMode = "user";
    }
    if (deviceId) {
      constraints.deviceId = strictDevice ? { exact: deviceId } : { ideal: deviceId };
    }
    return constraints;
  };

  const applyStableVideoTrackSettings = (track) => {
    if (!track?.applyConstraints) return;
    const { width: targetWidth, height: targetHeight } = getCameraTargetSize();
    track
      .applyConstraints({
        frameRate: { ideal: 30, max: 30 },
        width: { ideal: targetWidth },
        height: { ideal: targetHeight },
      })
      .catch(() => {});
  };

  const buildAudioConstraints = (deviceId) => {
    const base = {
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
    };
    if (deviceId) {
      return { ...base, deviceId: { ideal: deviceId } };
    }
    return base;
  };

  const refreshMediaDevices = async () => {
    if (!navigator.mediaDevices?.enumerateDevices) return;
    try {
      const previousVideoId = selectedVideoDeviceIdRef.current;
      const previousVideoLabel = selectedVideoDeviceLabelRef.current;
      const previousAudioId = selectedAudioDeviceIdRef.current;
      const previousAudioLabel = audioDevices.find((d) => d.deviceId === previousAudioId)?.label || "";

      const devices = await navigator.mediaDevices.enumerateDevices();
      const videoInputs = devices.filter((device) => device.kind === "videoinput");
      const audioInputs = devices.filter((device) => device.kind === "audioinput");
      setVideoDevices(videoInputs);
      setAudioDevices(audioInputs);

      if (previousVideoLabel) {
        const remappedVideo = videoInputs.find(
          (device) => device.label && device.label === previousVideoLabel
        );
        if (remappedVideo && remappedVideo.deviceId !== previousVideoId) {
          selectedVideoDeviceIdRef.current = remappedVideo.deviceId;
          setSelectedVideoDeviceId(remappedVideo.deviceId);
        }
      }

      if (previousAudioLabel) {
        const remappedAudio = audioInputs.find(
          (device) => device.label && device.label === previousAudioLabel
        );
        if (remappedAudio && remappedAudio.deviceId !== previousAudioId) {
          selectedAudioDeviceIdRef.current = remappedAudio.deviceId;
          setSelectedAudioDeviceId(remappedAudio.deviceId);
        }
      }
    } catch (err) {
      console.warn("Could not enumerate media devices:", err);
    }
  };

  const refreshVideoDevices = refreshMediaDevices;

  const openCameraStream = async (deviceId, { includeAudio } = {}) => {
    // During native calls, CallAudioClient owns the microphone exclusively. Camera
    // prime/open must be video-only so stopping primed tracks never resets the mic session.
    const includeMicrophone = includeAudio !== undefined
      ? includeAudio
      : (!nativeCallActiveRef.current && (!isMobileLayout || mobileMicEnabled));
    const audio = includeMicrophone ? buildAudioConstraints(selectedAudioDeviceIdRef.current) : false;
    if (!deviceId) {
      return navigator.mediaDevices.getUserMedia({
        ...(includeMicrophone ? { audio } : {}),
        video: buildVideoConstraints(""),
      });
    }

    try {
      return await navigator.mediaDevices.getUserMedia({
        ...(includeMicrophone ? { audio } : {}),
        video: buildVideoConstraints(deviceId, { strictDevice: true }),
      });
    } catch (err) {
      if (err?.name !== "OverconstrainedError" && err?.name !== "NotFoundError") {
        throw err;
      }
      // Same device, looser resolution — still keep deviceId exact so we don't fall back to DroidCam.
      return navigator.mediaDevices.getUserMedia({
        ...(includeMicrophone ? { audio } : {}),
        video: buildVideoConstraints(deviceId, { strictDevice: true, relaxed: true }),
      });
    }
  };

  useEffect(() => {
    refreshMediaDevices();
    const mediaDevices = navigator.mediaDevices;
    if (!mediaDevices?.addEventListener) return undefined;
    mediaDevices.addEventListener("devicechange", refreshMediaDevices);
    return () => mediaDevices.removeEventListener("devicechange", refreshMediaDevices);
  }, []);

  useEffect(() => {
    if (!selectedFile) setUseReferenceBackground(false);
  }, [selectedFile]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    window.localStorage.setItem(OUTPUT_QUALITY_STORAGE_KEY, outputQuality);
  }, [outputQuality]);

  const stopLocalVideoStream = () => {
    if (localStreamRef.current) {
      localStreamRef.current.getTracks().forEach((track) => track.stop());
      localStreamRef.current = null;
    }
    if (localVideoRef.current) {
      localVideoRef.current.srcObject = null;
    }
    setCameraActive(false);
    setMirrorLocalPreview(false);
  };

  // --- Fetch the real balance on load, and handle returning from Flutterwave Checkout ---
  useEffect(() => {
    if (!accessToken || !sessionReady) return;
    refreshBalance();

    const hashQuery = window.location.hash.includes("?")
      ? window.location.hash.slice(window.location.hash.indexOf("?") + 1)
      : "";
    const params = new URLSearchParams(window.location.search || hashQuery);
    const checkoutResult = params.get("checkout");
    const paymentStatus = params.get("status");
    const reference =
      params.get("tx_ref") || params.get("reference") || params.get("trxref");
    const transactionId = params.get("transaction_id");

    if (checkoutResult || reference || paymentStatus) {
      const cleanPath = window.location.pathname + window.location.hash.split("?")[0];
      window.history.replaceState({}, "", cleanPath);

      if ((checkoutResult === "success" || paymentStatus === "successful") && reference) {
        setStatus("PAYMENT RECEIVED — VERIFYING...");
        verifyPurchase(reference, transactionId);
      } else if (checkoutResult === "cancel" || paymentStatus === "cancelled") {
        setStatus("CHECKOUT CANCELLED");
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [accessToken, sessionReady]);

  // Trial accounts: open purchase panel when credits hit zero (checkout stays locked → WhatsApp CTA).
  useEffect(() => {
    if (!creditsLoaded) return;
    if (isTrialAccount && !allowPurchase && credits <= 0) {
      setShowAddCredits(true);
    }
  }, [creditsLoaded, isTrialAccount, allowPurchase, credits]);

  // Validate a saved token once before entering the studio (avoids 401 poll spam).
  useEffect(() => {
    if (!accessToken) {
      setSessionReady(true);
      return undefined;
    }
    if (gateJustAuthenticatedRef.current) {
      gateJustAuthenticatedRef.current = false;
      return undefined;
    }

    let cancelled = false;
    setSessionReady(false);
    accessCheckPausedRef.current = false;

    (async () => {
      const validation = await validateAccessToken(accessToken);
      if (cancelled) return;
      if (!validation.ok) {
        handleTokenRejected(validation.error);
        return;
      }
      setCredits(validation.credits);
      setCreditsLoaded(true);
      syncTierAccessFromLedger(validation);
      setLedgerUnreachable(false);
      setSessionReady(true);
      await reportPresence(accessToken);
    })();

    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [accessToken]);

  // Desktop app: if the user already has a saved token but drivers were never
  // installed (e.g. migrated from web), install them on load.
  useEffect(() => {
    if (!accessToken || !sessionReady || !isCompanionApp()) return;
    let cancelled = false;

    (async () => {
      try {
        await runCompanionDriverSetup({ forceReinstall: false, fromGate: false });
        if (!cancelled) {
          setDriverSetupFailed(false);
          setStatus("SYSTEM STANDBY");
        }
      } catch (err) {
        if (!cancelled) {
          setDriverSetupFailed(true);
          setStatus(`DRIVER SETUP FAILED: ${err.message}`);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [accessToken, sessionReady]);

  const syncCompanionDriverStatus = (status) => {
    if (!status) return;
    setDriverCameraInstalled(status.cameraInstalled ?? null);
    setDriverAudioInstalled(status.audioInstalled ?? null);
    setVbCableBundled(status.vbCableBundled ?? null);
  };

  useEffect(() => {
    if (!isCompanionApp()) return undefined;
    let cancelled = false;
    window.inspiretechCompanion
      ?.getSetupStatus?.()
      .then((status) => {
        if (!cancelled) syncCompanionDriverStatus(status);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [driverSetupBusy, driverSetupFailed]);

  const showShellUpdateAvailable = (payload, { ignoreSnooze = false } = {}) => {
    if (!ignoreSnooze) {
      let snoozedUntil = 0;
      try {
        snoozedUntil = Number(window.localStorage.getItem("inspiretech_update_snooze_until") || 0);
      } catch {
        // ignore
      }
      if (Date.now() < snoozedUntil) return false;
    }

    appUpdateResolvedRef.current = true;
    setAppUpdateInfo(payload);
    setAppUpdatePhase("available");
    setAppUpdateProgress(0);
    setAppUpdateError("");
    setAppUpdateOpen(true);
    return true;
  };

  const runWebShellUpdateFallback = async (currentVersion, { manual = false } = {}) => {
    let version = String(currentVersion || "").trim();
    if (!version) {
      try {
        version = String((await window.inspiretechCompanion?.getAppVersion?.()) || "").trim();
      } catch {
        version = "";
      }
    }
    if (!version) return false;

    try {
      const release = await checkForNewerShellRelease(version);
      if (!release) {
        if (manual) {
          appUpdateResolvedRef.current = true;
          setAppUpdateInfo({ currentVersion: version });
          setAppUpdatePhase("not-available");
          setAppUpdateOpen(true);
        }
        return false;
      }

      return showShellUpdateAvailable(
        {
          version: release.version,
          currentVersion: version,
          releaseNotes: release.releaseNotes,
          releaseDate: release.releaseDate,
          downloadUrl: release.downloadUrl,
          releasePageUrl: release.releasePageUrl,
          mode: "manual",
          webFallback: true,
        },
        { ignoreSnooze: manual }
      );
    } catch (err) {
      if (manual) {
        appUpdateResolvedRef.current = true;
        setAppUpdateBusy(false);
        setAppUpdateError(String(err.message || err));
        setAppUpdateOpen(true);
      }
      return false;
    }
  };

  const handleManualAppUpdateCheck = async () => {
    const companion = window.inspiretechCompanion;
    if (!companion?.checkForUpdates) return;

    appUpdateManualCheckRef.current = true;
    appUpdateResolvedRef.current = false;
    setAppUpdateBusy(false);
    setAppUpdateError("");
    setAppUpdatePhase("checking");
    setAppUpdateInfo({ currentVersion: desktopAppVersion });
    setAppUpdateOpen(true);

    try {
      await companion.checkForUpdates();
    } catch {
      // Errors are surfaced via update events or the web fallback below.
    }

    window.setTimeout(async () => {
      if (appUpdateResolvedRef.current) {
        appUpdateManualCheckRef.current = false;
        return;
      }
      await runWebShellUpdateFallback(desktopAppVersion, { manual: true });
      appUpdateManualCheckRef.current = false;
    }, 1200);
  };

  // Desktop app: check GitHub / electron-updater for a newer shell build.
  useEffect(() => {
    if (!isCompanionApp()) return undefined;
    const companion = window.inspiretechCompanion;
    if (!companion?.onUpdateEvent) return undefined;

    companion.getAppVersion?.().then((version) => {
      if (version) setDesktopAppVersion(String(version));
    });

    const unsubscribe = companion.onUpdateEvent((payload) => {
      if (!payload?.event) return;

      if (payload.event === "checking") {
        setAppUpdateError("");
        return;
      }

      if (payload.event === "available") {
        const ignoreSnooze = appUpdateManualCheckRef.current;
        showShellUpdateAvailable(payload, { ignoreSnooze });
        return;
      }

      if (payload.event === "not-available") {
        if (appUpdateManualCheckRef.current) {
          return;
        }
        appUpdateResolvedRef.current = true;
        void runWebShellUpdateFallback(desktopAppVersion || payload.version);
        return;
      }

      if (payload.event === "progress") {
        appUpdateResolvedRef.current = true;
        setAppUpdatePhase("downloading");
        setAppUpdateProgress(Math.max(0, Math.min(100, Number(payload.percent) || 0)));
        return;
      }

      if (payload.event === "downloaded") {
        appUpdateResolvedRef.current = true;
        setAppUpdatePhase("downloaded");
        setAppUpdateBusy(false);
        setAppUpdateProgress(100);
        return;
      }

      if (payload.event === "error") {
        appUpdateResolvedRef.current = true;
        setAppUpdateBusy(false);
        setAppUpdateError(String(payload.message || "Update check failed"));
        if (appUpdateManualCheckRef.current) {
          setAppUpdateOpen(true);
        }
      }
    });

    companion.checkForUpdates?.().catch(() => {});

    return unsubscribe;
  }, [desktopAppVersion]);

  // Idle access check: catches admin revoke/delete while the user is on the page.
  useEffect(() => {
    if (!accessToken || !sessionReady) return undefined;

    const TOKEN_POLL_MS = 2000;
    const checkAccess = () => {
      refreshBalance();
    };

    checkAccess();
    const interval = setInterval(checkAccess, TOKEN_POLL_MS);

    const onVisible = () => {
      if (document.visibilityState === "visible") checkAccess();
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", checkAccess);

    return () => {
      clearInterval(interval);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", checkAccess);
    };
  }, [accessToken, sessionReady]);

  useEffect(() => {
    creditsRef.current = credits;
  }, [credits]);

  useEffect(() => {
    isTrialAccountRef.current = isTrialAccount;
  }, [isTrialAccount]);

  useEffect(() => {
    allowPurchaseRef.current = allowPurchase;
  }, [allowPurchase]);

  // Closing the tab/window without Stop can leave a Vidu session open —
  // tear down the full live pipeline on page hide.
  useEffect(() => {
    const cleanupLiveSession = () => {
      if (isRunningRef.current || billingSessionIdRef.current) {
        stopTransformationRef.current();
      }
    };

    window.addEventListener("pagehide", cleanupLiveSession);
    window.addEventListener("beforeunload", cleanupLiveSession);
    return () => {
      window.removeEventListener("pagehide", cleanupLiveSession);
      window.removeEventListener("beforeunload", cleanupLiveSession);
    };
  }, []);

  // --- Electron desktop shell integration (no-op in the normal web app) ---
  // window.inspireTechDesktop only exists when this page is running inside
  // inspiretech-desktop's Electron wrapper (see preload.js there). In a
  // regular browser tab this whole effect does nothing — the check at the
  // top bails out immediately, so this can't affect normal web usage.
  useEffect(() => {
    if (!window.inspireTechDesktop?.isElectron) return;

    const TARGET_FPS = 24;
    const frameIntervalMs = 1000 / TARGET_FPS;
    let lastFrameTime = 0;
    let canvas = null;
    let ctx = null;

    const drawFrame = (now) => {
      if (!outputVideoRef.current || !ctx) return;
      if (now - lastFrameTime >= frameIntervalMs) {
        lastFrameTime = now;
        drawVideoFrame(ctx, outputVideoRef.current, canvas.width, canvas.height, "cover");
        const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
        window.inspireTechDesktop.sendFrame(imageData.data.buffer);
      }
      desktopCaptureFrameRef.current = requestAnimationFrame(drawFrame);
    };

    const startCapture = async () => {
      const video = outputVideoRef.current;
      if (!video) return;
      const { virtualWidth: width, virtualHeight: height } = getOutputQualityConfig(outputQuality);

      await window.inspireTechDesktop.startVirtualCam(width, height, TARGET_FPS);

      canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      ctx = canvas.getContext("2d", { willReadFrequently: true });

      desktopCaptureFrameRef.current = requestAnimationFrame(drawFrame);
    };

    const stopCapture = () => {
      if (desktopCaptureFrameRef.current) {
        cancelAnimationFrame(desktopCaptureFrameRef.current);
        desktopCaptureFrameRef.current = null;
      }
      window.inspireTechDesktop.stopVirtualCam();
    };

    if (isRunning) {
      startCapture();
    } else {
      stopCapture();
    }

    return () => stopCapture();
  }, [isRunning, outputQuality]);

  // Keep the button label in sync if the user closes the PiP window
  // directly (its own native close control) rather than clicking our button.
  useEffect(() => {
    const video = outputVideoRef.current;
    if (!video) return;
    const onEnter = () => setIsPoppedOut(true);
    const onLeave = () => setIsPoppedOut(false);
    video.addEventListener("enterpictureinpicture", onEnter);
    video.addEventListener("leavepictureinpicture", onLeave);
    return () => {
      video.removeEventListener("enterpictureinpicture", onEnter);
      video.removeEventListener("leavepictureinpicture", onLeave);
    };
  }, []);

  useEffect(() => {
    if (typeof window === "undefined") return undefined;
    const mediaQuery = window.matchMedia(`(max-width: ${MOBILE_LAYOUT_MAX_WIDTH}px)`);
    const syncLayout = (event) => {
      setIsMobileLayout(event.matches);
      if (!event.matches) setMobileControlsOpen(true);
    };
    syncLayout(mediaQuery);
    mediaQuery.addEventListener("change", syncLayout);
    return () => mediaQuery.removeEventListener("change", syncLayout);
  }, []);

  useEffect(() => {
    isMobileLayoutRef.current = isMobileLayout;
  }, [isMobileLayout]);

  useEffect(() => {
    if (isMobileLayout && isRunning) {
      setMobileControlsOpen(false);
    } else if (isMobileLayout && !isRunning) {
      setMobileControlsOpen(true);
    }
  }, [isMobileLayout, isRunning]);

  useEffect(() => {
    if (!isMobileWebStudio || !showAddCredits) return;
    setMobileBackTarget(mobileWorkspace === "credits" ? "dashboard" : mobileWorkspace);
    setShowAddCredits(false);
    setMobileTab("credits");
    setMobileWorkspace("credits");
    window.scrollTo({ top: 0, behavior: "auto" });
  }, [showAddCredits, isMobileWebStudio, mobileWorkspace]);

  const THEATER_CONTROLS_HIDE_MS = 3500;

  const clearTheaterControlsTimer = () => {
    if (theaterControlsTimerRef.current) {
      clearTimeout(theaterControlsTimerRef.current);
      theaterControlsTimerRef.current = null;
    }
  };

  const scheduleTheaterControlsHide = () => {
    clearTheaterControlsTimer();
    theaterControlsTimerRef.current = setTimeout(() => {
      setTheaterControlsVisible(false);
    }, THEATER_CONTROLS_HIDE_MS);
  };

  const revealTheaterControls = () => {
    setTheaterControlsVisible(true);
    scheduleTheaterControlsHide();
  };

  const enterOutputTheater = async ({ silent = false, force = false, requireStream = true } = {}) => {
    if (!force && !isRunningRef.current) {
      if (!silent) setStatus("START TRANSFORMATION FIRST — THEN TAP FULL SCREEN");
      return false;
    }
    const video = outputVideoRef.current;
    if (requireStream && !video?.srcObject) {
      if (!silent) setStatus("WAITING FOR VIDEO — TRY AGAIN IN A MOMENT");
      return false;
    }
    if (mobileOutputFocusRef.current) return true;
    setMobileTheaterFocus(true);
    setTheaterControlsVisible(true);
    scheduleTheaterControlsHide();
    try {
      document.documentElement.style.overflow = "hidden";
      document.body.style.overflow = "hidden";
    } catch {
      // ignore
    }
    return true;
  };

  const exitOutputTheater = async () => {
    setMobileTheaterFocus(false);
    setIsPoppedOut(false);
    clearTheaterControlsTimer();
    setTheaterControlsVisible(true);
    try {
      document.documentElement.style.overflow = "";
      document.body.style.overflow = "";
      if (document.pictureInPictureElement) await document.exitPictureInPicture();
      if (document.fullscreenElement) await document.exitFullscreen();
      const video = outputVideoRef.current;
      if (video?.webkitDisplayingFullscreen) {
        video.webkitExitFullscreen?.();
      }
    } catch {
      // ignore
    }
  };

  const toggleOutputTheater = async () => {
    if (mobileOutputFocus) {
      await exitOutputTheater();
    } else {
      await enterOutputTheater();
    }
  };

  // Keep alias used elsewhere in this file.
  const exitMobileTheater = exitOutputTheater;

  // Desktop PiP / fullscreen theater handler.
  const handlePopOutVideo = async () => {
    try {
      if (isMobileLayout || !pipSupported) {
        await toggleOutputTheater();
        return;
      }
      if (document.pictureInPictureElement || mobileOutputFocus) {
        await exitOutputTheater();
      } else if (outputVideoRef.current) {
        await outputVideoRef.current.requestPictureInPicture();
      }
    } catch (err) {
      console.error("Picture-in-Picture failed:", err);
      setStatus(`POP-OUT FAILED: ${err.message}`);
    }
  };

  useEffect(() => {
    if (!isRunning && mobileOutputFocus) {
      exitOutputTheater();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isRunning]);

  useEffect(() => {
    if (!mobileOutputFocus && isRunningRef.current) {
      setElapsedSeconds(elapsedSecondsRef.current || 0);
    }
  }, [mobileOutputFocus]);

  // Mobile: auto edge-to-edge output when live (no manual full-screen tap).
  useEffect(() => {
    if (suppressMobileTheaterRef.current || !shouldUseMobileTheater() || !isRunning || mobileOutputFocus) return undefined;
    let cancelled = false;
    const tryAutoTheater = () => {
      if (cancelled || mobileOutputFocusRef.current || !isRunningRef.current) return true;
      void enterOutputTheater({ silent: true, force: true, requireStream: false });
      return mobileOutputFocusRef.current;
    };
    if (tryAutoTheater()) return undefined;
    const interval = setInterval(() => {
      if (tryAutoTheater()) clearInterval(interval);
    }, 200);
    const timeout = setTimeout(() => clearInterval(interval), 15000);
    return () => {
      cancelled = true;
      clearInterval(interval);
      clearTimeout(timeout);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isMobileLayout, isRunning, mobileOutputFocus]);

  useEffect(() => {
    const video = outputVideoRef.current;
    if (!video) return undefined;
    const onNativeFullscreenBegin = () => {
      nativeVideoFullscreenRef.current = true;
    };
    const onNativeFullscreenEnd = () => {
      if (!nativeVideoFullscreenRef.current) return;
      nativeVideoFullscreenRef.current = false;
      setMobileTheaterFocus(false);
      try {
        document.documentElement.style.overflow = "";
        document.body.style.overflow = "";
      } catch {
        // ignore
      }
    };
    video.addEventListener("webkitbeginfullscreen", onNativeFullscreenBegin);
    video.addEventListener("webkitendfullscreen", onNativeFullscreenEnd);
    return () => {
      video.removeEventListener("webkitbeginfullscreen", onNativeFullscreenBegin);
      video.removeEventListener("webkitendfullscreen", onNativeFullscreenEnd);
    };
  }, [isRunning]);

  useEffect(() => () => clearTheaterControlsTimer(), []);

  const reportPresence = async (tokenOverride) => {
    const token = normalizeAccessToken(tokenOverride || accessToken);
    if (!token) return;
    try {
      const res = await fetch(`${LEDGER_URL}/api/presence`, {
        method: "POST",
        headers: {
          "X-Access-Token": token,
          "X-Client-Platform": getClientPlatform(),
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          clientId: getClientId(),
          platform: getClientPlatform(),
          isTransforming: Boolean(isRunning),
          sessionId: billingSessionIdRef.current,
        }),
      });
      if (res.status === 401) {
        handleTokenRejected("Your access token was deleted or is no longer valid. Please sign in again.");
        return;
      }
      if (res.status === 403) {
        handleTokenRejected(
          await readRejectedMessage(
            res,
            "Your access has been revoked. If you think this is a mistake, message us on WhatsApp below."
          )
        );
      }
    } catch {
      // ignore network errors
    }
  };

  // Tell the ledger which device is online (mobile browser, desktop browser, or Windows app).
  useEffect(() => {
    if (!accessToken) return undefined;

    reportPresence();
    const interval = setInterval(() => reportPresence(), 10000);

    const onVisible = () => {
      if (document.visibilityState === "visible") reportPresence();
    };
    const onFocus = () => reportPresence();
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", onFocus);

    return () => {
      clearInterval(interval);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", onFocus);
    };
  }, [accessToken, isRunning]);

  useEffect(() => {
    if (!accessToken || !sessionReady || isRunning) return undefined;

    let cancelled = false;
    const probeNetwork = async () => {
      const result = await assessNetworkQuality({ ledgerUrl: LEDGER_URL });
      if (!cancelled) {
        setNetworkQuality(result);
        setNetworkChecked(true);
      }
    };

    probeNetwork();
    const interval = setInterval(probeNetwork, 15000);
    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, [accessToken, sessionReady, isRunning]);

  // Voice changer (1,000+) and background changer (2,000+) are tier-gated separately.
  useEffect(() => {
    if (!tierAccessLoaded) return;
    if (!voiceChangerAccess) setVoiceChangerEnabled(false);
    if (!backgroundChangerAccess) setUseReferenceBackground(false);
  }, [voiceChangerAccess, backgroundChangerAccess, tierAccessLoaded]);

  // Load the voice list once, right after the token is accepted.
  useEffect(() => {
    if (!accessToken || !voiceChangerAccess) return;
    setVoicesLoading(true);
    (async () => {
      try {
        const res = await fetch(`${LEDGER_URL}/api/voice/voices`, { headers: authHeaders() });
        const data = await res.json().catch(() => ({}));
        // Note: a 401/403 here is NOT necessarily your app access token being
        // invalid/revoked (the /api/credits poll elsewhere already handles
        // that case and logs you out). This endpoint can also return 401 if
        // ElevenLabs itself rejects the configured ELEVENLABS_API_KEY — a
        // completely different problem, so it's shown here rather than hidden.
        if (res.ok && Array.isArray(data.voices)) {
          setVoices(data.voices);
          if (data.voices.length === 0) {
            setVoiceLoadError("Your ElevenLabs account has no voices available.");
          } else {
            setVoiceLoadError("");
            if (!selectedVoiceId) setSelectedVoiceId(data.voices[0].voice_id);
          }
        } else if (res.status === 403 && data.voiceChanger === false) {
          syncTierAccessFromLedger(data);
          setVoiceLoadError(data.error || VOICE_UPGRADE_MESSAGE);
        } else {
          setVoiceLoadError(data.error || `Could not load voices (server responded ${res.status})`);
        }
      } catch (err) {
        console.error("Could not load voice list:", err);
        setVoiceLoadError("Could not reach the voice changer backend");
      } finally {
        setVoicesLoading(false);
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [accessToken, voiceChangerAccess]);

  // Load the real-time engine's voice list only when that engine is
  // actually selected (no point minting tickets/hitting voice-rt-server
  // otherwise) — needs a ticket from ledger-backend first, then asks
  // voice-rt-server directly for whatever voice folders are on its volume.
  useEffect(() => {
    if (!accessToken || !voiceChangerAccess || voiceEngine !== "realtime") return;
    setRtcVoicesLoading(true);
    setRtcLoadError("");
    (async () => {
      try {
        const res = await fetch(`${LEDGER_URL}/api/voice/rtc-voices`, { headers: authHeaders() });
        const data = await res.json().catch(() => ({}));
        if (res.status === 401) {
          handleTokenRejected("Your access token was rejected. Please re-enter it.");
          return;
        }
        if (res.status === 403) {
          if (data.voiceChanger === false) {
            syncTierAccessFromLedger(data);
            setRtcLoadError(data.error || VOICE_UPGRADE_MESSAGE);
            return;
          }
          handleTokenRejected(data.error || "Your access has been revoked. If you think this is a mistake, message us on WhatsApp below.");
          return;
        }
        if (res.status === 402) {
          setCredits(data.credits ?? 0);
          setRtcLoadError("Out of credits — add credits to load real-time voices.");
          setShowAddCredits(true);
          return;
        }
        if (!res.ok) {
          setRtcLoadError(data.error || `Could not load real-time voices (ledger responded ${res.status})`);
          return;
        }
        if (typeof data.voiceRtUrl === "string" && data.voiceRtUrl) {
          voiceRtUrlRef.current = data.voiceRtUrl;
        }
        if (Array.isArray(data.voices)) {
          setRtcVoices(data.voices);
          if (Number.isFinite(data.frame_samples) && data.frame_samples > 0) {
            setRtcFrameSamples(data.frame_samples);
          }
          if (data.voices.length === 0) {
            setRtcLoadError("voice-rt-server is reachable but has no voice models — upload .pth files to the pod's /models volume.");
          } else {
            setRtcLoadError("");
            if (!rtcSelectedVoiceId) setRtcSelectedVoiceId(data.voices[0].voice_id);
          }
        } else {
          setRtcLoadError("Unexpected response from voice-rt-server voice list.");
        }
      } catch (err) {
        console.error("Could not load real-time voice list:", err);
        setRtcLoadError(`Could not reach ledger backend at ${LEDGER_URL} — is it running? (cd ledger-backend && npm start)`);
      } finally {
        setRtcVoicesLoading(false);
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [accessToken, voiceEngine]);

  const stopVoicePreview = () => {
    if (voicePreviewAudioRef.current) {
      voicePreviewAudioRef.current.pause();
      voicePreviewAudioRef.current = null;
    }
    if (voicePreviewObjectUrlRef.current) {
      URL.revokeObjectURL(voicePreviewObjectUrlRef.current);
      voicePreviewObjectUrlRef.current = null;
    }
  };

  const playVoicePreview = async () => {
    if (isRunning) return;
    stopVoicePreview();
    setVoicePreviewError("");

    const voiceId = voiceEngine === "realtime" ? rtcSelectedVoiceId : selectedVoiceId;
    if (!voiceId) {
      setVoicePreviewError("Select a voice first.");
      return;
    }

    setVoicePreviewLoading(true);
    try {
      if (voiceEngine === "elevenlabs") {
        const voice = voices.find((v) => v.voice_id === voiceId);
        if (!voice?.preview_url) {
          setVoicePreviewError("No preview clip for this ElevenLabs voice.");
          return;
        }
        const audio = new Audio(voice.preview_url);
        voicePreviewAudioRef.current = audio;
        audio.onended = () => {
          voicePreviewAudioRef.current = null;
        };
        await audio.play();
        return;
      }

      const res = await fetch(`${LEDGER_URL}/api/voice/rtc-preview/${encodeURIComponent(voiceId)}`, {
        headers: authHeaders(),
      });
      if (res.status === 401) return handleTokenRejected("Your access token was rejected. Please re-enter it.");
      if (res.status === 403) {
        const data = await res.json().catch(() => ({}));
        return handleTokenRejected(data.error || "Your access has been revoked. If you think this is a mistake, message us on WhatsApp below.");
      }
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setVoicePreviewError(data.error || `Preview failed (${res.status})`);
        return;
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      voicePreviewObjectUrlRef.current = url;
      const audio = new Audio(url);
      voicePreviewAudioRef.current = audio;
      audio.onended = () => {
        stopVoicePreview();
      };
      await audio.play();
    } catch (err) {
      console.error("Voice preview failed:", err);
      setVoicePreviewError("Could not play voice preview.");
    } finally {
      setVoicePreviewLoading(false);
    }
  };

  useEffect(() => () => stopVoicePreview(), []);

  // --- Desktop companion app bridge (optional) --------------------------
  // Completely inert in a normal browser tab — window.inspiretechCompanion
  // only exists when this app is loaded inside the InspireTech Companion
  // Electron app (see /companion-app), which is what feeds these frames
  // into a real system virtual camera via Unity Capture. Nothing here
  // affects regular web use at all.
  // Virtual cam feed is CPU-bound (full RGBA readback over IPC). Cap feed size at 720p
  // even at 1080p output - preview stays sharp; calling apps get smoother fps.
  const COMPANION_FEED_MAX_WIDTH = 1280;
  const COMPANION_FEED_MAX_HEIGHT = 720;
  const COMPANION_LIVE_FPS = 30;
  const COMPANION_LIVE_FPS_HEAVY = 24;
  const COMPANION_IDLE_FPS = 6;

  const getCompanionVirtualSize = () => {
    const { virtualWidth, virtualHeight } = getOutputQualityConfig(outputQuality);
    if (virtualWidth * virtualHeight <= COMPANION_FEED_MAX_WIDTH * COMPANION_FEED_MAX_HEIGHT) {
      return { width: virtualWidth, height: virtualHeight };
    }
    const scale = Math.min(
      COMPANION_FEED_MAX_WIDTH / virtualWidth,
      COMPANION_FEED_MAX_HEIGHT / virtualHeight
    );
    return {
      width: Math.max(2, Math.round((virtualWidth * scale) / 2) * 2),
      height: Math.max(2, Math.round((virtualHeight * scale) / 2) * 2),
    };
  };

  const getCompanionLiveFps = () => {
    const { width, height } = getCompanionVirtualSize();
    return width * height >= 1920 * 1080 ? COMPANION_LIVE_FPS_HEAVY : COMPANION_LIVE_FPS;
  };

  // Always feed InspireTech Camera: live transform when available, otherwise a blank
  // black frame with the camera name (Unity Capture's idle color is yellowish).
  useEffect(() => {
    if (typeof window === "undefined" || !window.inspiretechCompanion) return;

    const canvas = companionCanvasRef.current || document.createElement("canvas");
    companionCanvasRef.current = canvas;
    const { width, height } = getCompanionVirtualSize();
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d", { alpha: false, willReadFrequently: true });
    let cancelled = false;
    let intervalId = null;
    let rvfcHandle = null;
    let lastFps = 0;
    let hasLiveFrame = false;
    let pushing = false;
    let lastPushAt = 0;

    const cancelLiveSync = () => {
      const video = outputVideoRef.current;
      if (rvfcHandle != null && video?.cancelVideoFrameCallback) {
        try {
          video.cancelVideoFrameCallback(rvfcHandle);
        } catch {
          // ignore
        }
      }
      rvfcHandle = null;
    };

    const pushFrame = () => {
      if (cancelled || pushing || !window.inspiretechCompanion?.sendFrame || !ctx) return;
      const minDelta = 1000 / (isRunningRef.current ? getCompanionLiveFps() : COMPANION_IDLE_FPS);
      const now = performance.now();
      if (now - lastPushAt < minDelta - 2) return;
      pushing = true;
      lastPushAt = now;
      try {
        const video = outputVideoRef.current;
        const canDrawLive = Boolean(
          isRunningRef.current && video && video.readyState >= 2 && video.videoWidth > 0
        );
        if (canDrawLive) {
          drawVideoFrame(ctx, video, canvas.width, canvas.height, "cover", { fast: true });
          hasLiveFrame = true;
        } else if (!hasLiveFrame) {
          drawIdleVirtualCamFrame(ctx, canvas.width, canvas.height);
        }
        const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
        window.inspiretechCompanion.sendFrame(imageData.data.buffer);
      } catch (err) {
        console.warn("[InspireTech] Virtual camera frame push failed:", err);
      } finally {
        pushing = false;
      }
    };

    const scheduleLiveSync = () => {
      const video = outputVideoRef.current;
      if (!video?.requestVideoFrameCallback) {
        if (!intervalId) {
          intervalId = setInterval(pushFrame, 1000 / getCompanionLiveFps());
          companionCaptureIntervalRef.current = intervalId;
        }
        return;
      }
      cancelLiveSync();
      const onVideoFrame = () => {
        if (cancelled || !isRunningRef.current) return;
        pushFrame();
        if (outputVideoRef.current?.requestVideoFrameCallback) {
          rvfcHandle = outputVideoRef.current.requestVideoFrameCallback(onVideoFrame);
        }
      };
      rvfcHandle = video.requestVideoFrameCallback(onVideoFrame);
    };

    const syncCapture = (force = false) => {
      const live = isRunningRef.current;
      const fps = live ? getCompanionLiveFps() : COMPANION_IDLE_FPS;
      if (!force && fps === lastFps && (live ? rvfcHandle != null : intervalId)) return;
      lastFps = fps;

      if (live) {
        if (intervalId) {
          clearInterval(intervalId);
          intervalId = null;
          companionCaptureIntervalRef.current = null;
        }
        scheduleLiveSync();
        return;
      }

      cancelLiveSync();
      if (intervalId) clearInterval(intervalId);
      intervalId = setInterval(pushFrame, 1000 / fps);
      companionCaptureIntervalRef.current = intervalId;
    };

    const beginCapture = async () => {
      if (window.inspiretechCompanion.configureVirtualCam) {
        try {
          await window.inspiretechCompanion.configureVirtualCam({
            width,
            height,
            fps: getCompanionLiveFps(),
          });
        } catch (err) {
          console.warn("[InspireTech] Virtual camera configure failed:", err);
        }
      }
      if (cancelled) return;
      syncCapture(true);
      pushFrame();
    };

    const fpsWatch = setInterval(() => {
      if (!cancelled) syncCapture(false);
    }, 500);

    void beginCapture();

    return () => {
      cancelled = true;
      clearInterval(fpsWatch);
      cancelLiveSync();
      if (intervalId) clearInterval(intervalId);
      if (companionCaptureIntervalRef.current === intervalId) {
        companionCaptureIntervalRef.current = null;
      }
    };
  }, [outputQuality]);

  // Single place that handles "the server no longer accepts this token" —
  // covers both an invalid token (401) and a revoked one (403). Always safe
  // to call: stopTransformation() itself no-ops if nothing is running.
  const handleTokenRejected = (message) => {
    accessCheckPausedRef.current = true;
    stopTransformation();
    clearAccessToken();
    setSessionReady(true);
    setTokenError(message);
  };

  const readRejectedMessage = async (res, fallback) => {
    try {
      const data = await res.json();
      if (data?.error) return data.error;
    } catch {
      // ignore
    }
    return fallback;
  };

  const validateAccessToken = async (token) =>
    checkAccessToken(token, { clientPlatform: getClientPlatform() });

  const syncTierAccessFromLedger = (data) => {
    if (typeof data?.voiceChanger === "boolean" || typeof data?.premiumFeatures === "boolean") {
      setVoiceChangerAccess(Boolean(data.voiceChanger ?? data.premiumFeatures));
    }
    if (typeof data?.backgroundChanger === "boolean") {
      setBackgroundChangerAccess(data.backgroundChanger);
    } else if (typeof data?.voiceChanger === "boolean" || typeof data?.premiumFeatures === "boolean") {
      // Older ledger builds only expose voice tier — keep background locked until redeployed.
      setBackgroundChangerAccess(false);
    }
    if (typeof data?.allowPurchase === "boolean") {
      setAllowPurchase(data.allowPurchase);
    }
    if (typeof data?.isTrial === "boolean") {
      setIsTrialAccount(data.isTrial);
    }
    if (
      typeof data?.voiceChanger === "boolean" ||
      typeof data?.backgroundChanger === "boolean" ||
      typeof data?.premiumFeatures === "boolean" ||
      typeof data?.allowPurchase === "boolean"
    ) {
      setTierAccessLoaded(true);
    }
  };

  const openMobileTab = (tab) => {
    if (tab === "credits") {
      setMobileBackTarget(mobileWorkspace === "credits" ? "dashboard" : mobileWorkspace);
      setMobileTab("credits");
      setMobileWorkspace("credits");
    } else {
      setMobileTab(tab === "connect" ? "apps" : tab);
      setMobileWorkspace(tab === "connect" ? "connect" : tab);
    }
    window.scrollTo({ top: 0, behavior: "auto" });
  };

  const runCompanionDriverSetup = async ({
    skipVirtualMic = true,
    forceReinstall = false,
    fromGate = true,
  } = {}) => {
    const companion = window.inspiretechCompanion;
    if (!companion?.getSetupStatus || !companion?.installDrivers) {
      throw new Error(
        "Desktop driver bridge unavailable. Close and reopen InspireTech, or reinstall from the latest Windows installer."
      );
    }

    const status = await companion.getSetupStatus();
    if (!status.unityCaptureBundled) {
      throw new Error(
        "InspireTech Camera driver files are missing from this build. Download the latest installer from inspirestream.xyz."
      );
    }

    // Gate checkbox is the explicit user choice; saved state only applies on background retries.
    const skipAudio = fromGate ? skipVirtualMic : status.skipVirtualAudio;
    const needsCamera = forceReinstall || !status.cameraInstalled;
    const needsAudio =
      status.vbCableBundled && !skipAudio && (forceReinstall || !status.audioInstalled);

    if (!needsCamera && !needsAudio) {
      if (!status.setupComplete && companion.completeSetup) {
        await companion.completeSetup();
      }
      setDriverSetupFailed(false);
      return;
    }

    const installMessage = needsAudio
      ? "Installing InspireTech Camera and VB-Audio drivers — approve the Windows UAC prompts when they appear…"
      : "Installing InspireTech Camera — approve the Windows UAC prompt when it appears…";

    if (fromGate) {
      setGateSetupMessage(installMessage);
    } else {
      setStatus("INSTALLING DRIVERS — APPROVE UAC");
    }

    await companion.installDrivers({
      skipAudio,
      forceReinstall: forceReinstall || needsCamera,
    });
    if (companion.completeSetup) {
      await companion.completeSetup();
    }
    if (companion.startVirtualCamFeeder) {
      await companion.startVirtualCamFeeder();
    }
    setDriverSetupFailed(false);
  };

  const retryCompanionDriverSetup = async () => {
    if (driverSetupBusy || !isCompanionApp()) return;
    setDriverSetupBusy(true);
    setTokenError("");
    try {
      setStatus("RETRYING DRIVER SETUP — APPROVE UAC");
      await runCompanionDriverSetup({ forceReinstall: true, fromGate: false });
      const status = await window.inspiretechCompanion.getSetupStatus();
      syncCompanionDriverStatus(status);
      setStatus("SYSTEM STANDBY");
    } catch (err) {
      setDriverSetupFailed(true);
      setStatus(`DRIVER SETUP FAILED: ${err.message}`);
    } finally {
      setDriverSetupBusy(false);
    }
  };

  const installCompanionVbCable = async ({ forceReinstall = false } = {}) => {
    if (driverSetupBusy || !isCompanionApp()) return;
    const companion = window.inspiretechCompanion;
    if (!companion?.installAudioDriver) {
      setStatus("DRIVER SETUP FAILED: Desktop driver bridge unavailable.");
      return;
    }

    setDriverSetupBusy(true);
    setTokenError("");
    try {
      const before = await companion.getSetupStatus();
      if (!before?.vbCableBundled) {
        throw new Error(
          "VB-CABLE is not bundled in this desktop build. Download the latest InspireTech installer from inspirestream.xyz."
        );
      }

      setStatus(forceReinstall ? "REINSTALLING VB-CABLE — APPROVE UAC" : "INSTALLING VB-CABLE — APPROVE UAC");
      await companion.setSkipAudio?.(false);
      await companion.installAudioDriver({ forceReinstall });
      const status = await companion.getSetupStatus();
      syncCompanionDriverStatus(status);
      if (!status?.audioInstalled) {
        throw new Error(
          "VB-CABLE install did not finish. Approve UAC, complete the VB-CABLE wizard if it opened, then reboot Windows and try again."
        );
      }
      setDriverSetupFailed(false);
      setStatus("SYSTEM STANDBY");
    } catch (err) {
      setDriverSetupFailed(true);
      setStatus(`DRIVER SETUP FAILED: ${err.message}`);
    } finally {
      setDriverSetupBusy(false);
    }
  };

  const reinstallCompanionCamera = async () => {
    if (driverSetupBusy || !isCompanionApp()) return;
    setDriverSetupBusy(true);
    setTokenError("");
    try {
      setStatus("REINSTALLING CAMERA — APPROVE UAC");
      await runCompanionDriverSetup({ forceReinstall: true, fromGate: false, skipVirtualMic: true });
      const status = await window.inspiretechCompanion.getSetupStatus();
      syncCompanionDriverStatus(status);
      setDriverSetupFailed(false);
      setStatus("SYSTEM STANDBY");
    } catch (err) {
      setDriverSetupFailed(true);
      setStatus(`DRIVER SETUP FAILED: ${err.message}`);
    } finally {
      setDriverSetupBusy(false);
    }
  };

  const dismissAppUpdate = (hours = 24) => {
    try {
      window.localStorage.setItem(
        "inspiretech_update_snooze_until",
        String(Date.now() + hours * 60 * 60 * 1000)
      );
    } catch {
      // ignore
    }
    setAppUpdateOpen(false);
    setAppUpdateBusy(false);
  };

  const startAppUpdateDownload = async () => {
    const companion = window.inspiretechCompanion;
    if (appUpdateInfo?.webFallback && appUpdateInfo?.downloadUrl) {
      setAppUpdateBusy(true);
      setAppUpdateError("");
      setAppUpdatePhase("downloading");
      try {
        window.open(appUpdateInfo.downloadUrl, "_blank", "noopener,noreferrer");
        setAppUpdatePhase("downloaded");
        setAppUpdateBusy(false);
      } catch (err) {
        setAppUpdateBusy(false);
        setAppUpdatePhase("available");
        setAppUpdateError(String(err.message || err));
      }
      return;
    }
    if (!companion?.downloadUpdate) return;
    setAppUpdateBusy(true);
    setAppUpdateError("");
    setAppUpdatePhase("downloading");
    try {
      await companion.downloadUpdate();
    } catch (err) {
      setAppUpdateBusy(false);
      setAppUpdatePhase("available");
      setAppUpdateError(String(err.message || err));
    }
  };

  const restartForAppUpdate = async () => {
    try {
      await window.inspiretechCompanion?.installUpdate?.();
    } catch (err) {
      setAppUpdateError(String(err.message || err));
    }
  };

  const renderAppUpdateModal = () => {
    if (!isCompanionApp() || !appUpdateOpen) return null;

    if (appUpdatePhase === "checking") {
      const currentVersion = appUpdateInfo?.currentVersion || desktopAppVersion || "…";
      return (
        <div className="itc-update-overlay" role="dialog" aria-modal="true" aria-labelledby="itc-update-title">
          <div className="itc-update-modal">
            <h2 id="itc-update-title" className="itc-update-title">Checking for updates…</h2>
            <p className="itc-update-copy">
              Looking for a newer InspireTech desktop build. You&apos;re currently on v{currentVersion}.
            </p>
            {appUpdateError && <div className="itc-update-error">{appUpdateError}</div>}
            <div className="itc-update-actions">
              <button type="button" className="itc-btn itc-btn-secondary" disabled>
                Checking…
              </button>
            </div>
          </div>
        </div>
      );
    }

    if (appUpdatePhase === "not-available") {
      const currentVersion = appUpdateInfo?.currentVersion || desktopAppVersion || "unknown";
      return (
        <div className="itc-update-overlay" role="dialog" aria-modal="true" aria-labelledby="itc-update-title">
          <div className="itc-update-modal">
            <h2 id="itc-update-title" className="itc-update-title">You&apos;re up to date</h2>
            <p className="itc-update-copy">
              InspireTech v{currentVersion} is the latest desktop build available.
            </p>
            {appUpdateError && <div className="itc-update-error">{appUpdateError}</div>}
            <div className="itc-update-actions">
              <button
                type="button"
                className="itc-btn itc-btn-primary"
                onClick={() => setAppUpdateOpen(false)}
              >
                Close
              </button>
            </div>
          </div>
        </div>
      );
    }

    if (!appUpdateInfo) return null;

    const currentVersion = appUpdateInfo.currentVersion || desktopAppVersion || "unknown";
    const nextVersion = appUpdateInfo.version || "latest";
    const isManual = appUpdateInfo.mode === "manual";
    const title =
      appUpdatePhase === "downloaded"
        ? isManual
          ? "Installer launched"
          : "Update ready to install"
        : appUpdatePhase === "downloading"
        ? "Downloading update…"
        : "Update available";

    return (
      <div className="itc-update-overlay" role="dialog" aria-modal="true" aria-labelledby="itc-update-title">
        <div className="itc-update-modal">
          <h2 id="itc-update-title" className="itc-update-title">{title}</h2>
          <p className="itc-update-copy">
            {appUpdatePhase === "downloaded" && isManual
              ? "Follow the installer window to finish updating InspireTech. This app will close so the new version can install."
              : appUpdatePhase === "downloaded"
              ? `InspireTech ${nextVersion} has been downloaded. Restart to apply driver, shell, and desktop feature updates.`
              : appUpdatePhase === "downloading"
              ? `Downloading InspireTech ${nextVersion}. Keep this window open until the download finishes.`
              : `You're on v${currentVersion}. InspireTech ${nextVersion} is available with the latest desktop features and fixes. Update now, or decline to stay on this version.`}
          </p>

          {appUpdatePhase === "downloading" && (
            <div className="itc-update-progress-wrap">
              <div className="itc-update-progress-bar">
                <div
                  className="itc-update-progress-fill"
                  style={{ width: `${Math.round(appUpdateProgress)}%` }}
                />
              </div>
              <span className="itc-update-progress-label">{Math.round(appUpdateProgress)}%</span>
            </div>
          )}

          {appUpdateError && <div className="itc-update-error">{appUpdateError}</div>}

          <div className="itc-update-actions">
            {appUpdatePhase === "available" && (
              <>
                <button
                  type="button"
                  className="itc-btn itc-btn-primary"
                  disabled={appUpdateBusy}
                  onClick={startAppUpdateDownload}
                >
                  {isManual ? "Update now" : "Update now"}
                </button>
                <button
                  type="button"
                  className="itc-btn itc-btn-secondary"
                  disabled={appUpdateBusy}
                  onClick={() => dismissAppUpdate()}
                >
                  Decline
                </button>
              </>
            )}
            {appUpdatePhase === "downloading" && (
              <button type="button" className="itc-btn itc-btn-secondary" disabled>
                Downloading…
              </button>
            )}
            {appUpdatePhase === "downloaded" && !isManual && (
              <>
                <button type="button" className="itc-btn itc-btn-primary" onClick={restartForAppUpdate}>
                  Restart now
                </button>
                <button type="button" className="itc-btn itc-btn-secondary" onClick={() => dismissAppUpdate(1)}>
                  Restart later
                </button>
              </>
            )}
            {appUpdatePhase === "downloaded" && isManual && (
              <button type="button" className="itc-btn itc-btn-secondary" onClick={() => setAppUpdateOpen(false)}>
                Close
              </button>
            )}
          </div>
        </div>
      </div>
    );
  };

  const handleGateAuthenticated = async (token, options = {}) => {
    setTokenError("");
    setGateSetupMessage("");
    setGateLoading(true);
    try {
      const validation = await validateAccessToken(token);
      if (!validation.ok) {
        setTokenError(validation.error);
        return;
      }

      const normalized = validation.token || normalizeAccessToken(token);

      if (isCompanionApp()) {
        if (window.inspiretechCompanion?.setSkipAudio) {
          await window.inspiretechCompanion.setSkipAudio(Boolean(options.skipVirtualMic ?? true));
        }
        await runCompanionDriverSetup({ ...options, forceReinstall: false, fromGate: true });
        if (window.inspiretechCompanion?.startVirtualCamFeeder) {
          await window.inspiretechCompanion.startVirtualCamFeeder();
        }
      }

      saveAccessToken(normalized);
      gateJustAuthenticatedRef.current = true;
      accessCheckPausedRef.current = false;
      setSessionReady(true);
      setCredits(validation.credits);
      setCreditsLoaded(true);
      syncTierAccessFromLedger(validation);
      setLedgerUnreachable(false);
      setDriverSetupFailed(false);
      await reportPresence(normalized);
      refreshBalance(normalized);
    } catch (err) {
      setDriverSetupFailed(true);
      setTokenError(String(err.message || err));
    } finally {
      setGateLoading(false);
      setGateSetupMessage("");
    }
  };

  // Shared helper: ask ledger-backend for a short-lived ticket to connect
  // directly to voice-rt-server. Used both for listing voices and for
  // opening the actual conversion WebSocket.
  const ledgerFetchTicket = async () => {
    try {
      const res = await fetch(`${LEDGER_URL}/api/voice/rtc-ticket`, { method: "POST", headers: authHeaders() });
      const data = await res.json().catch(() => ({}));
      if (res.status === 401) {
        handleTokenRejected("Your access token was rejected. Please re-enter it.");
        return null;
      }
      if (res.status === 403) {
        handleTokenRejected("Your access has been revoked. If you think this is a mistake, message us on WhatsApp below.");
        return null;
      }
      if (!res.ok) {
        setRtcLoadError(data.error || "Could not get a connection ticket");
        return null;
      }
      if (typeof data.voiceRtUrl === "string" && data.voiceRtUrl) {
        voiceRtUrlRef.current = data.voiceRtUrl;
      }
      return data; // { ticket, expiresInSeconds, voiceRtUrl? }
    } catch (err) {
      console.error("Failed to fetch RTC ticket:", err);
      setRtcLoadError("Could not reach the ledger backend for a connection ticket");
      return null;
    }
  };

  const refreshBalance = async (tokenOverride) => {
    if (accessCheckPausedRef.current) return;
    if (billingSessionIdRef.current || isRunningRef.current) return;
    const token = normalizeAccessToken(tokenOverride ?? accessToken);
    if (!token) return;
    try {
      const res = await fetch(`${LEDGER_URL}/api/access-check`, { headers: authHeaders(token) });
      if (res.status === 401) {
        handleTokenRejected("Your access token was deleted or is no longer valid. Please sign in again.");
        return;
      }
      if (res.status === 403) {
        handleTokenRejected(
          await readRejectedMessage(
            res,
            "Your access has been revoked. If you think this is a mistake, message us on WhatsApp below."
          )
        );
        return;
      }
      if (!res.ok) throw new Error(`Ledger responded ${res.status}`);
      const data = await res.json();
      setCredits(data.credits);
      syncTierAccessFromLedger(data);
      setCreditsLoaded(true);
      setLedgerUnreachable(false);
    } catch (err) {
      console.error("Could not reach ledger backend:", err);
      setLedgerUnreachable(true);
    }
  };

  // Note: verify-on-return intentionally does NOT send the token header — the
  // backend recovers it from the Flutterwave transaction meta instead,
  // since this fires right after a browser redirect (no custom headers there).
  const verifyPurchase = async (reference, transactionId) => {
    try {
      const query = transactionId ? `?transaction_id=${encodeURIComponent(transactionId)}` : "";
      const res = await fetch(`${LEDGER_URL}/api/verify/${encodeURIComponent(reference)}${query}`);
      const data = await res.json();
      if (!res.ok) {
        setStatus(`PAYMENT VERIFICATION FAILED: ${data.error || "unknown error"}`);
        return;
      }
      setCredits(data.credits);
      syncTierAccessFromLedger(data);
      setCreditsLoaded(true);
      setStatus(data.alreadyProcessed ? "PAYMENT ALREADY CREDITED" : "CREDITS ADDED — READY TO REDEPLOY");
    } catch (err) {
      console.error("Verification request failed:", err);
      setStatus("COULD NOT VERIFY PAYMENT — CHECK LEDGER BACKEND IS RUNNING");
    }
  };

  const startMetricsDemux = () => {
    if (fpsIntervalRef.current) clearInterval(fpsIntervalRef.current);
    if (isMobileWebStudio) return;
    outputMetricsRef.current = { frameTimes: [] };
    fpsIntervalRef.current = setInterval(() => {
      const video = outputVideoRef.current;
      if (!isRunningRef.current || !video || video.videoWidth <= 0) {
        setFps(0);
        setLatency("—");
        return;
      }
      const cutoff = performance.now() - 2000;
      const recent = outputMetricsRef.current.frameTimes.filter((t) => t >= cutoff);
      outputMetricsRef.current.frameTimes = recent;
      if (recent.length >= 2) {
        const span = recent[recent.length - 1] - recent[0];
        const measuredFps = Math.max(1, Math.round(((recent.length - 1) / span) * 1000));
        setFps(measuredFps);
        setLatency(`${Math.round(span / (recent.length - 1))} ms`);
      }
    }, 1000);
  };

  useEffect(() => {
    if (!isRunning || isMobileWebStudio) {
      outputMetricsRef.current.frameTimes = [];
      return undefined;
    }
    const video = outputVideoRef.current;
    if (!video?.requestVideoFrameCallback) return undefined;
    let cancelled = false;
    let handle = null;
    const onFrame = (now) => {
      if (cancelled) return;
      const times = outputMetricsRef.current.frameTimes;
      times.push(now);
      if (times.length > 120) times.shift();
      handle = video.requestVideoFrameCallback(onFrame);
    };
    handle = video.requestVideoFrameCallback(onFrame);
    return () => {
      cancelled = true;
      if (handle != null && video.cancelVideoFrameCallback) {
        try {
          video.cancelVideoFrameCallback(handle);
        } catch {
          // ignore
        }
      }
    };
  }, [isRunning, isMobileWebStudio]);

  // --- Voice changer pipeline --------------------------------------------
  // Records the mic in short, complete clips (a fresh MediaRecorder each
  // cycle rather than one long recorder with a timeslice — WebM chunks from
  // a timeslice aren't reliably standalone-decodable, but a full stop/start
  // cycle always produces a valid file). Each clip is sent to the backend,
  // converted by ElevenLabs, decoded, and scheduled to play back-to-back on
  // a Web Audio destination node — which becomes a real MediaStreamTrack we
  // swap in for the raw mic track before it is sent to the renderer.

  // Voice-activity gate: averaging loudness across an ENTIRE recorded clip
  // (an earlier approach) dilutes a short spoken word into a low average,
  // and a single fixed threshold (the approach after that) has no idea what
  // "quiet" sounds like in your specific room — this instead tracks your
  // room's actual ambient noise floor continuously and gates on being
  // clearly louder than THAT, sustained for a moment (see startVoiceChangerCapture).
  //
  // Tuned for quiet rooms with steady fan hum and occasional distant voices.
  // Fan = low-frequency constant noise (tracked as noise floor). Distant outside
  // voices = quieter, less peaky, weaker speech-band energy than you at the mic.
  const VOICE_ACTIVITY_MULTIPLIER = 4.0;
  const VOICE_ACTIVITY_MIN_THRESHOLD = 0.015;
  const VOICE_ACTIVITY_MIN_CONSECUTIVE = 4;
  const VOICE_ACTIVITY_MIN_SPEECH_RATIO = 0.45;
  const VOICE_NOISE_FLOOR_MAX = 0.028;
  const VOICE_PEAK_MULTIPLIER = 1.55;
  const VOICE_SPEECH_BAND_MIN = 0.32;
  const VOICE_WARMUP_CHECKS = 12;
  const VOICE_LEVEL_CHECK_MS = 100;
  const VOICE_SPEECH_BAND_HZ = { low: 280, high: 3500 };
  // Real-time engines handle voice gating server-side — legacy chunk path only.
  const RTC_MIC_GAIN = 2.5;

  // One output bus → MediaStreamDestination only. Playback during transformation
  // uses the same path as raw mic: the renderer echoes input audio on the output video.
  const createVoiceOutputSession = (audioCtx) => {
    const outputDestination = audioCtx.createMediaStreamDestination();
    const bus = audioCtx.createGain();
    bus.gain.value = 1;
    bus.connect(outputDestination);

    let queueTime = audioCtx.currentTime;
    let playbackChain = Promise.resolve();

    const ensureRunning = async () => {
      if (audioCtx.state === "suspended") await audioCtx.resume().catch(() => {});
    };

    const resetQueue = () => {
      queueTime = audioCtx.currentTime;
    };

    const scheduleBuffer = (audioBuffer) => {
      if (!audioBuffer || audioBuffer.length < 32) return;
      if (audioCtx.state === "suspended") void audioCtx.resume();
      const now = audioCtx.currentTime;
      // Catch up if we fell behind; drop queued latency if buffer bloats (>1.5s).
      if (queueTime < now) queueTime = now;
      if (queueTime - now > 1.5) queueTime = now;
      const startAt = queueTime;
      const source = audioCtx.createBufferSource();
      source.buffer = audioBuffer;
      source.connect(bus);
      source.start(startAt);
      queueTime = startAt + audioBuffer.duration;
    };

    const schedulePcmInt16 = (int16, sampleRate = 16000) => {
      if (!int16?.length) return;
      const audioBuffer = audioCtx.createBuffer(1, int16.length, sampleRate);
      const channel = audioBuffer.getChannelData(0);
      for (let i = 0; i < int16.length; i++) {
        channel[i] = int16[i] / (int16[i] < 0 ? 0x8000 : 0x7fff);
      }
      scheduleBuffer(audioBuffer);
    };

    const playEncodedChunk = (arrayBuffer, mimeType = "audio/mpeg") => {
      if (!arrayBuffer || arrayBuffer.byteLength < 128) return;
      playbackChain = playbackChain.then(async () => {
        if (voiceSessionRef.current?.bus !== bus) return;
        await ensureRunning();
        try {
          const decoded = await audioCtx.decodeAudioData(arrayBuffer.slice(0));
          scheduleBuffer(decoded);
          return;
        } catch {
          // Some MP3 blobs fail decodeAudioData — tap the chunk through a media element.
        }
        const url = URL.createObjectURL(new Blob([arrayBuffer], { type: mimeType }));
        const media = new Audio(url);
        await new Promise((resolve, reject) => {
          const finish = () => resolve();
          media.addEventListener("canplaythrough", finish, { once: true });
          media.addEventListener("error", () => reject(new Error("Could not decode voice chunk")), {
            once: true,
          });
          setTimeout(finish, 2500);
        });
        const tap = audioCtx.createMediaElementSource(media);
        tap.connect(bus);
        await media.play();
        await new Promise((resolve) => {
          media.onended = () => {
            URL.revokeObjectURL(url);
            resolve();
          };
        });
      }).catch((err) => console.error("Voice playback failed:", err));
    };

    return { stream: outputDestination.stream, outputDestination, bus, schedulePcmInt16, playEncodedChunk, resetQueue, ensureRunning };
  };

  const pickRecorderMimeType = () => {
    const candidates = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg;codecs=opus"];
    return candidates.find((type) => MediaRecorder.isTypeSupported(type)) || "";
  };

  const measureMicLevel = (analyser, timeDomainData, freqData, sampleRate) => {
    analyser.getFloatTimeDomainData(timeDomainData);
    let sumSquares = 0;
    let peak = 0;
    for (let i = 0; i < timeDomainData.length; i++) {
      const sample = timeDomainData[i];
      sumSquares += sample * sample;
      const abs = Math.abs(sample);
      if (abs > peak) peak = abs;
    }
    const rms = Math.sqrt(sumSquares / timeDomainData.length);

    analyser.getFloatFrequencyData(freqData);
    const binHz = sampleRate / analyser.fftSize;
    let totalEnergy = 0;
    let speechEnergy = 0;
    for (let i = 0; i < freqData.length; i++) {
      const linear = Math.pow(10, freqData[i] / 20);
      const energy = linear * linear;
      totalEnergy += energy;
      const hz = i * binHz;
      if (hz >= VOICE_SPEECH_BAND_HZ.low && hz <= VOICE_SPEECH_BAND_HZ.high) {
        speechEnergy += energy;
      }
    }
    const speechBandRatio = totalEnergy > 0 ? speechEnergy / totalEnergy : 0;

    return { rms, peak, speechBandRatio };
  };

  const isLikelyLocalSpeech = (rms, peak, speechBandRatio, dynamicThreshold) =>
    rms > dynamicThreshold &&
    peak > dynamicThreshold * VOICE_PEAK_MULTIPLIER &&
    speechBandRatio >= VOICE_SPEECH_BAND_MIN;

  const convertVoiceChunk = async (blob) => {
    if (!blob || blob.size < 500) return; // skip empty/near-empty clips outright

    const form = new FormData();
    form.append("audio", blob, "chunk.webm");
    form.append("voice_id", selectedVoiceId);

    const res = await fetch(`${LEDGER_URL}/api/voice/convert`, {
      method: "POST",
      headers: authHeaders(), // no Content-Type — browser sets the multipart boundary
      body: form,
    });

    if (res.status === 401) return handleTokenRejected("Your access token was rejected. Please re-enter it.");
    if (res.status === 403) return handleTokenRejected("Your access has been revoked. If you think this is a mistake, message us on WhatsApp below.");
    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      let detail = errText.slice(0, 160);
      try {
        const data = JSON.parse(errText);
        detail = data.detail || data.error || detail;
      } catch {
        // plain text body
      }
      throw new Error(`Voice conversion failed: ${res.status}${detail ? ` — ${detail}` : ""}`);
    }

    const arrayBuffer = await res.arrayBuffer();
    if (arrayBuffer.byteLength < 256) return;

    const session = voiceSessionRef.current;
    if (!session) return;

    const contentType = res.headers.get("Content-Type") || "";
    const mime = contentType.includes("mpeg") ? "audio/mpeg" : contentType || "audio/mpeg";
    session.playEncodedChunk(arrayBuffer.slice(0), mime);
  };

  // Starts the continuous record → convert → schedule loop, and returns the
  // synthetic converted-voice MediaStream to use instead of the raw mic.
  const startVoiceChangerCapture = async (micStream) => {
    const micTrack = micStream.getAudioTracks()[0];
    if (!micTrack) return null;

    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    const audioCtx = new AudioCtx();
    await audioCtx.resume().catch(() => {});
    const session = createVoiceOutputSession(audioCtx);
    audioContextRef.current = audioCtx;
    voiceDestinationRef.current = session.outputDestination;
    voiceSessionRef.current = session;
    voiceChangerActiveRef.current = true;
    noiseFloorRef.current = 0.01; // fan rooms: start closer to typical steady hum

    // Continuous live level monitor — a separate tap on the mic track, runs
    // independently of the MediaRecorder below and never touches what gets
    // uploaded, only whether it gets sent at all.
    //
    // Adaptive noise gate: a single fixed threshold has no idea what "quiet"
    // sounds like in your specific room on your specific mic — a fan, AC
    // hum, or keyboard click all just look like "energy above X" to it.
    // Instead this continuously tracks the ambient noise floor (a slow-
    // moving average of recent quiet levels) and only fires when a sample is
    // clearly louder than THAT — and only counts it once it's stayed loud
    // for a couple of consecutive samples, so a single click/tap can't
    // trigger it the way sustained speech does.
    const analyser = audioCtx.createAnalyser();
    analyser.fftSize = 2048;
    const levelSource = audioCtx.createMediaStreamSource(new MediaStream([micTrack]));
    levelSource.connect(analyser);
    // Keep the playback context running between chunk conversions (no continuous mic tap otherwise).
    const keepAlive = audioCtx.createGain();
    keepAlive.gain.value = 0;
    levelSource.connect(keepAlive);
    keepAlive.connect(audioCtx.destination);
    const timeDomainData = new Float32Array(analyser.fftSize);
    const freqData = new Float32Array(analyser.frequencyBinCount);
    analyserRef.current = analyser;

    chunkHadSpeechRef.current = false;
    speechSamplesInChunkRef.current = 0;
    chunkSampleChecksRef.current = 0;
    let consecutiveLoudSamples = 0;
    let warmupChecks = 0;

    voiceLevelIntervalRef.current = setInterval(() => {
      const { rms, peak, speechBandRatio } = measureMicLevel(
        analyser,
        timeDomainData,
        freqData,
        audioCtx.sampleRate
      );

      if (warmupChecks < VOICE_WARMUP_CHECKS) {
        warmupChecks += 1;
        noiseFloorRef.current = Math.min(
          VOICE_NOISE_FLOOR_MAX,
          noiseFloorRef.current * 0.9 + rms * 0.1
        );
        return;
      }

      const dynamicThreshold = Math.max(
        noiseFloorRef.current * VOICE_ACTIVITY_MULTIPLIER,
        VOICE_ACTIVITY_MIN_THRESHOLD
      );
      chunkSampleChecksRef.current += 1;

      if (isLikelyLocalSpeech(rms, peak, speechBandRatio, dynamicThreshold)) {
        consecutiveLoudSamples += 1;
        if (consecutiveLoudSamples >= VOICE_ACTIVITY_MIN_CONSECUTIVE) {
          chunkHadSpeechRef.current = true;
          speechSamplesInChunkRef.current += 1;
        }
      } else {
        consecutiveLoudSamples = 0;
        noiseFloorRef.current = Math.min(
          VOICE_NOISE_FLOOR_MAX,
          noiseFloorRef.current * 0.97 + rms * 0.03
        );
      }
    }, VOICE_LEVEL_CHECK_MS);

    const recordCycle = () => {
      if (!voiceChangerActiveRef.current) return;
      chunkHadSpeechRef.current = false;
      speechSamplesInChunkRef.current = 0;
      chunkSampleChecksRef.current = 0;
      const recorderMime = pickRecorderMimeType();
      const recorder = recorderMime
        ? new MediaRecorder(new MediaStream([micTrack]), { mimeType: recorderMime })
        : new MediaRecorder(new MediaStream([micTrack]));
      const chunks = [];
      recorder.ondataavailable = (e) => {
        if (e.data.size > 0) chunks.push(e.data);
      };
      recorder.onstop = () => {
        const blob = new Blob(chunks, { type: "audio/webm" });
        const checks = Math.max(chunkSampleChecksRef.current, 1);
        const speechRatio = speechSamplesInChunkRef.current / checks;
        // Only send this clip if sustained speech dominated the window — not
        // a single tap, keyboard click, or background burst.
        if (chunkHadSpeechRef.current && speechRatio >= VOICE_ACTIVITY_MIN_SPEECH_RATIO) {
          convertVoiceChunk(blob).catch((err) => console.error("Voice chunk conversion failed:", err));
        }
        if (voiceChangerActiveRef.current) recordCycle(); // keep going
      };
      recorder.start();
      voiceRecorderRef.current = recorder;
      setTimeout(() => {
        if (recorder.state !== "inactive") recorder.stop();
      }, VOICE_CHUNK_MS);
    };

    recordCycle();
    return session.stream;
  };

  const stopVoiceChangerCapture = () => {
    voiceChangerActiveRef.current = false;
    if (voiceRecorderRef.current && voiceRecorderRef.current.state !== "inactive") {
      try {
        voiceRecorderRef.current.stop();
      } catch {
        // already stopped — fine
      }
    }
    voiceRecorderRef.current = null;
    if (voiceLevelIntervalRef.current) {
      clearInterval(voiceLevelIntervalRef.current);
      voiceLevelIntervalRef.current = null;
    }
    analyserRef.current = null;
    if (audioContextRef.current) {
      audioContextRef.current.close().catch(() => {});
      audioContextRef.current = null;
    }
    voiceDestinationRef.current = null;
    voiceSessionRef.current = null;
  };

  // --- Real-time voice pipeline (voice-rt-server) --------------------------
  // Continuous WebSocket instead of record→send→wait chunks: a worklet
  // downsamples the live mic to 16kHz frames and posts each one back to the
  // main thread, which forwards it over the socket; converted frames come
  // back the same way and get scheduled onto the same kind of Web Audio
  // destination node used by the ElevenLabs pipeline above, so the rest of
  // the app (feeding this into the renderer) doesn't need to know or
  // care which engine produced it.
  const startRealtimeVoiceCapture = async (micStream) => {
    const micTrack = micStream.getAudioTracks()[0];
    if (!micTrack || !rtcSelectedVoiceId) return null;

    const ticketRes = await ledgerFetchTicket();
    if (!ticketRes) return null;

    const rtUrl = ticketRes.voiceRtUrl || voiceRtUrlRef.current || VOICE_RT_URL;
    if (!rtUrl) {
      setRtcLoadError("Real-time voice URL is not configured on the ledger server (VOICE_RT_URL).");
      return null;
    }

    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    const audioCtx = new AudioCtx();
    await audioCtx.resume().catch(() => {});
    const session = createVoiceOutputSession(audioCtx);
    audioContextRef.current = audioCtx;
    voiceDestinationRef.current = session.outputDestination;
    voiceSessionRef.current = session;

    try {
      await audioCtx.audioWorklet.addModule("/pcm-capture-worklet.js");
    } catch (err) {
      console.error("Failed to load capture worklet:", err);
      setStatus("REAL-TIME VOICE UNAVAILABLE — WORKLET FAILED TO LOAD");
      return null;
    }

    const wsProtocol = rtUrl.startsWith("https") ? "wss" : "ws";
    const wsUrl = `${rtUrl.replace(/^https?/, wsProtocol)}/convert?ticket=${encodeURIComponent(ticketRes.ticket)}&voice_id=${encodeURIComponent(rtcSelectedVoiceId)}`;
    const socket = new WebSocket(wsUrl);
    socket.binaryType = "arraybuffer";
    rtcSocketRef.current = socket;

    const socketReady = new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error("voice-rt-server connection timeout")), 15000);
      socket.onopen = () => {
        clearTimeout(timeout);
        resolve();
      };
      socket.onerror = () => {
        clearTimeout(timeout);
        reject(new Error("voice-rt-server WebSocket failed to connect"));
      };
    });

    socket.onmessage = (event) => {
      const sessionNow = voiceSessionRef.current;
      if (!sessionNow) return;
      if (typeof event.data === "string") {
        console.error("voice-rt-server error:", event.data);
        return;
      }
      sessionNow.schedulePcmInt16(new Int16Array(event.data), 16000);
    };

    socket.onerror = (err) => {
      console.error("voice-rt-server WebSocket error:", err);
      setStatus(`Real-time voice failed — check ${rtUrl} is running and RTC_TICKET_SECRET matches on RunPod`);
    };

    socket.onclose = (event) => {
      if (event.code === 4001) {
        setStatus("Real-time voice ticket rejected — RTC_TICKET_SECRET may not match between ledger and RunPod");
      } else if (event.code === 4004) {
        setStatus("Real-time voice model not found on server");
      }
    };

    try {
      await socketReady;
    } catch (err) {
      console.error(err);
      setStatus(`Real-time voice failed — ${err.message}`);
      try {
        socket.close();
      } catch {
        // already closed
      }
      rtcSocketRef.current = null;
      audioCtx.close().catch(() => {});
      audioContextRef.current = null;
      voiceDestinationRef.current = null;
      voiceSessionRef.current = null;
      return null;
    }

    const micSource = audioCtx.createMediaStreamSource(new MediaStream([micTrack]));
    rtcMicSourceRef.current = micSource;
    const micGain = audioCtx.createGain();
    micGain.gain.value = RTC_MIC_GAIN;
    micSource.connect(micGain);

    const workletNode = new AudioWorkletNode(audioCtx, "pcm-capture-processor", {
      processorOptions: { targetSampleRate: 16000, frameSamples: rtcFrameSamples },
    });
    rtcWorkletNodeRef.current = workletNode;

    workletNode.port.onmessage = (event) => {
      if (socket.readyState === WebSocket.OPEN) {
        socket.send(event.data);
      }
    };

    // The worklet needs to be part of the active render graph to keep
    // processing — route it to destination through a silent (zero-gain)
    // node so it never actually plays back locally.
    const silentGain = audioCtx.createGain();
    silentGain.gain.value = 0;
    micGain.connect(workletNode);
    workletNode.connect(silentGain);
    silentGain.connect(audioCtx.destination);

    return session.stream;
  };

  const stopRealtimeVoiceCapture = () => {
    if (rtcSocketRef.current) {
      try {
        rtcSocketRef.current.close();
      } catch {
        // already closed — fine
      }
      rtcSocketRef.current = null;
    }
    if (rtcWorkletNodeRef.current) {
      rtcWorkletNodeRef.current.disconnect();
      rtcWorkletNodeRef.current = null;
    }
    if (rtcMicSourceRef.current) {
      rtcMicSourceRef.current.disconnect();
      rtcMicSourceRef.current = null;
    }
    if (audioContextRef.current) {
      audioContextRef.current.close().catch(() => {});
      audioContextRef.current = null;
    }
    voiceDestinationRef.current = null;
    voiceSessionRef.current = null;
  };

  // Checks which pipeline is ACTUALLY running (via refs, not just the
  // voiceEngine state variable) so every stop path — button click, timeout,
  // error, revocation — reliably cleans up the right one regardless of
  // whether voiceEngine changed after the session started.
  const COMPANION_AUDIO_FRAME_SAMPLES = 960; // 20ms frames for VB-CABLE feeder

  const stopCompanionAudioExport = () => {
    if (typeof window !== "undefined" && window.inspiretechCompanion?.stopAudio) {
      window.inspiretechCompanion.stopAudio();
    }
    const state = companionAudioRef.current;
    if (!state) return;
    try {
      state.source?.disconnect();
    } catch {
      // already disconnected
    }
    try {
      state.worklet?.disconnect();
    } catch {
      // already disconnected
    }
    state.ctx?.close?.().catch(() => {});
    companionAudioRef.current = null;
  };

  const startCompanionAudioExport = async (audioStream) => {
    if (typeof window === "undefined" || !window.inspiretechCompanion?.startAudio) return;
    const audioTrack = audioStream?.getAudioTracks?.()[0];
    if (!audioTrack) return;

    stopCompanionAudioExport();

    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    const ctx = new AudioCtx();
    try {
      await ctx.audioWorklet.addModule("/pcm-capture-worklet.js");
    } catch (err) {
      console.error("Companion audio worklet failed to load:", err);
      ctx.close().catch(() => {});
      return;
    }

    window.inspiretechCompanion.startAudio(ctx.sampleRate);

    const source = ctx.createMediaStreamSource(new MediaStream([audioTrack]));
    const worklet = new AudioWorkletNode(ctx, "pcm-capture-processor", {
      processorOptions: {
        targetSampleRate: ctx.sampleRate,
        frameSamples: COMPANION_AUDIO_FRAME_SAMPLES,
      },
    });
    worklet.port.onmessage = (event) => {
      window.inspiretechCompanion.sendAudio(event.data);
    };

    const silentGain = ctx.createGain();
    silentGain.gain.value = 0;
    source.connect(worklet);
    worklet.connect(silentGain);
    silentGain.connect(ctx.destination);

    companionAudioRef.current = { ctx, source, worklet };
  };

  const stopActiveVoicePipeline = () => {
    stopVoicePreview();
    stopCompanionAudioExport();
    if (rtcSocketRef.current || rtcWorkletNodeRef.current) {
      stopRealtimeVoiceCapture();
    } else {
      stopVoiceChangerCapture();
    }
  };


  // Elapsed-time display only - no auto-stop tied to this.
  // The renderer is designed to run indefinitely (its own "Smart History
  // Augmentation" is meant to prevent quality drift over long sessions), so
  // the old 5-minute hard cutoff was an artificial limit, not a real
  // technical or quality requirement. The only thing that still ends a
  // session automatically is running out of credits (handled elsewhere via
  // the heartbeat's `depleted` flag) or the user hitting Stop themselves.
  const startClockTimer = () => {
    clearClockTimer();
    elapsedSecondsRef.current = 0;
    setElapsedSeconds(0);
    clockTimerRef.current = setInterval(() => {
      const next = (elapsedSecondsRef.current || 0) + 1;
      elapsedSecondsRef.current = next;
      const cap = Number(trialSessionCapRef.current) || 0;
      if (cap > 0 && next >= cap) {
        queueMicrotask(() => {
          if (!isRunningRef.current) return;
          stopTransformationRef.current();
          setStatus("TRIAL ENDED — MESSAGE WHATSAPP TO PURCHASE");
          setShowAddCredits(true);
        });
      }
      // Avoid re-rendering the whole App every second while the timer badge is
      // hidden in full-screen theater (trial cap above still runs every second).
      if (!mobileOutputFocusRef.current) setElapsedSeconds(next);
    }, 1000);
  };
  const clearClockTimer = () => {
    if (clockTimerRef.current) {
      clearInterval(clockTimerRef.current);
      clockTimerRef.current = null;
    }
  };

  const clearReferenceRevealTimer = () => {
    if (referenceRevealTimerRef.current) {
      window.clearTimeout(referenceRevealTimerRef.current);
      referenceRevealTimerRef.current = null;
    }
  };

  const scheduleReferenceReveal = (delayMs) => {
    clearReferenceRevealTimer();
    referenceRevealTimerRef.current = window.setTimeout(() => {
      referenceRevealTimerRef.current = null;
      if (!isRunningRef.current) return;
      // Reveal transformed <video> (hiding raw webcam warm-up pass-through) and
      // only start billing once real rendered frames are presented.
      setReferenceHoldVisible(false);
      if (!billingSessionIdRef.current && !billingStartInFlightRef.current) {
        firstFrameBillingCancelRef.current = armFirstFrameBilling();
      }
    }, delayMs);
  };

  const clearBillingOpenFallback = () => {
    if (billingOpenFallbackRef.current) {
      clearTimeout(billingOpenFallbackRef.current);
      billingOpenFallbackRef.current = null;
    }
  };

  const waitForBillingEnd = async () => {
    if (!billingEndInFlightRef.current) return;
    await billingEndInFlightRef.current.catch(() => {});
  };

  // Opens a server billing session and starts the elapsed clock + heartbeat.
  // Called on the first transformed frame - connect/handshake time is not billed.
  const beginBillingSession = async (decartBaselineSeconds = 0) => {
    const decartBaseline = Math.max(0, Number(decartBaselineSeconds) || 0);
    try {
      const res = await fetch(`${LEDGER_URL}/api/sessions/start`, {
        method: "POST",
        headers: { ...authHeaders(), "Content-Type": "application/json" },
        body: JSON.stringify({
          clientId: getClientId(),
          platform: getClientPlatform(),
          decartBaselineSeconds: decartBaseline,
        }),
      });
      const data = await res.json();
      if (res.status === 401) {
        handleTokenRejected("Your access token was rejected. Please re-enter it.");
        return false;
      }
      if (res.status === 403) {
        handleTokenRejected(
          await readRejectedMessage(
            res,
            "Your access has been revoked. If you think this is a mistake, message us on WhatsApp below."
          )
        );
        return false;
      }
      if (!res.ok) {
        setCredits(data.credits ?? 0);
        setStatus(
          (isTrialAccountRef.current && !allowPurchaseRef.current) || data.isTrial
            ? "TRIAL ENDED — MESSAGE WHATSAPP TO PURCHASE"
            : "OUT OF CREDITS — ADD MORE TO CONTINUE"
        );
        setShowAddCredits(true);
        return false;
      }
      billingSessionIdRef.current = data.sessionId;
      billingCreditsStartRef.current = data.credits;
      heartbeatFailCountRef.current = 0;
      setCredits(data.credits);
      startClockTimer();
      startHeartbeat(data.sessionId);
      return true;
    } catch (err) {
      console.error("Failed to start billing session:", err);
      setStatus("LEDGER BACKEND UNREACHABLE — CHECK IT'S RUNNING");
      setLedgerUnreachable(true);
      return false;
    }
  };

  const ensureBillingForGeneration = async (decartSeconds) => {
    if (billingSessionIdRef.current || billingStartInFlightRef.current) return;
    billingStartInFlightRef.current = true;
    try {
      const ok = await beginBillingSession(decartSeconds);
      if (!ok) {
        stopTransformation();
        return;
      }
      decartSecondsAtBillingStartRef.current = decartSeconds;
      setStatus("COMPUTE LINK ONLINE // REALTIME TRANSFORMATION TERMINAL");
    } finally {
      billingStartInFlightRef.current = false;
    }
  };

  // Watch the output <video> until a real transformed frame is presented, then
  // open the billing session. This matches the pre-Vidu behaviour: renderer
  // warm-up, RTC join and handshake are never billed — only visible output is.
  const armFirstFrameBilling = () => {
    const video = outputCaptureVideoRef.current || outputVideoRef.current;
    let cancelled = false;
    let timer = null;
    let rvfcHandle = null;

    const cleanup = () => {
      cancelled = true;
      if (timer) {
        clearInterval(timer);
        timer = null;
      }
      if (rvfcHandle != null && video?.cancelVideoFrameCallback) {
        try {
          video.cancelVideoFrameCallback(rvfcHandle);
        } catch {
          // ignore
        }
      }
      rvfcHandle = null;
    };

    const fire = () => {
      if (cancelled) return;
      if (!isRunningRef.current) {
        cleanup();
        return;
      }
      cleanup();
      transformOutputReadyRef.current = true;
      void ensureBillingForGeneration(0);
    };

    const check = () => {
      if (cancelled) return;
      if (!isRunningRef.current) {
        cleanup();
        return;
      }
      if (video && video.readyState >= 2 && video.videoWidth > 0 && video.currentTime > 0) {
        fire();
      }
    };

    if (video?.requestVideoFrameCallback) {
      const onFrame = () => {
        if (cancelled) return;
        if (video.videoWidth > 0) fire();
        else rvfcHandle = video.requestVideoFrameCallback(onFrame);
      };
      rvfcHandle = video.requestVideoFrameCallback(onFrame);
    }
    timer = setInterval(check, 200);
    return cleanup;
  };

  // The REAL billing loop — every tick asks the server "how much do I have
  // left now", and the server is the one doing the math and the deduction.
  const startHeartbeat = (sessionId) => {
    clearHeartbeat();
    setSessionCreditsUsed(0);
    sessionCreditsUsedRef.current = 0;
    const startedAtCredits = creditsRef.current;

    const scheduleNext = () => {
      heartbeatTimerRef.current = setTimeout(sendHeartbeat, HEARTBEAT_INTERVAL_MS);
    };

    const sendHeartbeat = async () => {
      if (billingSessionIdRef.current !== sessionId) return;
      if (heartbeatInFlightRef.current) return;
      heartbeatInFlightRef.current = true;
      try {
        const res = await fetch(`${LEDGER_URL}/api/sessions/${sessionId}/heartbeat`, {
          method: "POST",
          headers: { ...authHeaders(), "Content-Type": "application/json" },
          body: JSON.stringify({
            clientId: getClientId(),
            platform: getClientPlatform(),
            decartGenerationSeconds: decartGenerationSecondsRef.current,
          }),
        });
        if (res.status === 401) {
          handleTokenRejected("Your access token was deleted or is no longer valid. Please sign in again.");
          return;
        }
        if (res.status === 403) {
          handleTokenRejected(
            await readRejectedMessage(
              res,
              "Your access has been revoked. If you think this is a mistake, message us on WhatsApp below."
            )
          );
          return;
        }
        if (!res.ok) throw new Error(`Heartbeat failed with ${res.status}`);
        heartbeatFailCountRef.current = 0;
        const data = await res.json();
        setCredits(data.credits);
        const used = Math.max(0, startedAtCredits - data.credits);
        sessionCreditsUsedRef.current = used;
        setSessionCreditsUsed(used);

        if (data.depleted) {
          clearHeartbeat();
          stopTransformation();
          setStatus(
            isTrialAccountRef.current && !allowPurchaseRef.current
              ? "TRIAL ENDED — MESSAGE WHATSAPP TO PURCHASE"
              : "OUT OF CREDITS — ADD MORE TO CONTINUE"
          );
          setShowAddCredits(true);
        }
      } catch (err) {
        console.error("Heartbeat error:", err);
        heartbeatFailCountRef.current += 1;
        if (heartbeatFailCountRef.current >= 3) {
          setStatus("LEDGER UNREACHABLE — STOPPING LIVE SESSION");
          stopTransformation();
        }
      } finally {
        heartbeatInFlightRef.current = false;
        if (billingSessionIdRef.current === sessionId) scheduleNext();
      }
    };

    void sendHeartbeat();
  };

  const clearHeartbeat = () => {
    if (heartbeatTimerRef.current) {
      clearTimeout(heartbeatTimerRef.current);
      heartbeatTimerRef.current = null;
    }
    heartbeatInFlightRef.current = false;
  };

  const formatTime = (totalSeconds) => {
    const h = Math.floor(totalSeconds / 3600);
    const m = Math.floor((totalSeconds % 3600) / 60).toString().padStart(2, "0");
    const s = (totalSeconds % 60).toString().padStart(2, "0");
    return h > 0 ? `${h}:${m}:${s}` : `${m}:${s}`;
  };

  const startCamera = async (deviceId) => {
    const requestedId = deviceId !== undefined ? deviceId : selectedVideoDeviceIdRef.current;
    try {
      setStatus("PROVISIONING MEDIA INPUTS...");
      stopLocalVideoStream();

      if (requestedId) {
        selectedVideoDeviceIdRef.current = requestedId;
        setSelectedVideoDeviceId(requestedId);
      }

      const stream = await openCameraStream(requestedId);
      const videoTrack = stream.getVideoTracks()[0];
      applyStableVideoTrackSettings(videoTrack);
      const activeDeviceId = videoTrack?.getSettings?.()?.deviceId;
      const activeLabel = videoTrack?.label;
      const requestedLabel =
        selectedVideoDeviceLabelRef.current ||
        videoDevices.find((device) => device.deviceId === requestedId)?.label ||
        "the selected camera";

      if (requestedId && activeDeviceId && activeDeviceId !== requestedId) {
        stream.getTracks().forEach((track) => track.stop());
        setStatus(
          `HARDWARE ERROR: Could not open ${requestedLabel} — browser used a different camera. Close DroidCam/other apps using it and try again.`
        );
        return;
      }

      localStreamRef.current = stream;
      if (localVideoRef.current) localVideoRef.current.srcObject = stream;
      setMirrorLocalPreview(resolveLocalPreviewMirror(stream));

      if (activeDeviceId) {
        selectedVideoDeviceIdRef.current = activeDeviceId;
        setSelectedVideoDeviceId(activeDeviceId);
      }
      if (activeLabel) {
        selectedVideoDeviceLabelRef.current = activeLabel;
      }
      await refreshMediaDevices();
      setCameraActive(true);
      setStatus("DEVICE READY // AWAITING DISPATCH");
      startMetricsDemux();
    } catch (err) {
      console.error("Camera access failed:", err);
      // Surface the real reason — these have very different fixes:
      //   NotAllowedError   -> permission blocked (browser site setting or OS privacy setting)
      //   NotReadableError  -> another app already has the camera open
      //   NotFoundError     -> no camera detected at all
      //   OverconstrainedError -> the requested resolution/framerate isn't supported by any mode
      const reason = err?.name ? `${err.name}${err.message ? ` — ${err.message}` : ""}` : (err?.message || "unknown error");
      setStatus(`HARDWARE ERROR: ${reason}`);
    }
  };

  // Mobile has no local preview element, so holding a getUserMedia stream until
  // Start only fights AliRTC for the camera. Acquire permission + device labels
  // inside the user gesture, then release the device immediately.
  // Video-only: the voice changer (or call audio) may already own the mic.
  const primeMobileCamera = async () => {
    try {
      setStatus("PROVISIONING MEDIA INPUTS...");
      stopLocalVideoStream();
      const stream = await openCameraStream(selectedVideoDeviceIdRef.current || undefined, { includeAudio: false });
      const videoTrack = stream.getVideoTracks()[0];
      const activeDeviceId = videoTrack?.getSettings?.()?.deviceId;
      const activeLabel = videoTrack?.label;
      stream.getTracks().forEach((track) => track.stop());
      if (activeDeviceId) {
        selectedVideoDeviceIdRef.current = activeDeviceId;
        setSelectedVideoDeviceId(activeDeviceId);
      }
      if (activeLabel) {
        selectedVideoDeviceLabelRef.current = activeLabel;
      }
      if (!isMobileWebStudio) {
        await refreshMediaDevices();
      }
      setMobileCameraPrimed(true);
      setStatus("DEVICE READY // AWAITING DISPATCH");
      return true;
    } catch (err) {
      console.error("Camera access failed:", err);
      const reason = err?.name ? `${err.name}${err.message ? ` �?" ${err.message}` : ""}` : (err?.message || "unknown error");
      setStatus(`HARDWARE ERROR: ${reason}`);
      return false;
    }
  };

  const handleVideoDeviceChange = async (deviceId) => {
    selectedVideoDeviceIdRef.current = deviceId;
    const picked = videoDevices.find((device) => device.deviceId === deviceId);
    selectedVideoDeviceLabelRef.current = picked?.label || "";
    setSelectedVideoDeviceId(deviceId);
    if (cameraActive && !isRunning) {
      await startCamera(deviceId);
    }
  };

  const handleAudioDeviceChange = async (deviceId) => {
    selectedAudioDeviceIdRef.current = deviceId;
    setSelectedAudioDeviceId(deviceId);
    if (cameraActive && !isRunning) {
      await startCamera(selectedVideoDeviceIdRef.current);
    }
  };

  const handleRouteVirtualAudioChange = (enabled) => {
    setRouteAudioToVirtualCable(enabled);
    try {
      window.localStorage.setItem("inspiretech_route_virtual_audio", enabled ? "1" : "0");
    } catch {
      // ignore storage failures
    }
  };

  const handleMobileMicEnabledChange = (enabled) => {
    setMobileMicEnabled(enabled);
    setCallMicMuted(!enabled);
    try {
      window.localStorage.setItem("inspiretech_mobile_mic", enabled ? "1" : "0");
    } catch {
      // ignore storage failures
    }
  };

  const invalidateReferenceCache = () => {
    referenceUploadGenerationRef.current += 1;
    referenceImageRefId.current = null;
    referenceBoundToFileRef.current = null;
    referenceImageSourceRef.current = null;
    preparedReferenceFileRef.current = null;
    referenceDataUriCacheRef.current = { file: null, enhance: null, promise: null };
    sceneDataUriCacheRef.current.clear();
  };

  // Prepare + base64-encode the reference once and cache it. Start used to do
  // this inline every time, which added seconds between clicking Start and the
  // first edited frame. Prewarming happens as soon as a reference is chosen.
  const getReferenceDataUri = (fileOverride) => {
    const file = fileOverride || selectedFile;
    const enhance = Boolean(enhanceMask);
    if (!file) return Promise.reject(new Error("Choose a reference image first."));
    const cache = referenceDataUriCacheRef.current;
    if (cache.file === file && cache.enhance === enhance && cache.promise) {
      return cache.promise;
    }
    const entry = {
      file,
      enhance,
      promise: prepareReferenceImageForUpload(file, { enhance }).then((prepared) =>
        fileToViduDataUri(prepared)
      ),
    };
    referenceDataUriCacheRef.current = entry;
    entry.promise.catch(() => {
      if (referenceDataUriCacheRef.current === entry) {
        referenceDataUriCacheRef.current = { file: null, enhance: null, promise: null };
      }
    });
    return entry.promise;
  };

  useEffect(() => {
    if (!selectedFile) return undefined;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      if (!cancelled) getReferenceDataUri(selectedFile).catch(() => {});
    }, 250);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedFile, enhanceMask]);

  const referenceCacheMatchesCurrentFile = () =>
    Boolean(selectedFile && referenceBoundToFileRef.current === selectedFile && referenceImageRefId.current);

  // Composite the uploaded character onto the scene, then send it with
  // subject_replacement. Vidu can only do one edit per stream, so this keeps
  // the character reference applied while giving Vidu the scene to work from.
  const getSceneCompositeDataUri = (scene) => {
    const file = selectedFile;
    if (!file) return assetUrlToDataUri(scene.image);
    const enhance = Boolean(enhanceMask);
    const portrait = isMobileWebStudio || isMobileLayout || isMobileUserAgent();
    const cacheKey = `${scene.id}|${file.name}|${file.size}|${file.lastModified}|${enhance ? 1 : 0}|${portrait ? "p" : "l"}`;
    const cache = sceneDataUriCacheRef.current;
    if (!cache.has(cacheKey)) {
      const pending = (async () => {
        const [sceneFile, characterFile] = await Promise.all([
          fetchSceneImageFile(scene),
          prepareReferenceImageForUpload(file, { enhance }),
        ]);
        const compositeFile = await composeSceneReferenceImage(sceneFile, characterFile, { portrait });
        return fileToViduDataUri(compositeFile);
      })().catch((err) => {
        cache.delete(cacheKey);
        throw err;
      });
      cache.set(cacheKey, pending);
    }
    return cache.get(cacheKey);
  };

  const applyViduEdit = async ({ imageUrl, editingType, sceneId = "", note = "" }) => {
    const controller = viduControllerRef.current;
    if (!controller) {
      setActiveBackgroundSceneId(sceneId);
      setBackgroundUpdatedNote(note);
      return;
    }
    setApplyingSceneId(sceneId || editingType || "custom");
    setSceneTransitionActive(true);
    setStatus("SWITCHING VIDU SCENE...");
    try {
      controller.switchPrompt({ imageUrl, editingType });
      setActiveBackgroundSceneId(sceneId);
      setBackgroundUpdatedNote(note);
      setStatus("SCENE UPDATED // LIVE TRANSFORM");
      window.setTimeout(() => setSceneTransitionActive(false), 2000);
      window.setTimeout(() => setApplyingSceneId(""), 1600);
      window.setTimeout(() => setBackgroundUpdatedNote(""), 4000);
    } catch (err) {
      setSceneTransitionActive(false);
      setApplyingSceneId("");
      setStatus(`VIDU SWITCH FAILED: ${err?.message || "try again"}`);
    }
  };

  const selectBackgroundScene = async (scene) => {
    if (!backgroundChangerAccess) return;
    setUseReferenceBackground(false);
    if (!viduControllerRef.current) {
      setActiveBackgroundSceneId(scene.id);
      setBackgroundUpdatedNote(`“${scene.label}” will start with your next live session.`);
      setStatus("SCENE PRESET SELECTED");
      return;
    }
    setApplyingSceneId(scene.id);
    try {
      const imageUrl = await getSceneCompositeDataUri(scene);
      await applyViduEdit({
        imageUrl,
        editingType: "subject_replacement",
        sceneId: scene.id,
        note: `Character + ${scene.label}`,
      });
    } catch (err) {
      setApplyingSceneId("");
      setStatus(`SCENE LOAD FAILED: ${err?.message || "try again"}`);
    }
  };

  const selectCharacterMode = async () => {
    setUseReferenceBackground(false);
    setActiveBackgroundSceneId("");
    if (!viduControllerRef.current) {
      setBackgroundUpdatedNote("Character swap selected for the next session.");
      setStatus("CHARACTER SWAP SELECTED");
      return;
    }
    if (!selectedFile) {
      setStatus("UPLOAD A REFERENCE PHOTO FIRST");
      return;
    }
    try {
      setStatus("SWITCHING VIDU REFERENCE...");
      const imageUrl = await getReferenceDataUri(selectedFile);
      await applyViduEdit({
        imageUrl,
        editingType: "subject_replacement",
        note: "Character swap active",
      });
    } catch (err) {
      setStatus(`VIDU SWITCH FAILED: ${err?.message || "try again"}`);
    }
  };

  const handleReferenceBackgroundToggle = async (checked) => {
    if (!backgroundChangerAccess) return;
    setUseReferenceBackground(checked);
    setActiveBackgroundSceneId("");
    if (!viduControllerRef.current) {
      setBackgroundUpdatedNote(
        checked ? "Reference photo background selected for the next session." : "Character swap selected."
      );
      return;
    }
    if (!selectedFile) return;
    try {
      setStatus("SWITCHING VIDU BACKGROUND...");
      const imageUrl = await getReferenceDataUri(selectedFile);
      await applyViduEdit({
        imageUrl,
        editingType: checked ? "background_replacement" : "subject_replacement",
        note: checked ? "Reference photo as background" : "Character swap active",
      });
    } catch (err) {
      setStatus(`VIDU SWITCH FAILED: ${err?.message || "try again"}`);
    }
  };

  // Vidu can swap the reference image / scenario live via switch_prompt.
  const switchViduReference = async (file) => {
    const controller = viduControllerRef.current;
    if (!controller) return;
    try {
      setStatus("SWITCHING VIDU REFERENCE...");
      setActiveBackgroundSceneId("");
      const imageUrl = await getReferenceDataUri(file);
      if (viduControllerRef.current !== controller) return;
      controller.switchPrompt({
        imageUrl,
        editingType: useReferenceBackground ? "background_replacement" : "subject_replacement",
      });
      setStatus("SCENE UPDATED // LIVE TRANSFORM");
    } catch (err) {
      setStatus(`VIDU SWITCH FAILED: ${err?.message || "try again"}`);
    }
  };

  const handleFileChange = (file) => {
    if (!file) return;
    invalidateReferenceCache();
    referenceImageSourceRef.current = file;
    setSelectedFile(file);
    if (imagePreviewUrlRef.current) {
      URL.revokeObjectURL(imagePreviewUrlRef.current);
    }
    const previewUrl = URL.createObjectURL(file);
    imagePreviewUrlRef.current = previewUrl;
    setImagePreview(previewUrl);
    if (viduControllerRef.current) {
      void switchViduReference(file);
      return;
    }
    setStatus("PAYLOAD READY FOR TRANSMISSION");
  };

  const handleReferenceSlotUpload = (index, file) => {
    if (!file) return;
    const preview = URL.createObjectURL(file);
    setReferenceSlots((prev) => {
      const next = [...prev];
      const existing = next[index];
      if (existing?.preview) URL.revokeObjectURL(existing.preview);
      next[index] = { file, preview };
      return next;
    });
    handleFileChange(file);
  };

  const openReferenceSlot = (index) => {
    pendingReferenceSlotRef.current = index;
    if (referenceSlotInputRef.current) {
      referenceSlotInputRef.current.value = "";
      referenceSlotInputRef.current.click();
    }
  };

  const selectReferenceSlot = (index) => {
    const slot = referenceSlots[index];
    if (slot?.file) {
      if (selectedFile !== slot.file) handleFileChange(slot.file);
      return;
    }
    openReferenceSlot(index);
  };

  const openNextReferenceSlot = () => {
    const emptyIndex = referenceSlots.findIndex((slot) => !slot);
    openReferenceSlot(emptyIndex === -1 ? 0 : emptyIndex);
  };

  const getPromptComposeOptions = () => ({
    useReferenceBackground: backgroundChangerAccess && useReferenceBackground && Boolean(selectedFile),
  });

  const getPromptText = () => {
    if (backgroundChangerAccess && useReferenceBackground && selectedFile) return "";
    const text = transformationPrompt.trim() || DEFAULT_TRANSFORMATION_PROMPT;
    if (!backgroundChangerAccess && hasBackgroundIntent(text)) return DEFAULT_TRANSFORMATION_PROMPT;
    return text;
  };


  const assertViduConfigured = async () => {
    let res;
    try {
      res = await fetch(`${LEDGER_URL}/api/vidu/config`, { headers: authHeaders() });
    } catch {
      throw new Error(
        "Cannot reach the ledger backend to check Vidu config. Make sure it is running."
      );
    }
    const data = await res.json().catch(() => ({}));
    if (res.status === 401 || res.status === 403) {
      handleTokenRejected(data.error || "Your access token was rejected. Please re-enter it.");
      throw new Error("Access token rejected.");
    }
    if (!res.ok) {
      throw new Error(data.error || `Vidu config check failed (HTTP ${res.status}).`);
    }
    if (!data.has_api_key) {
      throw new Error(
        "Vidu is not configured on the server. Add VIDU_API_KEY to ledger-backend/.env and restart the backend."
      );
    }
  };

  const startViduSession = async () => {
    if (!selectedFile) throw new Error("Choose a reference image first.");

    const activeScene = backgroundChangerAccess && activeBackgroundSceneId
      ? BACKGROUND_SCENES.find((scene) => scene.id === activeBackgroundSceneId) || null
      : null;
    const inNativeCallSession = nativeCallActiveRef.current || Boolean(telegramCall || whatsappCall || messengerCall);
    let customAudioStream = null;
    if (vcEnabledRef.current) {
      try {
        const ctrl = ensureVoiceController();
        const vcRes = await ctrl.enable(vcSelectedVoiceIdRef.current || undefined);
        if (vcRes.ok) {
          releaseVoiceViduStream();
          vcViduStreamRef.current = ctrl.createOutputStream();
          customAudioStream = vcViduStreamRef.current;
        } else {
          setVcEnabled(false);
          vcEnabledRef.current = false;
          setVcStatus("error");
          setVcError(vcRes.reason || "Could not start ElevenLabs voice.");
        }
      } catch { /* fall back to normal mic path */ }
    }
    const audioEnabled = customAudioStream ? true : (inNativeCallSession ? false : (isMobileWebStudio ? mobileMicEnabled : true));
    // Mobile web studio has no local preview element, so any stream from the
    // setup "camera ready" step would contend with AliRTC's own capture.
    if (!localVideoRef.current && localStreamRef.current) {
      stopLocalVideoStream();
    }

    setStatus(activeScene ? "PREPARING SCENE..." : "PREPARING REFERENCE...");
    const configPromise = assertViduConfigured();
    let imageUrl;
    let editingType = "subject_replacement";
    if (activeScene) {
      imageUrl = await getSceneCompositeDataUri(activeScene);
      editingType = "subject_replacement";
    } else {
      imageUrl = await getReferenceDataUri(selectedFile);
      editingType = useReferenceBackground ? "background_replacement" : "subject_replacement";
    }
    await configPromise;

    if (outputVideoRef.current) {
      outputVideoRef.current.srcObject = null;
      outputVideoRef.current.muted = true;
    }

    const portraitLongSide = outputQuality === "360p" ? 640 : 960;
    setReferenceHoldVisible(true);
    scheduleReferenceReveal(10000); // hard ceiling if subscription event never fires
    const portraitCamera = isMobileWebStudio || isMobileLayout || isMobileUserAgent();
    setStatus("CONNECTING TO VIDU RENDERER...");
    const controller = await startViduEditing({
      ledgerUrl: LEDGER_URL,
      token: normalizeAccessToken(accessToken),
      authHeaders,
      imageUrl,
      editingType,
      deviceId: selectedVideoDeviceIdRef.current || undefined,
      videoWidth: portraitCamera ? Math.round((portraitLongSide * 9) / 16) : undefined,
      videoHeight: portraitCamera ? portraitLongSide : undefined,
      audioEnabled,
      audioStream: customAudioStream || undefined,
      audioDeviceId: isMobileWebStudio ? undefined : selectedAudioDeviceIdRef.current || undefined,
      localVideo: localVideoRef.current,
      outputVideo: outputCaptureVideoRef.current || outputVideoRef.current,
      onLive: () => {
        if (!isRunningRef.current) return;
        // The renderer accepted the session, but the edited stream is not visible
        // yet (RTC join + first transformed frames still pending). Do NOT start
        // billing here — credits must only run once output is actually live.
        setStatus("VIDU RENDERER LIVE — WAITING FOR EDITED STREAM…");
      },
      onSubscribed: () => {
        if (!isRunningRef.current) return;
        // Billing is opened by armFirstFrameBilling() the moment a real output
        // frame is presented — not here, where the remote view has only just
        // been bound and the meter is not yet warranted.
        transformOutputReadyRef.current = true;
        // AliRTC binds video.srcObject asynchronously (inside a timer + promise),
        // so reading it synchronously right here always gets null. Poll briefly
        // until the stream is attached to our persistent capture <video>.
        if (outputStreamSyncTimerRef.current) {
          window.clearInterval(outputStreamSyncTimerRef.current);
          outputStreamSyncTimerRef.current = null;
        }
        let streamSyncTries = 0;
        const syncStream = () => {
          const stream = outputCaptureVideoRef.current?.srcObject || null;
          if (stream) {
            setOutputStream(stream);
          }
          if (stream || !isRunningRef.current || ++streamSyncTries >= 60) {
            if (outputStreamSyncTimerRef.current) {
              window.clearInterval(outputStreamSyncTimerRef.current);
              outputStreamSyncTimerRef.current = null;
            }
          }
        };
        syncStream();
        outputStreamSyncTimerRef.current = window.setInterval(syncStream, 100);
        // Reveal transformed stream 3s after subscription so the initial raw webcam
        // pass-through never flashes before the character is rendered.
        scheduleReferenceReveal(3000);
        setStatus("VIDU LIVE — EDITING ACTIVE");
        if (!suppressMobileTheaterRef.current && shouldUseMobileTheater()) {
          void enterOutputTheater({ silent: true, force: true, requireStream: false });
        }
      },
      onEvent: (event) => {
        if (!isRunningRef.current) return;
        if (event.event) console.debug("[vidu]", event.event, event);
        if (event.event === "status" && event.message) {
          setStatus(String(event.message).toUpperCase());
        } else if (
          event.event === "action_error" ||
          event.event === "switch_error" ||
          event.event === "fatal" ||
          event.event === "rtc_error" ||
          event.event === "rtc_device_error" ||
          event.event === "local_preview_error" ||
          event.event === "local_preview_missing" ||
          event.event === "local_preview_warning" ||
          event.event === "audio_device_warning"
        ) {
          const detail = event.message || event.code || event.error_code || "media error";
          setStatus(`VIDU: ${String(detail)}`.toUpperCase().slice(0, 180));
        }
      },
    });

    if (!isRunningRef.current) {
      await controller.hangup();
      return;
    }
    viduControllerRef.current = controller;
  };

  const loadTelegramContacts = useCallback(async (tokenOverride) => {
    const token = tokenOverride || accessToken;
    if (!token) return;
    try {
      const data = await telegramApi("/api/telegram/chats", { token });
      setTelegramContacts(Array.isArray(data?.chats) ? data.chats : []);
    } catch (e) {
      setCallAppError(e.message || "Failed to load Telegram chats.");
    }
  }, [accessToken]);

  const loadTelegramStatus = useCallback(async (tokenOverride) => {
    const token = tokenOverride || accessToken;
    if (!token) return;
    try {
      const data = await telegramApi("/api/telegram/status", { token });
      setTelegramStatus(data || { configured: false, connected: false, account: null });
      setTelegramConnected(Boolean(data?.connected));
      if (data?.connected) await loadTelegramContacts(token);
    } catch (e) {
      setTelegramStatus({ configured: false, connected: false, account: null, error: e.message, unreachable: true });
      setTelegramConnected(false);
    }
  }, [accessToken, loadTelegramContacts]);

  useEffect(() => {
    if (!accessToken || !isMobileWebStudio) return;
    void loadTelegramStatus();
  }, [accessToken, isMobileWebStudio, loadTelegramStatus]);

  const sendTelegramCode = async (forceSms = false) => {
    setTelegramBusy(true); setCallAppError(""); setStatus(forceSms ? "Requesting Telegram SMS code..." : "Sending Telegram code...");
    try {
      const data = await telegramApi("/api/telegram/send-code", { token: accessToken, method: "POST", body: { phone: telegramHandle, forceSms } });
      setTelegramNeedsPassword(false);
      setStatus(data?.isCodeViaApp
        ? "Code was sent inside your Telegram app (not SMS). Open Telegram to read it, or tap Send via SMS."
        : `SMS code requested for ${data?.phone || telegramHandle}. Enter it below.`);
      return true;
    } catch (e) { setCallAppError(e.message || "Failed to send Telegram code."); setStatus("Telegram code not sent."); return false; }
    finally { setTelegramBusy(false); }
  };

  const signInTelegram = async () => {
    setTelegramBusy(true); setCallAppError(""); setStatus("Connecting Telegram...");
    try {
      const data = await telegramApi("/api/telegram/sign-in", { token: accessToken, method: "POST", body: { phone: telegramHandle, code: telegramCode, password: telegramPassword } });
      setTelegramConnected(Boolean(data?.connected));
      setTelegramStatus({ configured: true, connected: true, account: data?.account || null });
      setTelegramNeedsPassword(false);
      setTelegramPassword("");
      setStatus("Telegram connected.");
      await loadTelegramContacts();
      return true;
    } catch (e) {
      if (e?.data?.passwordRequired) setTelegramNeedsPassword(true);
      setCallAppError(e.message || "Failed to connect Telegram.");
      setStatus("Telegram connection failed.");
      return false;
    } finally { setTelegramBusy(false); }
  };

  const loadTelegramMessages = useCallback(async (chat) => {
    if (!chat?.id || !accessToken) return;
    try {
      const params = `chatId=${encodeURIComponent(chat.id)}&accessHash=${encodeURIComponent(chat.accessHash || "")}`;
      const data = await telegramApi(`/api/telegram/messages?${params}`, { token: accessToken });
      setTelegramMessages(Array.isArray(data?.messages) ? data.messages : []);
    } catch (e) {
      setCallAppError(e.message || "Failed to load chat messages.");
    }
  }, [accessToken]);

  useEffect(() => {
    if (!selectedTelegramContact?.id || mobileWorkspace !== "connect" || !telegramConnected) return undefined;
    void loadTelegramMessages(selectedTelegramContact);
    const interval = window.setInterval(() => {
      void loadTelegramMessages(selectedTelegramContact);
    }, 5000);
    return () => window.clearInterval(interval);
  }, [selectedTelegramContact, mobileWorkspace, telegramConnected, loadTelegramMessages]);

  useEffect(() => {
    if (!telegramMessagesEndRef.current) return;
    telegramMessagesEndRef.current.scrollIntoView({ block: "end" });
  }, [telegramMessages.length, selectedTelegramContact?.id]);

  const sendTelegramChatText = async () => {
    const text = telegramDraft.trim();
    if (!text || !selectedTelegramContact?.id || telegramChatBusy) return;
    setTelegramChatBusy(true);
    setCallAppError("");
    try {
      await telegramApi("/api/telegram/send-message", {
        token: accessToken,
        method: "POST",
        body: { toId: selectedTelegramContact.id, accessHash: selectedTelegramContact.accessHash || "", message: text },
      });
      setTelegramDraft("");
      await loadTelegramMessages(selectedTelegramContact);
    } catch (e) {
      setCallAppError(e.message || "Failed to send message.");
    } finally {
      setTelegramChatBusy(false);
    }
  };

  const endTelegramCall = useCallback(async () => {
    try {
      await telegramApi("/api/telegram/call/end", { token: accessToken, method: "POST", body: { reason: "user_end" } });
    } catch { /* ignore */ }
    suppressMobileTheaterRef.current = false;
    stopTransformationRef.current?.();
    setTelegramCall(null);
  }, [accessToken]);

  // === Guarded post-ring live transformation (shared by Telegram/WhatsApp/Messenger) ===
  // Once a call is placed/ringing, live transformation failure must NEVER end the call.
  // Instead show an inline Retry banner and feed frames as soon as the stream is live.
  const settleCallTransformation = async (setCallFn) => {
    const deadline = Date.now() + 18000;
    while (Date.now() < deadline && !isRunningRef.current) {
      if (!startInProgressRef.current && lastTransformFailRef.current) break;
      await new Promise((r) => setTimeout(r, 350));
    }
    if (isRunningRef.current) {
      setCallFn((prev) => (prev ? { ...prev, transformState: "live", transformError: "" } : prev));
      return true;
    }
    const reason = lastTransformFailRef.current || "Live character feed is still starting (check credits & camera permission).";
    setCallFn((prev) => (prev ? { ...prev, transformState: "failed", transformError: reason } : prev));
    return false;
  };

  const runCallTransformationSafe = (setCallFn) => {
    return (!isRunningRef.current ? startTransformation() : Promise.resolve())
      .catch((e) => {
        if (!lastTransformFailRef.current) lastTransformFailRef.current = e?.message || "Live transformation failed";
      })
      .then(() => settleCallTransformation(setCallFn));
  };

  const retryCallLiveTransform = (kind) => {
    const setCallFn = kind === "telegram" ? setTelegramCall : kind === "whatsapp" ? setWhatsappCall : setMessengerCall;
    setCallAppError("");
    setCallFn((prev) => (prev ? { ...prev, transformState: "starting", transformError: "" } : prev));
    void runCallTransformationSafe(setCallFn);
  };

  useEffect(() => {
    if (!isRunning || !outputStream) return;
    setWhatsappCall((prev) => (prev?.transformState === "failed" ? { ...prev, transformState: "live", transformError: "" } : prev));
    setTelegramCall((prev) => (prev?.transformState === "failed" ? { ...prev, transformState: "live", transformError: "" } : prev));
    setMessengerCall((prev) => (prev?.transformState === "failed" ? { ...prev, transformState: "live", transformError: "" } : prev));
  }, [isRunning, outputStream]);

  // === Real two-way call audio (mic -> recipient, recipient -> speaker) ===
  const activeAudioCallKind = (whatsappCall && !["ended", "declined", "busy", "missed", "error"].includes(whatsappCall.status))
    ? "whatsapp"
    : (telegramCall && !["ended", "declined", "busy", "missed", "error"].includes(telegramCall.status))
      ? "telegram"
      : (messengerCall && !["ended", "declined", "busy", "missed", "error"].includes(messengerCall.status))
        ? "messenger"
        : "";

  useEffect(() => {
    if (!activeAudioCallKind || !accessToken) return undefined;
    const session = new CallAudioClient({
      app: activeAudioCallKind,
      accessToken,
      ledgerUrl: LEDGER_URL,
      initialMicMuted: callMicMuted,
      initialSpeakerMuted: callSpeakerMuted,
      micStartDelayMs: isRunningRef.current ? 0 : 1500,
      onStatus: (status, message) => setCallAudioState({ status, message }),
    });
    callAudioClientRef.current = session;
    void session.start();
    return () => {
      session.stop();
      if (callAudioClientRef.current === session) callAudioClientRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeAudioCallKind, accessToken]);

  const anyNativeCallRunning = Boolean(
    (whatsappCall && !["ended", "declined", "busy", "missed", "error"].includes(whatsappCall.status)) ||
    (telegramCall && !["ended", "declined", "busy", "missed", "error"].includes(telegramCall.status)) ||
    (messengerCall && !["ended", "declined", "busy", "missed", "error"].includes(messengerCall.status))
  );
  useEffect(() => {
    nativeCallActiveRef.current = anyNativeCallRunning;
  }, [anyNativeCallRunning]);

  useEffect(() => {
    callAudioClientRef.current?.setMicMuted(callMicMuted);
  }, [callMicMuted]);

  useEffect(() => {
    callAudioClientRef.current?.setSpeakerMuted(callSpeakerMuted);
  }, [callSpeakerMuted]);

  // Keep native call output <video> muted — audio comes via CallAudioClient, not Vidu echo.
  useEffect(() => {
    if (!activeAudioCallKind) return;
    const v = outputVideoRef.current;
    if (v) v.muted = true;
    if (outputCaptureVideoRef.current) outputCaptureVideoRef.current.muted = true;
  }, [activeAudioCallKind, outputStream]);

  const toggleCallMic = () => {
    const next = !callMicMuted;
    setCallMicMuted(next);
    setMobileMicEnabled(!next);
    callAudioClientRef.current?.resumeAudio();
    callAudioClientRef.current?.setMicMuted(next);
  };

  const toggleCallSpeaker = () => {
    const next = !callSpeakerMuted;
    setCallSpeakerMuted(next);
    callAudioClientRef.current?.setSpeakerMuted(next);
    callAudioClientRef.current?.resumeAudio();
  };

  const renderCallAudioButtons = () => (
    <div className="itc-call-audio-wrap">
      <div className="itc-call-audio-row">
        <button
          type="button"
          className={`itc-call-audio-btn${callMicMuted ? " is-muted" : ""}`}
          onClick={toggleCallMic}
          aria-label={callMicMuted ? "Unmute microphone" : "Mute microphone"}
        >
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            {callMicMuted ? <><path d="m2 2 20 20" /><path d="M18.89 13.23A7.12 7.12 0 0 0 19 12v-2" /><path d="M5 10v2a7 7 0 0 0 12 5" /><path d="M15 9.34V5a3 3 0 0 0-5.68-1.33" /><path d="M9 9v3a3 3 0 0 0 5.12 2.12" /><path d="M12 19v3" /></> : <><rect x="9" y="2" width="6" height="12" rx="3" /><path d="M5 10a7 7 0 0 0 14 0" /><path d="M12 17v4" /></>}
          </svg>
          <span>{callMicMuted ? "Mic off" : "Mic on"}</span>
        </button>
        <button
          type="button"
          className={`itc-call-audio-btn${callSpeakerMuted ? " is-muted" : ""}`}
          onClick={toggleCallSpeaker}
          aria-label={callSpeakerMuted ? "Turn speaker on" : "Turn speaker off"}
        >
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            {callSpeakerMuted ? <><path d="m11 5-6 4H2v6h3l6 4V5z" /><path d="m23 9-6 6M17 9l6 6" /></> : <><path d="m11 5-6 4H2v6h3l6 4V5z" /><path d="M15.5 8.5a5 5 0 0 1 0 7M19 5a10 10 0 0 1 0 14" /></>}
          </svg>
          <span>{callSpeakerMuted ? "Speaker off" : "Speaker on"}</span>
        </button>
      </div>
      {callAudioState.message && (callAudioState.status === "connecting" || callAudioState.status === "mic_error" || callAudioState.status === "error" || callAudioState.status === "need_unlock") && (
        callAudioState.status === "need_unlock" ? (
          <button type="button" className="itc-call-audio-note is-warn is-tappable" onClick={() => callAudioClientRef.current?.resumeAudio()}>
            {callAudioState.message}
          </button>
        ) : (
          <div className={`itc-call-audio-note${callAudioState.status !== "connecting" ? " is-warn" : ""}`}>{callAudioState.message}</div>
        )
      )}
    </div>
  );

  // === Mobile ElevenLabs voice changer (Studio lip-sync + native call audio) ===
  vcEnabledRef.current = vcEnabled;
  vcSelectedVoiceIdRef.current = vcSelectedVoiceId;
  vcVoicesRef.current = vcVoices;

  vcHandleStateRef.current = ({ status, message }) => {
    if (status === "auto_off") {
      vcEnabledRef.current = false;
      setVcEnabled(false);
      setVcStatus("error");
      setVcError(message || "Voice engine stopped — switched back to your natural voice.");
      setVcMessage("");
      return;
    }
    if (status === "auth_rejected") {
      vcEnabledRef.current = false;
      setVcEnabled(false);
      setVcStatus("error");
      handleTokenRejected(message || "Your access token was rejected. Please re-enter it.");
      return;
    }
    setVcStatus(status);
    setVcMessage(message || "");
  };

  const ensureVoiceController = () => {
    if (!vcCtrlRef.current || vcCtrlRef.current.disposed) {
      vcCtrlRef.current = new ElevenLabsVoiceController({
        ledgerUrl: LEDGER_URL,
        accessToken,
        platform: getClientPlatform(),
        onState: (payload) => vcHandleStateRef.current?.(payload),
      });
    }
    return vcCtrlRef.current;
  };

  const releaseVoiceStreamRef = (ref) => {
    const stream = ref.current;
    if (stream) {
      try { vcCtrlRef.current?.releaseOutputStream(stream); } catch { /* ignore */ }
      ref.current = null;
    }
  };

  const releaseVoiceViduStream = () => releaseVoiceStreamRef(vcViduStreamRef);

  const releaseAllVoiceStreams = () => {
    releaseVoiceStreamRef(vcCallStreamRef);
    releaseVoiceStreamRef(vcViduStreamRef);
  };

  const loadVoiceChangerStatus = async () => {
    try {
      const ctrl = ensureVoiceController();
      const data = await ctrl.fetchStatus();
      setVcStatusInfo(data);
      return data;
    } catch {
      return null;
    }
  };

  const loadElevenLabsVoices = async () => {
    setVcVoicesLoading(true);
    setVcVoicesError("");
    try {
      const ctrl = ensureVoiceController();
      const { voices } = await ctrl.fetchVoices();
      setVcVoices(voices);
      const current = vcSelectedVoiceIdRef.current;
      if (!current || (voices.length && !voices.some((v) => v.voice_id === current))) {
        if (voices[0]?.voice_id) setVcSelectedVoiceId(voices[0].voice_id);
      }
      return { voices, error: "" };
    } catch (e) {
      const msg = e?.data?.voiceChanger === false
        ? (e?.message || VOICE_UPGRADE_MESSAGE)
        : (e?.message || "Could not load ElevenLabs voices.");
      setVcVoicesError(msg);
      if (e?.data?.voiceChanger === false) {
        setVcStatusInfo((prev) => ({ ...(prev || {}), configured: true, voiceChangerAccess: false, upgradeMessage: msg }));
      }
      return { voices: [], error: msg };
    } finally {
      setVcVoicesLoading(false);
    }
  };

  const attachVoiceToActiveCall = () => {
    const ctrl = vcCtrlRef.current;
    if (!ctrl || !ctrl.isCapturing() || !callAudioClientRef.current) return;
    let stream = vcCallStreamRef.current;
    if (!stream || !stream.getAudioTracks()[0] || stream.getAudioTracks()[0].readyState !== "live") {
      releaseVoiceStreamRef(vcCallStreamRef);
      stream = ctrl.createOutputStream();
      vcCallStreamRef.current = stream;
    }
    if (stream) callAudioClientRef.current.setExternalMicStream(stream);
  };

  const handleToggleVoiceChanger = async (nextOn) => {
    if (vcBusyRef.current) return;
    if (!nextOn) {
      setVcEnabled(false);
      vcEnabledRef.current = false;
      setVcError("");
      setVcStatus("off");
      setVcMessage("");
      const ctrl = vcCtrlRef.current;
      ctrl?.setBypass();
      if (!activeAudioCallKind && !isRunningRef.current) {
        ctrl?.stopCapture();
        releaseAllVoiceStreams();
      }
      return;
    }

    vcBusyRef.current = true;
    setVcBusy(true);
    setVcError("");
    setVcStatus("connecting");
    setVcMessage("Checking ElevenLabs voice service...");
    try {
      const st = (await loadVoiceChangerStatus()) || vcStatusInfo;
      if (st && st.voiceChangerAccess === false) {
        setVcStatus("error");
        setVcError(st.upgradeMessage || VOICE_UPGRADE_MESSAGE);
        return;
      }
      if (st && st.configured === false) {
        setVcStatus("error");
        setVcError("ElevenLabs is not set up on the backend yet. Add ELEVENLABS_API_KEY in Railway Variables, then tap Refresh.");
        return;
      }

      let list = vcVoicesRef.current || [];
      if (!list.length) {
        const fetched = await loadElevenLabsVoices();
        list = fetched.voices;
        if (!list.length) {
          setVcStatus("error");
          setVcError(fetched.error || "No ElevenLabs voices available on this account.");
          return;
        }
      }

      const chosen = vcSelectedVoiceIdRef.current && list.some((v) => v.voice_id === vcSelectedVoiceIdRef.current)
        ? vcSelectedVoiceIdRef.current
        : list[0].voice_id;
      setVcSelectedVoiceId(chosen);
      vcSelectedVoiceIdRef.current = chosen;

      const ctrl = ensureVoiceController();
      setVcEnabled(true);
      vcEnabledRef.current = true;
      const res = await ctrl.enable(chosen);
      if (!res.ok) {
        setVcEnabled(false);
        vcEnabledRef.current = false;
        setVcStatus("error");
        setVcError(res.reason || "Could not start ElevenLabs voice changer.");
        if (!activeAudioCallKind && !isRunningRef.current) {
          ctrl.stopCapture();
          releaseAllVoiceStreams();
        }
        return;
      }
      attachVoiceToActiveCall();
    } catch (e) {
      setVcEnabled(false);
      vcEnabledRef.current = false;
      setVcStatus("error");
      setVcError(e?.message || "Could not start ElevenLabs voice changer.");
    } finally {
      vcBusyRef.current = false;
      setVcBusy(false);
    }
  };

  const handleSelectVoiceChangerVoice = (voiceId) => {
    if (!voiceId) return;
    setVcSelectedVoiceId(voiceId);
    vcSelectedVoiceIdRef.current = voiceId;
    if (vcEnabledRef.current && vcCtrlRef.current) {
      void vcCtrlRef.current.setVoice(voiceId);
    }
  };

  const stopVoicePreviewPlayback = () => {
    if (vcPreviewAudioRef.current) {
      try { vcPreviewAudioRef.current.pause(); } catch { /* ignore */ }
      vcPreviewAudioRef.current = null;
    }
    if (vcPreviewUrlRef.current) {
      try { URL.revokeObjectURL(vcPreviewUrlRef.current); } catch { /* ignore */ }
      vcPreviewUrlRef.current = "";
    }
  };

  const playPreviewUrl = (url, voiceId) => new Promise((resolve, reject) => {
    stopVoicePreviewPlayback();
    const audio = new Audio(url);
    vcPreviewAudioRef.current = audio;
    setVcPreviewPlayingId(voiceId);
    audio.onended = () => {
      if (vcPreviewAudioRef.current !== audio) { resolve(); return; }
      setVcPreviewPlayingId("");
      if (vcPreviewUrlRef.current) {
        try { URL.revokeObjectURL(vcPreviewUrlRef.current); } catch { /* ignore */ }
        vcPreviewUrlRef.current = "";
      }
      vcPreviewAudioRef.current = null;
      resolve();
    };
    audio.onerror = () => {
      if (vcPreviewAudioRef.current !== audio) { resolve(); return; }
      setVcPreviewPlayingId("");
      vcPreviewAudioRef.current = null;
      reject(new Error("Audio preview failed to load"));
    };
    audio.play().catch(reject);
  });

  const handlePreviewVoiceChanger = async (voiceId) => {
    if (!voiceId) return;
    if (vcPreviewPlayingId === voiceId) {
      stopVoicePreviewPlayback();
      setVcPreviewPlayingId("");
      return;
    }
    stopVoicePreviewPlayback();
    setVcPreviewBusyId(voiceId);
    setVcError("");
    try {
      const voiceObj = (vcVoicesRef.current || []).find((v) => v.voice_id === voiceId);
      if (voiceObj?.preview_url) {
        try {
          await playPreviewUrl(voiceObj.preview_url, voiceId);
          return;
        } catch { /* preview_url expired/blocked -> fall back to TTS preview */ }
      }

      const res = await fetch(`${LEDGER_URL}/api/voice/preview-tts`, {
        method: "POST",
        headers: { ...authHeaders(), "Content-Type": "application/json" },
        body: JSON.stringify({ voice_id: voiceId }),
      });
      if (res.status === 401) {
        handleTokenRejected("Your access token was rejected. Please re-enter it.");
        return;
      }
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || `Voice preview failed (HTTP ${res.status}).`);
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      vcPreviewUrlRef.current = url;
      await playPreviewUrl(url, voiceId);
    } catch (e) {
      setVcPreviewPlayingId("");
      setVcError(e?.message || "Could not play voice preview.");
    } finally {
      setVcPreviewBusyId("");
    }
  };

  const handleCloneVoice = async (file, name, removeBg) => {
    if (vcCloneBusy) return { ok: false };
    setVcCloneBusy(true);
    setVcCloneError("");
    setVcCloneSuccess("");
    try {
      const ctrl = ensureVoiceController();
      const res = await ctrl.cloneVoice(file, name, removeBg);
      if (!res.voice_id) throw new Error("ElevenLabs did not return a voice ID.");

      setVcSelectedVoiceId(res.voice_id);
      vcSelectedVoiceIdRef.current = res.voice_id;
      await loadElevenLabsVoices();
      setVcSelectedVoiceId(res.voice_id);
      vcSelectedVoiceIdRef.current = res.voice_id;

      if (vcEnabledRef.current) void ctrl.setVoice(res.voice_id);

      if (res.warning) {
        setVcCloneError(res.warning);
        return { ok: false };
      }
      setVcCloneSuccess(`Cloned voice added${name ? `: ${name}` : ""} and selected!`);
      return { ok: true };
    } catch (e) {
      if (e?.status === 401) {
        handleTokenRejected("Your access token was rejected. Please re-enter it.");
      }
      setVcCloneError(e?.message || "Could not clone voice from that recording.");
      return { ok: false };
    } finally {
      setVcCloneBusy(false);
    }
  };

  // Link ElevenLabs voice bus stream into active native call audio, and clean up
  // ONLY on an actual call-end transition (never stop engine on status changes).
  const prevAudioCallKindForVoiceRef = useRef("");
  useEffect(() => {
    if (activeAudioCallKind) {
      if (vcEnabled) attachVoiceToActiveCall();
    } else if (prevAudioCallKindForVoiceRef.current) {
      releaseVoiceStreamRef(vcCallStreamRef);
      if (!isRunningRef.current && vcCtrlRef.current) {
        vcCtrlRef.current.stopCapture();
      }
    }
    prevAudioCallKindForVoiceRef.current = activeAudioCallKind;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeAudioCallKind, vcEnabled]);

  // Load backend ElevenLabs status lazily when user enters Studio or Calling Apps.
  useEffect(() => {
    if (!accessToken || !isMobileWebStudio) return;
    if (mobileWorkspace !== "studio" && mobileWorkspace !== "apps") return;
    void (async () => {
      const st = await loadVoiceChangerStatus();
      if (st && st.configured !== false && st.voiceChangerAccess !== false && !(vcVoicesRef.current || []).length) {
        void loadElevenLabsVoices();
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [accessToken, isMobileWebStudio, mobileWorkspace]);

  // Dispose voice engine cleanly on token change/unmount.
  useEffect(() => {
    return () => {
      try { vcCtrlRef.current?.dispose(); } catch { /* ignore */ }
      vcCtrlRef.current = null;
      stopVoicePreviewPlayback();
      setVcPreviewPlayingId("");
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [accessToken]);

  const renderVoiceQuickBar = (onDarkCall = false) => (
    <VoiceQuickBar
      enabled={vcEnabled}
      status={vcStatus}
      voices={vcVoices}
      selectedVoiceId={vcSelectedVoiceId}
      onToggle={(next) => void handleToggleVoiceChanger(next)}
      onSelectVoice={handleSelectVoiceChangerVoice}
      onRefresh={() => void loadElevenLabsVoices()}
      busy={vcBusy}
      onDarkCall={onDarkCall}
    />
  );

  const renderVoiceCard = () => (
    <MobileVoiceCard
      enabled={vcEnabled}
      status={vcStatus}
      message={vcMessage}
      busy={vcBusy}
      voices={vcVoices}
      voicesLoading={vcVoicesLoading}
      voicesError={vcVoicesError}
      selectedVoiceId={vcSelectedVoiceId}
      error={vcError}
      statusInfo={vcStatusInfo}
      onToggle={(next) => void handleToggleVoiceChanger(next)}
      onSelectVoice={handleSelectVoiceChangerVoice}
      onRefreshVoices={() => { void loadVoiceChangerStatus(); void loadElevenLabsVoices(); }}
      onPreviewVoice={(id) => void handlePreviewVoiceChanger(id)}
      previewBusyId={vcPreviewBusyId}
      previewPlayingId={vcPreviewPlayingId}
      studioRunningNoBus={Boolean(isRunning && vcEnabled && !vcViduStreamRef.current)}
      onOpenCredits={() => openMobileTab("credits")}
      cloneBusy={vcCloneBusy}
      cloneError={vcCloneError}
      cloneSuccess={vcCloneSuccess}
      onCloneVoice={handleCloneVoice}
    />
  );

  const startTelegramCall = async () => {
    const contact = selectedTelegramContact;
    if (!contact?.id) { setCallAppError("Pick a chat first."); return; }
    if (!selectedFile) { setCallAppError("Select a reference image in Studio first."); return; }
    setCallAppError("");
    setTelegramChatBusy(true);
    suppressMobileTheaterRef.current = true;
    try {
      if (mobileOutputFocus) await exitOutputTheater();
      if (telegramCall) await endTelegramCall();
    } catch { /* ignore */ }
    suppressMobileTheaterRef.current = true;
    nativeCallActiveRef.current = true;
    setCallMicMuted(!mobileMicEnabled);
    setCallSpeakerMuted(false);
    setCallAudioState({ status: "connecting", message: "Connecting call audio..." });
    setTelegramCall({ contact, status: "starting", statusText: "Starting live transformation...", minimized: false, transformState: "starting", transformError: "" });
    const transformTask = runCallTransformationSafe(setTelegramCall);
    try {
      await telegramApi("/api/telegram/call/start", {
        token: accessToken,
        method: "POST",
        body: { chatId: contact.id, accessHash: contact.accessHash || "" },
      });
    } catch (e) {
      const msg = e?.message || "Could not start Telegram call.";
      setCallAppError(msg);
      try { await telegramApi("/api/telegram/call/end", { token: accessToken, method: "POST", body: { reason: msg } }); } catch { /* ignore */ }
      stopTransformationRef.current?.();
      setTelegramCall(null);
      nativeCallActiveRef.current = false;
      suppressMobileTheaterRef.current = false;
      setTelegramChatBusy(false);
      return;
    }
    setTelegramChatBusy(false);
    setTelegramCall((prev) => (prev ? { ...prev, status: "ringing", statusText: "Ringing on Telegram..." } : prev));
    await transformTask;
  };

  const hasActiveTelegramCall = Boolean(telegramCall);
  useEffect(() => {
    if (!hasActiveTelegramCall || !accessToken) return undefined;
    let cancelled = false;
    let terminal = false;
    const labels = {
      ringing: "Ringing on Telegram...",
      active: "Live transformation",
      ended: "Call ended",
      declined: "Call declined",
      busy: "Contact is busy",
      missed: "No answer",
      error: "Call failed",
    };
    const poll = async () => {
      if (cancelled || terminal) return;
      try {
        const data = await telegramApi("/api/telegram/call/status", { token: accessToken });
        if (cancelled) return;
        const st = data?.call?.status || "ringing";
        const detail = st === "error" && data?.call?.error ? data.call.error : labels[st] || "Ringing on Telegram...";
        setTelegramCall((prev) => (prev ? { ...prev, status: st, statusText: detail } : prev));
        if (["ended", "declined", "busy", "missed", "error"].includes(st)) {
          terminal = true;
          suppressMobileTheaterRef.current = false;
          if (st === "error") setCallAppError(detail);
          stopTransformationRef.current?.();
          window.setTimeout(() => setTelegramCall(null), st === "error" ? 5000 : 3200);
        }
      } catch { /* keep polling */ }
    };
    void poll();
    const id = window.setInterval(poll, 2000);
    return () => {
      cancelled = true;
      window.clearInterval(id);
    };
  }, [hasActiveTelegramCall, accessToken]);

  const isTelegramCallFeeding = Boolean(telegramCall && !["ended", "declined", "busy", "missed", "error"].includes(telegramCall.status));
  useEffect(() => {
    if (!isTelegramCallFeeding || !accessToken) {
      if (telegramRemoteUrlRef.current) {
        URL.revokeObjectURL(telegramRemoteUrlRef.current);
        telegramRemoteUrlRef.current = "";
      }
      if (telegramRemoteImgRef.current) telegramRemoteImgRef.current.removeAttribute("src");
      setTelegramRemoteReady(false);
      return undefined;
    }
    let cancelled = false;
    let inFlight = false;
    let shown = false;
    const initialImg = telegramRemoteImgRef.current;
    const poll = async () => {
      if (cancelled || inFlight) return;
      inFlight = true;
      const controller = new AbortController();
      const timeoutId = window.setTimeout(() => controller.abort(), 5000);
      try {
        const res = await fetch(`${LEDGER_URL}/api/telegram/call/remote-frame`, {
          headers: {
            "X-Access-Token": normalizeAccessToken(accessToken),
            "X-Client-Platform": "mobile",
          },
          signal: controller.signal,
        });
        if (!res.ok || res.status === 204 || cancelled) return;
        const blob = await res.blob();
        if (!blob || blob.size === 0 || cancelled) return;
        const url = URL.createObjectURL(blob);
        // Update the PiP <img> directly so we do NOT re-render the whole App 6x/sec.
        if (telegramRemoteImgRef.current) telegramRemoteImgRef.current.src = url;
        if (telegramRemoteUrlRef.current) URL.revokeObjectURL(telegramRemoteUrlRef.current);
        telegramRemoteUrlRef.current = url;
        if (!shown) {
          shown = true;
          setTelegramRemoteReady(true);
        }
      } catch { /* keep polling */ } finally {
        window.clearTimeout(timeoutId);
        inFlight = false;
      }
    };
    const id = window.setInterval(poll, 200);
    void poll();
    return () => {
      cancelled = true;
      window.clearInterval(id);
      if (telegramRemoteUrlRef.current) {
        URL.revokeObjectURL(telegramRemoteUrlRef.current);
        telegramRemoteUrlRef.current = "";
      }
      if (initialImg) initialImg.removeAttribute("src");
    };
  }, [isTelegramCallFeeding, accessToken]);

  useEffect(() => {
    if (!isTelegramCallFeeding || !accessToken) return undefined;
    let cancelled = false;
    let sending = false;
    const canvas = document.createElement("canvas");
    canvas.width = 540;
    canvas.height = 960;
    const ctx = canvas.getContext("2d", { alpha: false });
    const pushFrame = () => {
      if (cancelled || sending || !ctx) return;
      const callVideo = telegramCallVideoRef.current;
      const video = callVideo && callVideo.readyState >= 2 && callVideo.videoWidth > 0
        ? callVideo
        : (outputCaptureVideoRef.current || outputVideoRef.current);
      if (!video || video.readyState < 2 || !video.videoWidth) return;
      // Set the guard BEFORE drawing/encoding so draw + toBlob + fetch never overlap.
      sending = true;
      try {
        drawVideoFrame(ctx, video, canvas.width, canvas.height, "cover", { fast: true });
      } catch {
        sending = false;
        return;
      }
      canvas.toBlob((blob) => {
        if (cancelled || !blob || blob.size === 0) {
          sending = false;
          return;
        }
        const controller = new AbortController();
        const timeoutId = window.setTimeout(() => controller.abort(), 4000);
        fetch(`${LEDGER_URL}/api/telegram/call/frame`, {
          method: "POST",
          headers: {
            "Content-Type": "image/jpeg",
            "X-Access-Token": normalizeAccessToken(accessToken),
            "X-Client-Platform": "mobile",
          },
          body: blob,
          signal: controller.signal,
        }).catch(() => {}).finally(() => {
          window.clearTimeout(timeoutId);
          sending = false;
        });
      }, "image/jpeg", 0.72);
    };
    const id = window.setInterval(pushFrame, 66);
    return () => {
      cancelled = true;
      window.clearInterval(id);
    };
  }, [isTelegramCallFeeding, accessToken]);

  // Safety net: if outputStream wasn't captured at subscription time, recover it
  // from the always-mounted capture <video> while a Telegram call is active.
  useEffect(() => {
    if (!isTelegramCallFeeding || outputStream) return undefined;
    const id = window.setInterval(() => {
      const s = outputCaptureVideoRef.current?.srcObject || null;
      if (s) setOutputStream(s);
    }, 200);
    return () => window.clearInterval(id);
  }, [isTelegramCallFeeding, outputStream]);

  const hasTelegramCallOverlay = Boolean(telegramCall && !telegramCall.minimized);
  useEffect(() => {
    const video = telegramCallVideoRef.current;
    if (!video || !hasTelegramCallOverlay) return;
    const stream = outputStream || outputCaptureVideoRef.current?.srcObject || null;
    if (stream && !outputStream) setOutputStream(stream);
    if (video.srcObject !== stream) video.srcObject = stream;
    if (stream) video.play?.().catch(() => {});
  }, [outputStream, hasTelegramCallOverlay]);

  useEffect(() => {
    const video = outputVideoRef.current;
    if (!video) return;
    if (video.srcObject !== (outputStream || null)) {
      video.srcObject = outputStream || null;
    }
    if (outputStream) video.play?.().catch(() => {});
  }, [outputStream, isMobileWebStudio, mobileWorkspace, mobileOutputFocus]);

  // === WhatsApp native status & calls ===
  const loadWhatsappStatus = useCallback(async () => {
    if (!accessToken) return;
    try {
      const data = await telegramApi("/api/whatsapp/status", { token: accessToken });
      setWhatsappStatus(data);
      setWhatsappConnected(Boolean(data?.connected));
    } catch { /* sidecar may still be bootstrapping */ }
  }, [accessToken]);

  const loadMessengerStatus = useCallback(async () => {
    if (!accessToken) return;
    try {
      const data = await telegramApi("/api/messenger/status", { token: accessToken });
      setMessengerStatus(data);
      setMessengerConnected(Boolean(data?.connected));
    } catch { /* sidecar may still be bootstrapping */ }
  }, [accessToken]);

  const loadSignalStatus = useCallback(async () => {
    if (!accessToken) return;
    try {
      const data = await telegramApi("/api/signal/status", { token: accessToken });
      setSignalStatus(data);
      setSignalConnected(Boolean(data?.connected));
    } catch { /* sidecar may still be bootstrapping */ }
  }, [accessToken]);

  useEffect(() => {
    if (!accessToken || !isMobileWebStudio) return;
    void loadWhatsappStatus();
    void loadSignalStatus();
    // Only probe Messenger browser session inside Messenger workspace so idle
    // Chromium is not launched when user is on Studio or other apps.
    if (mobileWorkspace === "connect" && selectedCallApp?.packageName === "com.facebook.orca") {
      void loadMessengerStatus();
    }
  }, [accessToken, isMobileWebStudio, mobileWorkspace, selectedCallApp?.packageName, loadWhatsappStatus, loadSignalStatus, loadMessengerStatus]);

  const endWhatsappCall = useCallback(async () => {
    try {
      await telegramApi("/api/whatsapp/call/end", { token: accessToken, method: "POST", body: { reason: "user_end" } });
    } catch { /* ignore */ }
    suppressMobileTheaterRef.current = false;
    stopTransformationRef.current?.();
    setWhatsappCall(null);
  }, [accessToken]);

  const startWhatsappCall = async (chat) => {
    const contact = chat?.id ? { id: chat.id, name: chat.name || "WhatsApp contact" } : null;
    if (!contact) { setCallAppError("Pick a contact first."); return; }
    if (!selectedFile) { setCallAppError("Select a reference image in Studio first."); return; }
    setCallAppError("");
    setTelegramChatBusy(true);
    suppressMobileTheaterRef.current = true;
    try {
      if (mobileOutputFocus) await exitOutputTheater();
      if (whatsappCall) await endWhatsappCall();
    } catch { /* ignore */ }
    suppressMobileTheaterRef.current = true;
    nativeCallActiveRef.current = true;
    setCallMicMuted(!mobileMicEnabled);
    setCallSpeakerMuted(false);
    setCallAudioState({ status: "connecting", message: "Connecting call audio..." });
    setWhatsappCall({ contact, status: "starting", statusText: "Starting live transformation...", transformState: "starting", transformError: "" });
    const transformTask = runCallTransformationSafe(setWhatsappCall);
    try {
      await telegramApi("/api/whatsapp/call/start", {
        token: accessToken,
        method: "POST",
        body: { chatId: contact.id },
      });
    } catch (e) {
      const msg = e?.message || "Could not start WhatsApp call.";
      setCallAppError(msg);
      try { await telegramApi("/api/whatsapp/call/end", { token: accessToken, method: "POST", body: { reason: msg } }); } catch { /* ignore */ }
      stopTransformationRef.current?.();
      setWhatsappCall(null);
      nativeCallActiveRef.current = false;
      suppressMobileTheaterRef.current = false;
      setTelegramChatBusy(false);
      return;
    }
    setTelegramChatBusy(false);
    setWhatsappCall((prev) => (prev ? { ...prev, status: "ringing", statusText: "Ringing on WhatsApp..." } : prev));
    await transformTask;
  };

  const hasActiveWhatsappCall = Boolean(whatsappCall);
  useEffect(() => {
    if (!hasActiveWhatsappCall || !accessToken) return undefined;
    let cancelled = false;
    let terminal = false;
    const labels = {
      ringing: "Ringing on WhatsApp...",
      active: "Live transformation",
      ended: "Call ended",
      declined: "Call declined",
      busy: "Contact is busy",
      missed: "No answer",
      error: "Call failed",
    };
    const poll = async () => {
      if (cancelled || terminal) return;
      try {
        const data = await telegramApi("/api/whatsapp/call/status", { token: accessToken });
        if (cancelled) return;
        if (data?.keyframe) whatsappWantKeyRef.current = true;
        const st = data?.call?.status || "ringing";
        const reason = data?.call?.reason || "";
        const serverMsg = typeof data?.call?.message === "string" ? data.call.message : "";
        const detail = (st === "error" ? (data?.call?.error || serverMsg) : serverMsg) || labels[st] || "Ringing on WhatsApp...";
        setWhatsappCall((prev) => (prev ? { ...prev, status: st, statusText: detail } : prev));
        if (["ended", "declined", "busy", "missed", "error"].includes(st)) {
          terminal = true;
          suppressMobileTheaterRef.current = false;
          if (st === "error" || reason === "whatsapp_socket_closed") setCallAppError(detail);
          stopTransformationRef.current?.();
          window.setTimeout(() => setWhatsappCall(null), 5000);
        }
      } catch { /* keep polling */ }
    };
    void poll();
    const id = window.setInterval(poll, 2000);
    return () => {
      cancelled = true;
      window.clearInterval(id);
    };
  }, [hasActiveWhatsappCall, accessToken]);

  const isWhatsappCallFeeding = Boolean(whatsappCall && !["ended", "declined", "busy", "missed", "error"].includes(whatsappCall.status));
  useEffect(() => {
    if (!isWhatsappCallFeeding || !accessToken) {
      if (whatsappRemoteUrlRef.current) {
        URL.revokeObjectURL(whatsappRemoteUrlRef.current);
        whatsappRemoteUrlRef.current = "";
      }
      if (whatsappRemoteImgRef.current) whatsappRemoteImgRef.current.removeAttribute("src");
      setWhatsappRemoteReady(false);
      return undefined;
    }
    let cancelled = false;
    let inFlight = false;
    let shown = false;
    const initialImg = whatsappRemoteImgRef.current;
    const poll = async () => {
      if (cancelled || inFlight) return;
      inFlight = true;
      const controller = new AbortController();
      const timeoutId = window.setTimeout(() => controller.abort(), 5000);
      try {
        const res = await fetch(`${LEDGER_URL}/api/whatsapp/call/remote-frame`, {
          headers: { "X-Access-Token": normalizeAccessToken(accessToken), "X-Client-Platform": "mobile" },
          signal: controller.signal,
        });
        if (!res.ok || res.status === 204 || cancelled) return;
        const blob = await res.blob();
        if (!blob || blob.size === 0 || cancelled) return;
        const url = URL.createObjectURL(blob);
        if (whatsappRemoteImgRef.current) whatsappRemoteImgRef.current.src = url;
        if (whatsappRemoteUrlRef.current) URL.revokeObjectURL(whatsappRemoteUrlRef.current);
        whatsappRemoteUrlRef.current = url;
        if (!shown) { shown = true; setWhatsappRemoteReady(true); }
      } catch { /* keep polling */ } finally {
        window.clearTimeout(timeoutId);
        inFlight = false;
      }
    };
    const id = window.setInterval(poll, 200);
    void poll();
    return () => {
      cancelled = true;
      window.clearInterval(id);
      if (whatsappRemoteUrlRef.current) {
        URL.revokeObjectURL(whatsappRemoteUrlRef.current);
        whatsappRemoteUrlRef.current = "";
      }
      if (initialImg) initialImg.removeAttribute("src");
    };
  }, [isWhatsappCallFeeding, accessToken]);

  useEffect(() => {
    if (!isWhatsappCallFeeding || !accessToken) return undefined;
    let cancelled = false;
    let inFlight = false;
    let wantKeyframe = true;
    let encoder = null;
    let webcodecsReady = false;
    let useJpegFallback = false;
    let frames = 0;
    const W = 540;
    const H = 960;
    const canvas = document.createElement("canvas");
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext("2d", { alpha: false });

    const drawSource = () => {
      const callVideo = whatsappCallVideoRef.current;
      const video = callVideo && callVideo.readyState >= 2 && callVideo.videoWidth > 0
        ? callVideo
        : (outputCaptureVideoRef.current || outputVideoRef.current);
      if (video && video.readyState >= 2 && video.videoWidth > 0) {
        drawVideoFrame(ctx, video, W, H, "cover", { fast: true });
      } else {
        // Clean dark slate placeholder while character feed warms up (never raw webcam).
        ctx.fillStyle = "#10141d";
        ctx.fillRect(0, 0, W, H);
      }
    };

    const postFrame = (body, contentType, isH264) => {
      inFlight = true;
      const controller = new AbortController();
      const timeoutId = window.setTimeout(() => controller.abort(), 4000);
      fetch(`${LEDGER_URL}/api/whatsapp/call/frame`, {
        method: "POST",
        headers: {
          "Content-Type": contentType,
          "X-Access-Token": normalizeAccessToken(accessToken),
          "X-Client-Platform": "mobile",
        },
        body,
        signal: controller.signal,
      })
        .then((r) => (isH264 && r.ok ? r.json().catch(() => ({})) : null))
        .then((data) => {
          if (!cancelled && isH264 && data?.keyframe) wantKeyframe = true;
        })
        .catch(() => { if (isH264) wantKeyframe = true; })
        .finally(() => {
          window.clearTimeout(timeoutId);
          inFlight = false;
        });
    };

    const makeEncoder = (cfg) => {
      try {
        encoder = new VideoEncoder({
          output: (chunk) => {
            if (cancelled || useJpegFallback) return;
            if (inFlight) {
              // Drop an already-encoded chunk -> force fresh IDR next so P-chain never breaks.
              wantKeyframe = true;
              return;
            }
            const bytes = new Uint8Array(chunk.byteLength);
            chunk.copyTo(bytes);
            postFrame(bytes, "application/octet-stream", true);
          },
          error: () => {
            try { encoder?.close?.(); } catch { /* ignore */ }
            encoder = null;
            useJpegFallback = true;
          },
        });
        encoder.configure(cfg);
        webcodecsReady = true;
      } catch {
        useJpegFallback = true;
      }
    };

    // Primary path: browser WebCodecs H.264 Constrained Baseline (author's phone-tested reference).
    void (async () => {
      try {
        if (typeof VideoEncoder === "function" && typeof VideoFrame === "function") {
          const cfg = {
            codec: "avc1.42E01F",
            avc: { format: "annexb" },
            width: W,
            height: H,
            bitrate: 600_000,
            framerate: 15,
            latencyMode: "realtime",
          };
          const support = await VideoEncoder.isConfigSupported(cfg);
          if (support?.supported && !cancelled) makeEncoder(cfg);
          else useJpegFallback = true;
        } else {
          useJpegFallback = true;
        }
      } catch {
        useJpegFallback = true;
      }
    })();

    const tick = () => {
      if (cancelled || inFlight || !ctx) return;
      if (whatsappWantKeyRef.current) {
        wantKeyframe = true;
        whatsappWantKeyRef.current = false;
      }

      if (useJpegFallback) {
        try { drawSource(); } catch { return; }
        inFlight = true;
        canvas.toBlob((blob) => {
          if (cancelled || !blob || blob.size === 0) { inFlight = false; return; }
          postFrame(blob, "image/jpeg", false);
        }, "image/jpeg", 0.72);
        return;
      }

      if (!webcodecsReady || !encoder || encoder.encodeQueueSize > 2) return;
      try {
        drawSource();
        const frame = new VideoFrame(canvas, { timestamp: Math.round(performance.now() * 1000) });
        const keyFrame = wantKeyframe || frames % 15 === 0;
        encoder.encode(frame, { keyFrame });
        wantKeyframe = false;
        frames += 1;
        frame.close();
      } catch {
        useJpegFallback = true;
      }
    };

    const id = window.setInterval(tick, 66);
    return () => {
      cancelled = true;
      window.clearInterval(id);
      if (encoder) { try { encoder.close(); } catch { /* ignore */ } }
    };
  }, [isWhatsappCallFeeding, accessToken]);

  useEffect(() => {
    if (!isWhatsappCallFeeding || outputStream) return undefined;
    const id = window.setInterval(() => {
      const s = outputCaptureVideoRef.current?.srcObject || null;
      if (s) setOutputStream(s);
    }, 200);
    return () => window.clearInterval(id);
  }, [isWhatsappCallFeeding, outputStream]);

  const hasWhatsappCallOverlay = Boolean(whatsappCall && !whatsappCall.minimized);
  useEffect(() => {
    const video = whatsappCallVideoRef.current;
    if (!video || !hasWhatsappCallOverlay) return;
    const stream = outputStream || outputCaptureVideoRef.current?.srcObject || null;
    if (stream && !outputStream) setOutputStream(stream);
    if (video.srcObject !== stream) video.srcObject = stream;
    if (stream) video.play?.().catch(() => {});
  }, [outputStream, hasWhatsappCallOverlay]);

  // === Messenger native status & calls (messenger.com browser session) ===
  const endMessengerCall = useCallback(async () => {
    try {
      await telegramApi("/api/messenger/call/end", { token: accessToken, method: "POST", body: { reason: "user_end" } });
    } catch { /* ignore */ }
    suppressMobileTheaterRef.current = false;
    stopTransformationRef.current?.();
    setMessengerCall(null);
  }, [accessToken]);

  const startMessengerCall = async (chat) => {
    const contact = chat?.id ? { id: chat.id, name: chat.name || "Messenger contact" } : null;
    if (!contact) { setCallAppError("Pick a Messenger chat to call first."); return; }
    if (!selectedFile) { setCallAppError("Select a reference image in Studio first."); return; }
    setCallAppError("");
    setTelegramChatBusy(true);
    suppressMobileTheaterRef.current = true;
    try {
      if (mobileOutputFocus) await exitOutputTheater();
      if (messengerCall) await endMessengerCall();
    } catch { /* ignore */ }
    suppressMobileTheaterRef.current = true;
    nativeCallActiveRef.current = true;
    setCallMicMuted(!mobileMicEnabled);
    setCallSpeakerMuted(false);
    setCallAudioState({ status: "connecting", message: "Connecting call audio..." });
    setMessengerCall({ contact, status: "starting", statusText: "Opening Messenger & placing call...", transformState: "starting", transformError: "" });
    const transformTask = runCallTransformationSafe(setMessengerCall);
    try {
      await telegramApi("/api/messenger/call/start", {
        token: accessToken,
        method: "POST",
        body: { threadId: contact.id, chatId: contact.id, contactName: contact.name },
      });
    } catch (e) {
      const msg = e?.message || "Could not start Messenger call.";
      setCallAppError(msg);
      if (e?.data?.checkpoint || e?.data?.needsLogin) {
        setMessengerConnected(false);
      }
      try { await telegramApi("/api/messenger/call/end", { token: accessToken, method: "POST", body: { reason: msg } }); } catch { /* ignore */ }
      stopTransformationRef.current?.();
      setMessengerCall(null);
      nativeCallActiveRef.current = false;
      suppressMobileTheaterRef.current = false;
      setTelegramChatBusy(false);
      return;
    }
    setTelegramChatBusy(false);
    setMessengerCall((prev) => (prev ? { ...prev, status: "ringing", statusText: "Ringing on Messenger..." } : prev));
    await transformTask;
  };

  const hasActiveMessengerCall = Boolean(messengerCall);
  useEffect(() => {
    if (!hasActiveMessengerCall || !accessToken) return undefined;
    let cancelled = false;
    let terminal = false;
    const labels = {
      starting: "Opening Messenger & placing call...",
      ringing: "Ringing on Messenger...",
      active: "Live on Messenger",
      ended: "Call ended",
      error: "Call failed",
    };
    const poll = async () => {
      if (cancelled || terminal) return;
      try {
        const data = await telegramApi("/api/messenger/call/status", { token: accessToken });
        if (cancelled) return;
        const st = data?.call?.status || "ringing";
        if (st === "idle") return;
        const reason = data?.call?.reason || "";
        const detail = st === "error" && data?.call?.error ? data.call.error : (reason === "call_window_closed" ? "Call window closed" : labels[st] || "Ringing on Messenger...");
        setMessengerCall((prev) => (prev ? { ...prev, status: st, statusText: detail } : prev));
        if (["ended", "declined", "busy", "missed", "error"].includes(st)) {
          terminal = true;
          suppressMobileTheaterRef.current = false;
          if (st === "error") setCallAppError(detail);
          stopTransformationRef.current?.();
          window.setTimeout(() => setMessengerCall(null), st === "error" ? 6000 : 4500);
        }
      } catch { /* keep polling */ }
    };
    void poll();
    const id = window.setInterval(poll, 2000);
    return () => {
      cancelled = true;
      window.clearInterval(id);
    };
  }, [hasActiveMessengerCall, accessToken]);

  const isMessengerCallFeeding = Boolean(messengerCall && !["ended", "declined", "busy", "missed", "error"].includes(messengerCall.status));
  useEffect(() => {
    if (!isMessengerCallFeeding || !accessToken) {
      if (messengerRemoteUrlRef.current) {
        URL.revokeObjectURL(messengerRemoteUrlRef.current);
        messengerRemoteUrlRef.current = "";
      }
      if (messengerRemoteImgRef.current) messengerRemoteImgRef.current.removeAttribute("src");
      setMessengerRemoteReady(false);
      return undefined;
    }
    let cancelled = false;
    let inFlight = false;
    let shown = false;
    const initialImg = messengerRemoteImgRef.current;
    const poll = async () => {
      if (cancelled || inFlight) return;
      inFlight = true;
      const controller = new AbortController();
      const timeoutId = window.setTimeout(() => controller.abort(), 5000);
      try {
        const res = await fetch(`${LEDGER_URL}/api/messenger/call/remote-frame`, {
          headers: { "X-Access-Token": normalizeAccessToken(accessToken), "X-Client-Platform": "mobile" },
          signal: controller.signal,
        });
        if (!res.ok || res.status === 204 || cancelled) return;
        const blob = await res.blob();
        if (!blob || blob.size === 0 || cancelled) return;
        const url = URL.createObjectURL(blob);
        if (messengerRemoteImgRef.current) messengerRemoteImgRef.current.src = url;
        if (messengerRemoteUrlRef.current) URL.revokeObjectURL(messengerRemoteUrlRef.current);
        messengerRemoteUrlRef.current = url;
        if (!shown) { shown = true; setMessengerRemoteReady(true); }
      } catch { /* keep polling */ } finally {
        window.clearTimeout(timeoutId);
        inFlight = false;
      }
    };
    const id = window.setInterval(poll, 200);
    void poll();
    return () => {
      cancelled = true;
      window.clearInterval(id);
      if (messengerRemoteUrlRef.current) {
        URL.revokeObjectURL(messengerRemoteUrlRef.current);
        messengerRemoteUrlRef.current = "";
      }
      if (initialImg) initialImg.removeAttribute("src");
    };
  }, [isMessengerCallFeeding, accessToken]);

  useEffect(() => {
    if (!isMessengerCallFeeding || !accessToken) return undefined;
    let cancelled = false;
    let sending = false;
    const canvas = document.createElement("canvas");
    canvas.width = 540;
    canvas.height = 960;
    const ctx = canvas.getContext("2d", { alpha: false });
    const pushFrame = () => {
      if (cancelled || sending || !ctx) return;
      const callVideo = messengerCallVideoRef.current;
      const video = callVideo && callVideo.readyState >= 2 && callVideo.videoWidth > 0
        ? callVideo
        : (outputCaptureVideoRef.current || outputVideoRef.current);
      if (!video || video.readyState < 2 || !video.videoWidth) return;
      sending = true;
      try {
        drawVideoFrame(ctx, video, canvas.width, canvas.height, "cover", { fast: true });
      } catch {
        sending = false;
        return;
      }
      canvas.toBlob((blob) => {
        if (cancelled || !blob || blob.size === 0) { sending = false; return; }
        const controller = new AbortController();
        const timeoutId = window.setTimeout(() => controller.abort(), 4000);
        fetch(`${LEDGER_URL}/api/messenger/call/frame`, {
          method: "POST",
          headers: {
            "Content-Type": "image/jpeg",
            "X-Access-Token": normalizeAccessToken(accessToken),
            "X-Client-Platform": "mobile",
          },
          body: blob,
          signal: controller.signal,
        }).catch(() => {}).finally(() => {
          window.clearTimeout(timeoutId);
          sending = false;
        });
      }, "image/jpeg", 0.72);
    };
    const id = window.setInterval(pushFrame, 66);
    return () => {
      cancelled = true;
      window.clearInterval(id);
    };
  }, [isMessengerCallFeeding, accessToken]);

  useEffect(() => {
    if (!isMessengerCallFeeding || outputStream) return undefined;
    const id = window.setInterval(() => {
      const s = outputCaptureVideoRef.current?.srcObject || null;
      if (s) setOutputStream(s);
    }, 200);
    return () => window.clearInterval(id);
  }, [isMessengerCallFeeding, outputStream]);

  const hasMessengerCallOverlay = Boolean(messengerCall && !messengerCall.minimized);
  useEffect(() => {
    const video = messengerCallVideoRef.current;
    if (!video || !hasMessengerCallOverlay) return;
    const stream = outputStream || outputCaptureVideoRef.current?.srcObject || null;
    if (stream && !outputStream) setOutputStream(stream);
    if (video.srcObject !== stream) video.srcObject = stream;
    if (stream) video.play?.().catch(() => {});
  }, [outputStream, hasMessengerCallOverlay]);

  const startTransformation = async () => {
    // isRunning is React state — it doesn't update synchronously, so a fast
    // double-click can fire this twice before the Start button visually
    // disables. This ref-based guard closes that gap: it's set the instant
    // we commit to starting, not on the next render.
    if (isRunning || startInProgressRef.current) return;
    startInProgressRef.current = true;
    lastTransformFailRef.current = "";

    if (!selectedFile) {
      lastTransformFailRef.current = "No reference photo selected.";
      setStatus("ERROR: CONFIGURATION INCOMPLETE — UPLOAD A REFERENCE PHOTO");
      startInProgressRef.current = false;
      return;
    }
    if (ledgerUnreachable) {
      lastTransformFailRef.current = "Ledger backend unreachable.";
      setStatus("LEDGER BACKEND UNREACHABLE — CHECK IT'S RUNNING");
      startInProgressRef.current = false;
      return;
    }
    if (networkChecked && networkQuality.level === NETWORK_QUALITY.POOR) {
      lastTransformFailRef.current = "Network quality is poor (weak connection check).";
      setStatus("WEAK NETWORK — FIX CONNECTION BEFORE STARTING");
      startInProgressRef.current = false;
      return;
    }
    // Prime mobile camera permission inside the tap gesture. iOS Safari is much
    // more reliable when getUserMedia is first called from a direct user action
    // rather than after the billing/config awaits below.
    if (isMobileWebStudio && !mobileCameraPrimed) {
      const primed = await primeMobileCamera();
      if (!primed) {
        lastTransformFailRef.current = "Camera permission not granted or camera unavailable on this device.";
        startInProgressRef.current = false;
        return;
      }
    }

    await waitForBillingEnd();

    // Always refresh balance before go-live so the UI isn't stale after a prior session/orphan close.
    try {
      const res = await fetch(`${LEDGER_URL}/api/access-check`, { headers: authHeaders() });
      const data = await res.json().catch(() => ({}));
      if (res.status === 401) {
        lastTransformFailRef.current = "Access token rejected (401).";
        handleTokenRejected("Your access token was rejected. Please re-enter it.");
        startInProgressRef.current = false;
        return;
      }
      if (res.status === 403) {
        lastTransformFailRef.current = "Access token revoked on mobile (403).";
        handleTokenRejected(
          await readRejectedMessage(
            res,
            "Your access has been revoked. If you think this is a mistake, message us on WhatsApp below."
          )
        );
        startInProgressRef.current = false;
        return;
      }
      if (!res.ok) throw new Error(`Access check failed with ${res.status}`);
      syncTierAccessFromLedger(data);
      setCredits(data.credits ?? 0);
      if ((data.credits ?? 0) <= 0) {
        lastTransformFailRef.current = "Out of credits (balance is 0).";
        setStatus(
          (data.isTrial || isTrialAccountRef.current) && !allowPurchaseRef.current
            ? "TRIAL ENDED — MESSAGE WHATSAPP TO PURCHASE"
            : "OUT OF CREDITS — ADD MORE TO CONTINUE"
        );
        setShowAddCredits(true);
        startInProgressRef.current = false;
        return;
      }
    } catch (err) {
      lastTransformFailRef.current = `Ledger access check failed: ${err?.message || "network error"}`;
      console.error("Failed to verify credits before start:", err);
      setStatus("LEDGER BACKEND UNREACHABLE — CHECK IT'S RUNNING");
      setLedgerUnreachable(true);
      startInProgressRef.current = false;
      return;
    }

    billingSessionIdRef.current = null;
    transformOutputReadyRef.current = false;
    if (firstFrameBillingCancelRef.current) {
      firstFrameBillingCancelRef.current();
      firstFrameBillingCancelRef.current = null;
    }
    trialSessionCapRef.current =
      isTrialAccountRef.current && !allowPurchaseRef.current ? TRIAL_MAX_SESSION_SECONDS : 0;
    // On mobile web studio, make sure the Studio output <video> is mounted before
    // theater mode opens so the transformed stream renders on the full screen.
    if (isMobileWebStudio && mobileWorkspace !== "studio" && !suppressMobileTheaterRef.current) {
      setMobileTab("studio");
      setMobileWorkspace("studio");
    }
    setRunningState(true);
    setStatus("HANDSHAKING WITH VIDU REALTIME EDITING...");

    try {
      await startViduSession();
      // Billing arms once the reference hold lifts (see scheduleReferenceReveal)
      // so warm-up pass-through seconds are not billed as transformed output.
    } catch (viduErr) {
      lastTransformFailRef.current = viduErr?.message || String(viduErr || "Vidu session failed");
      console.error(viduErr);
      const sid = billingSessionIdRef.current;
      billingSessionIdRef.current = null;
      clearClockTimer();
      clearHeartbeat();
      clearBillingOpenFallback();
      if (firstFrameBillingCancelRef.current) {
        firstFrameBillingCancelRef.current();
        firstFrameBillingCancelRef.current = null;
      }
      if (sid) void endBillingSession(sid);
      const pending = viduControllerRef.current;
      viduControllerRef.current = null;
      if (pending) {
        try {
          await pending.hangup();
        } catch {
          // ignore
        }
      }
      setStatus(`VIDU ERROR: ${viduErr?.message || "could not start"}`);
      setRunningState(false);
      stopActiveVoicePipeline();
    } finally {
      startInProgressRef.current = false;
    }
  };

  const endBillingSession = async (sessionId) => {
    if (!sessionId) return;
    try {
      const res = await fetch(`${LEDGER_URL}/api/sessions/${sessionId}/end`, {
        method: "POST",
        headers: { ...authHeaders(), "Content-Type": "application/json" },
        body: JSON.stringify({
          clientId: getClientId(),
          platform: getClientPlatform(),
          decartGenerationSeconds: decartGenerationSecondsRef.current,
        }),
        keepalive: true,
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && typeof data.credits === "number") {
        setCredits(data.credits);
        creditsRef.current = data.credits;
      }
    } catch (err) {
      console.error("Failed to close billing session cleanly:", err);
    }
  };

  const stopTransformation = () => {
    releaseVoiceViduStream();
    if (!nativeCallActiveRef.current) {
      try { vcCtrlRef.current?.stopCapture(); } catch { /* ignore */ }
      releaseVoiceStreamRef(vcCallStreamRef);
    }
    const viduController = viduControllerRef.current;
    viduControllerRef.current = null;
    if (viduController) {
      void viduController.hangup();
    }
    clearBillingOpenFallback();
    clearReferenceRevealTimer();
    setReferenceHoldVisible(false);
    elapsedSecondsRef.current = 0;
    transformOutputReadyRef.current = false;
    if (firstFrameBillingCancelRef.current) {
      firstFrameBillingCancelRef.current();
      firstFrameBillingCancelRef.current = null;
    }
    connectAttemptRef.current += 1;
    if (fpsIntervalRef.current) clearInterval(fpsIntervalRef.current);
    clearClockTimer();
    clearHeartbeat();
    stopActiveVoicePipeline();

    const sessionId = billingSessionIdRef.current;
    billingSessionIdRef.current = null;
    billingCreditsStartRef.current = 0;
    sessionCreditsUsedRef.current = 0;
    heartbeatFailCountRef.current = 0;
    decartGenerationSecondsRef.current = 0;
    decartSecondsAtBillingStartRef.current = 0;
    billingStartInFlightRef.current = false;
    if (sessionId) {
      billingEndInFlightRef.current = endBillingSession(sessionId).finally(() => {
        billingEndInFlightRef.current = null;
      });
    }

    suppressMobileTheaterRef.current = false;
    if (outputStreamSyncTimerRef.current) {
      window.clearInterval(outputStreamSyncTimerRef.current);
      outputStreamSyncTimerRef.current = null;
    }
    if (outputCaptureVideoRef.current) outputCaptureVideoRef.current.srcObject = null;
    setRunningState(false);
    setOutputStream(null);
    setCallLinkOpen(false);
    setStatus((prev) => (prev.startsWith("OUT OF CREDITS") ? prev : "PIPELINE DISCONNECTED"));
    setElapsedSeconds(0);
    if (mobileOutputFocus) {
      exitMobileTheater().catch(() => {});
    }
    if (outputVideoRef.current) outputVideoRef.current.srcObject = null;
    // Release the local camera now that the session is over (we keep it attached
    // during the live session so the preview never goes black).
    stopLocalVideoStream();
  };
  stopTransformationRef.current = stopTransformation;

  // Kill orphan billing sessions if UI thinks we're idle (prevents silent credit drain).
  useEffect(() => {
    if (!sessionReady) return undefined;
    const guard = setInterval(() => {
      if (billingSessionIdRef.current && !isRunningRef.current) {
        console.warn("[InspireTech] Orphan billing session detected — forcing stop");
        stopTransformationRef.current();
      }
    }, 5000);
    return () => clearInterval(guard);
  }, [sessionReady]);

  // Desktop shell: disconnect Vidu when the user closes the Electron window.
  useEffect(() => {
    const companion = window.inspiretechCompanion;
    if (!companion?.onForceTeardown) return undefined;
    return companion.onForceTeardown(() => {
      if (isRunningRef.current || billingSessionIdRef.current) {
        stopTransformationRef.current();
      }
    });
  }, []);


  const connectionStatusLabel = formatStatusDisplay(status);
  const isLiveStatus =
    status === "COMPUTE LINK ONLINE // REALTIME TRANSFORM TERMINAL" ||
    status === "PROMPT UPDATED // LIVE TRANSFORM" ||
    status === "SCENE UPDATED // LIVE TRANSFORM";


  const purchaseCredits = (creditAmount) => {
    if (!allowPurchase) {
      setCheckoutContactError(
        "Self-serve top-up is locked on this trial. Message us on WhatsApp to purchase a plan."
      );
      setStatus("TRIAL CHECKOUT LOCKED — CONTACT ADMIN TO PURCHASE");
      return;
    }
    const pack = TOP_UP_OPTIONS.find((opt) => opt.credits === creditAmount) || null;
    setSelectedTopUp(pack);
    setCheckoutContactError("");
    if (!pack) {
      setStatus("SELECT A CREDIT PACK");
      return;
    }
    setStatus(`OPENING CHECKOUT — ${pack.credits.toLocaleString()} CREDITS`);
    navigate(`/pay?credits=${pack.credits}`);
  };

  const creditPercent = Math.min(100, (credits / 500) * 100);
  const isLowCredit = credits <= LOW_CREDIT_THRESHOLD;
  const isTrialLocked = isTrialAccount && !allowPurchase;
  const trialEnded = isTrialLocked && creditsLoaded && credits <= 0;
  const trialTimeLeftLabel = isTrialLocked && credits > 0
    ? formatRemainingLiveTime(credits)
    : "";
  const weakNetwork = networkChecked && networkQuality.level === NETWORK_QUALITY.POOR;
  const outputQualityConfig = getOutputQualityConfig(outputQuality);
  const startBlocked =
    isRunning || !selectedFile || credits <= 0 || ledgerUnreachable || weakNetwork;
  const networkChipTone =
    networkQuality.level === NETWORK_QUALITY.GOOD
      ? " is-live"
      : networkQuality.level === NETWORK_QUALITY.FAIR
        ? " is-warn"
        : networkQuality.level === NETWORK_QUALITY.POOR
          ? " is-danger"
          : "";
  const studioPanelSectionClass = (section) => {
    if (!proStudioShell) return "";
    if (STUDIO_PANEL_SECTIONS.has(section)) {
      return companionNavSection === "studio" ? "" : "itc-companion-hidden";
    }
    return companionNavSection === section ? "" : "itc-companion-hidden";
  };

  const renderStatusRibbon = () => {
    if (isMobileWebStudio && mobileWorkspace !== "studio" && !isRunning) {
      return null;
    }
    if (isMobileWebStudio) {
      return (
        <div className="itc-status-ribbon itc-status-ribbon-compact">
          <div className="itc-status-chip">
            <span className="itc-status-chip-label">Status</span>
            <span className={`itc-status-chip-value${isLiveStatus ? " is-live" : ""}`} style={!isRunning ? { color: c.amber } : undefined}>
              {connectionStatusLabel}
            </span>
          </div>
          <div className="itc-status-chip">
            <span className="itc-status-chip-label">Network</span>
            <span className={`itc-status-chip-value${networkChipTone}`} title={networkQuality.message}>
              {networkChecked ? networkQualityLabel(networkQuality.level) : "…"}
            </span>
          </div>
          <div className="itc-status-chip">
            <span className="itc-status-chip-label">Credits</span>
            <span
              className={`itc-status-chip-value itc-mono${isLowCredit || trialEnded ? " is-danger" : ""}`}
              style={{ animation: isLowCredit && isRunning ? "creditPulse 1s infinite" : "none" }}
            >
              {creditsLoaded ? credits : "…"}
            </span>
          </div>
          {isTrialLocked ? (
            <div className="itc-status-chip">
              <span className="itc-status-chip-label">Trial</span>
              <span className={`itc-status-chip-value${trialEnded ? " is-danger" : ""}`}>
                {trialEnded ? "Ended" : `${trialTimeLeftLabel} left`}
              </span>
            </div>
          ) : null}
        </div>
      );
    }

    return (
    <div className="itc-status-ribbon">
      <div className="itc-status-chip">
        <span className="itc-status-chip-label">Status</span>
        <span className={`itc-status-chip-value${isLiveStatus ? " is-live" : ""}`} style={!isRunning ? { color: c.amber } : undefined}>
          {connectionStatusLabel}
        </span>
      </div>
      <div className="itc-status-chip">
        <span className="itc-status-chip-label">FPS</span>
        <span className="itc-status-chip-value itc-mono" title="Measured transformed output frame rate">
          {fps || "—"}
        </span>
      </div>
      <div className="itc-status-chip">
        <span className="itc-status-chip-label">Frame</span>
        <span className="itc-status-chip-value itc-mono" title="Average time between transformed output frames">
          {latency}
        </span>
      </div>
      <div className="itc-status-chip">
        <span className="itc-status-chip-label">Session</span>
        <span className="itc-status-chip-value itc-mono">
          {isRunning ? formatTime(elapsedSeconds) : "00:00"}
        </span>
      </div>
      <div className="itc-status-chip">
        <span className="itc-status-chip-label">Network</span>
        <span
          className={`itc-status-chip-value itc-mono${networkChipTone}`}
          title={networkQuality.message}
        >
          {networkChecked
            ? `${networkQualityLabel(networkQuality.level)}${Number.isFinite(networkQuality.latencyMs) ? ` · ${Math.round(networkQuality.latencyMs)} ms` : ""}`
            : "…"}
        </span>
      </div>
      <div className="itc-status-chip">
        <span className="itc-status-chip-label">Credits</span>
        <span
          className={`itc-status-chip-value itc-mono${isLowCredit || trialEnded ? " is-danger" : ""}`}
          style={{ animation: isLowCredit && isRunning ? "creditPulse 1s infinite" : "none" }}
        >
          {creditsLoaded ? credits : "…"}
          {creditsLoaded && <span style={styles.creditsDollar}> ({formatUsdFromCredits(credits)})</span>}
        </span>
      </div>
      {isTrialLocked ? (
        <div className="itc-status-chip">
          <span className="itc-status-chip-label">Trial</span>
          <span className={`itc-status-chip-value${trialEnded ? " is-danger" : ""}`}>
            {trialEnded ? "Ended" : `${trialTimeLeftLabel} left`}
          </span>
        </div>
      ) : null}
    </div>
    );
  };

  const renderProStudioTopbar = () => (
    <header className="itc-companion-topbar itc-glass-topbar">
      <div className="itc-companion-topbar-left">
        <LogoLockup size="sm" />
      </div>
      <nav className="itc-companion-nav-horizontal" aria-label="Studio sections">
        {studioNavItems.map((section) => (
          <button
            key={section.id}
            type="button"
            className={`itc-companion-nav-tab${companionNavSection === section.id ? " is-active" : ""}`}
            onClick={() => setCompanionNavSection(section.id)}
          >
            <span className="itc-companion-nav-icon" aria-hidden="true">{section.icon}</span>
            <span>{section.label}</span>
            {section.id === "drivers" && driverSetupFailed && (
              <span className="itc-companion-nav-badge" aria-label="Driver setup needs attention" />
            )}
          </button>
        ))}
      </nav>
      <div className="itc-companion-topbar-right">
        <div className={`itc-companion-pill itc-glass-pill${isLiveStatus ? " is-live" : ""}`} title={status}>
          <span className="itc-companion-pill-icon" aria-hidden="true">
            {isLiveStatus ? "●" : isRunning ? "◐" : "○"}
          </span>
          <span className="itc-companion-pill-value">{connectionStatusLabel}</span>
        </div>
        {isRunning && (
          <div className="itc-companion-pill itc-glass-pill">
            <span className="itc-companion-pill-label">Session</span>
            <span className="itc-companion-pill-value itc-mono">{formatTime(elapsedSeconds)}</span>
          </div>
        )}
        <div className={`itc-companion-pill itc-glass-pill itc-companion-pill-credits${isLowCredit || trialEnded ? " is-danger" : ""}`}>
          <span className="itc-companion-pill-label">Credits</span>
          <span className="itc-companion-pill-value itc-mono">{creditsLoaded ? credits : "…"}</span>
        </div>
        {isTrialLocked ? (
          <div className={`itc-companion-pill itc-glass-pill itc-trial-pill${trialEnded ? " is-ended" : ""}`}>
            <span className="itc-companion-pill-label">Trial</span>
            <span className="itc-companion-pill-value">
              {trialEnded ? "Ended" : `${trialTimeLeftLabel} left`}
            </span>
          </div>
        ) : null}
        {companionToolbar && desktopAppVersion && (
          <div className="itc-companion-pill itc-glass-pill itc-companion-pill-version">
            <span className="itc-companion-pill-sub">Desktop</span>
            <span className="itc-companion-pill-value">v{desktopAppVersion}</span>
          </div>
        )}
        <button
          type="button"
          className="itc-header-link"
          onClick={() => {
            if (isRunning) stopTransformation();
            clearAccessToken();
          }}
        >
          Switch token
        </button>
        {!companionToolbar && (
          <Link to="/" className="itc-header-link">
            Home
          </Link>
        )}
        {companionToolbar && (
          <button type="button" className="itc-header-link" onClick={handleManualAppUpdateCheck}>
            Updates
          </button>
        )}
      </div>
    </header>
  );

  const renderDevicesPanel = () => (
          <div className={`${studioPanelSectionClass("devices")} itc-sidebar-section itc-sidebar-section-devices`}>
          <div style={styles.sectionCard} className="itc-card itc-section-card">
            {isMobileWebStudio ? (
              <>
                <div className="itc-studio-card-title itc-mobile-setup-title">
                  <span>Studio setup</span>
                  <span className={`itc-mobile-setup-state${isRunning || mobileCameraPrimed ? " is-ready" : ""}`}>
                    {isRunning ? "Live" : mobileCameraPrimed ? "Camera ready" : "Setup"}
                  </span>
                </div>
                <p className="itc-mobile-setup-lead">Choose your character reference, enable the camera, then go live.</p>
                <div className="itc-mobile-setup">
                  <button
                    type="button"
                    className={`itc-mobile-ref-picker${imagePreview ? " has-image" : ""}`}
                    onClick={() => fileInputRef.current?.click()}
                    disabled={isRunning}
                  >
                    {imagePreview ? (
                      <>
                        <img src={imagePreview} alt="Selected reference" className="itc-mobile-ref-thumb" />
                        {!isRunning && <span className="itc-mobile-ref-change">Change photo</span>}
                      </>
                    ) : (
                      <span className="itc-mobile-ref-empty">
                        <span className="itc-mobile-ref-empty-icon"><MobileUiIcon name="image" size={22} /></span>
                        <strong>Choose a reference photo</strong>
                        <small>Tap to upload from your device</small>
                      </span>
                    )}
                  </button>
                  <input type="file" ref={fileInputRef} accept="image/*" style={{ display: "none" }} onChange={(e) => handleFileChange(e.target.files?.[0])} />
                  <button
                    type="button"
                    className={`itc-btn itc-btn-primary itc-mobile-setup-btn${mobileCameraPrimed ? " is-ready" : ""}`}
                    onClick={() => void primeMobileCamera()}
                    disabled={isRunning}
                  >
                    <MobileUiIcon name={mobileCameraPrimed ? "check" : "camera"} size={17} />
                    <span>{mobileCameraPrimed ? "Camera ready" : "Enable camera"}</span>
                  </button>
                  <label className="itc-mobile-mic-toggle">
                    <input
                      type="checkbox"
                      checked={mobileMicEnabled}
                      onChange={(e) => void handleMobileMicEnabledChange(e.target.checked)}
                      disabled={isRunning}
                      className="itc-checkbox"
                    />
                    <span>Use microphone</span>
                  </label>
                  {!mobileMicEnabled && (
                    <p className="itc-mobile-setup-hint">Mic off — video-only live stream.</p>
                  )}
                  {renderVoiceCard()}
                  {backgroundChangerAccess && (
                    <div className="itc-mobile-bg">
                      <div className="itc-mobile-bg-head">
                        <span className="itc-studio-label">Background</span>
                        <span className={`itc-mobile-bg-status${isRunning ? " is-live" : ""}`}>
                          {isRunning ? "Live" : "Standby"}
                        </span>
                      </div>
                      <div className="itc-mobile-bg-row">
                        <button
                          type="button"
                          className={`itc-mobile-bg-card${!activeBackgroundSceneId && !useReferenceBackground ? " is-active" : ""}${applyingSceneId === "subject_replacement" ? " is-applying" : ""}`}
                          onClick={() => void selectCharacterMode()}
                          disabled={Boolean(applyingSceneId) || !selectedFile}
                        >
                          {imagePreview ? (
                            <img src={imagePreview} alt="" className="itc-mobile-bg-thumb" />
                          ) : (
                            <span className="itc-mobile-bg-thumb itc-mobile-bg-placeholder">CHAR</span>
                          )}
                          <span>Character</span>
                        </button>
                        {BACKGROUND_SCENES.map((scene) => {
                          const isActive = activeBackgroundSceneId === scene.id;
                          const isApplying = applyingSceneId === scene.id;
                          return (
                            <button
                              key={scene.id}
                              type="button"
                              className={`itc-mobile-bg-card${isActive ? " is-active" : ""}${isApplying ? " is-applying" : ""}`}
                              onClick={() => void selectBackgroundScene(scene)}
                              disabled={Boolean(applyingSceneId)}
                              title={scene.prompt}
                            >
                              <img src={scene.image} alt="" loading="lazy" className="itc-mobile-bg-thumb" />
                              <span>{scene.label}</span>
                            </button>
                          );
                        })}
                      </div>
                      <div className="itc-mobile-bg-toggles">
                        <label className="itc-mobile-mic-toggle">
                          <input
                            type="checkbox"
                            checked={enhanceMask}
                            onChange={(e) => setEnhanceMask(e.target.checked)}
                            className="itc-checkbox"
                          />
                          <span>Enhance reference</span>
                        </label>
                        <label className="itc-mobile-mic-toggle">
                          <input
                            type="checkbox"
                            checked={useReferenceBackground}
                            onChange={(e) => void handleReferenceBackgroundToggle(e.target.checked)}
                            disabled={!selectedFile}
                            className="itc-checkbox"
                          />
                          <span>Reference as background</span>
                        </label>
                      </div>
                      {backgroundUpdatedNote && (
                        <p className="itc-mobile-setup-hint">{backgroundUpdatedNote}</p>
                      )}
                    </div>
                  )}
                  <div className="itc-mobile-quality-row">
                    <label className="itc-studio-label" htmlFor="itc-output-quality-mobile">
                      Output quality
                    </label>
                    <select
                      id="itc-output-quality-mobile"
                      className="itc-select itc-quality-select"
                      value={outputQuality}
                      onChange={(e) => setOutputQuality(e.target.value)}
                      disabled={isRunning}
                    >
                      {OUTPUT_QUALITY_OPTIONS.map((option) => (
                        <option key={option.id} value={option.id}>
                          {option.resolution} — {option.label}
                        </option>
                      ))}
                    </select>
                  </div>
                  {!isRunning && startBlocked && (
                    <p className="itc-mobile-setup-hint itc-mobile-start-reason">
                      {!selectedFile
                        ? "Add a reference photo above to unlock Go live."
                        : credits <= 0
                        ? "Your credit balance is 0 — top up to unlock Go live."
                        : ledgerUnreachable
                        ? "Billing server unreachable — reconnect to continue."
                        : weakNetwork
                        ? networkQuality.message
                        : "Finish setup to go live."}
                    </p>
                  )}
                  {!mobileCameraPrimed && (
                    <p className="itc-mobile-setup-hint">Allow camera access when your browser asks.</p>
                  )}
                  {networkChecked && !isRunning && (
                    <p
                      className={`itc-mobile-setup-hint itc-network-hint${
                        weakNetwork ? " is-poor" : networkQuality.level === NETWORK_QUALITY.FAIR ? " is-fair" : ""
                      }`}
                    >
                      {networkQuality.message}
                    </p>
                  )}
                </div>
              </>
            ) : (
              <>
            <div className="itc-studio-card-title">
              <span>⚙️</span> Camera & inputs
            </div>
            <div className="itc-devices-fields">
              <div style={styles.voiceSelectGroup} className="itc-device-field itc-device-field-video">
                <label className="itc-studio-label" style={styles.paramLabel}>Video input</label>
                <div className="itc-device-video-row">
                  <select
                    value={selectedVideoDeviceId}
                    onChange={(e) => handleVideoDeviceChange(e.target.value)}
                    disabled={isRunning}
                    style={styles.voiceSelect}
                    className="itc-select"
                  >
                    <option value="">
                      {videoDevices.length === 0 ? "Default camera (allow access to list devices)" : "Default camera"}
                    </option>
                    {videoDevices.map((device, index) => (
                      <option key={device.deviceId || `camera-${index}`} value={device.deviceId}>
                        {device.label || `Camera ${index + 1}`}
                      </option>
                    ))}
                  </select>
                  <button
                    style={styles.primaryButton}
                    className="itc-btn itc-btn-primary itc-device-start"
                    onClick={() => startCamera()}
                    disabled={isRunning}
                  >
                    {cameraActive ? "Restart Camera" : "Start Camera"}
                  </button>
                </div>
              </div>
              <div style={styles.voiceSelectGroup} className="itc-device-field">
                <label className="itc-studio-label" style={styles.paramLabel}>Microphone input</label>
                <select
                  value={selectedAudioDeviceId}
                  onChange={(e) => handleAudioDeviceChange(e.target.value)}
                  disabled={isRunning}
                  style={styles.voiceSelect}
                  className="itc-select"
                >
                  <option value="">
                    {audioDevices.length === 0 ? "Default microphone" : "Default microphone"}
                  </option>
                  {audioDevices.map((device, index) => (
                    <option key={device.deviceId || `mic-${index}`} value={device.deviceId}>
                      {device.label || `Microphone ${index + 1}`}
                    </option>
                  ))}
                </select>
              </div>
              <div style={styles.voiceSelectGroup} className="itc-device-field itc-output-quality-field">
                <label className="itc-studio-label" style={styles.paramLabel} htmlFor="itc-output-quality-sidebar">
                  Output quality
                </label>
                <select
                  id="itc-output-quality-sidebar"
                  className="itc-select itc-quality-select"
                  value={outputQuality}
                  onChange={(e) => setOutputQuality(e.target.value)}
                  disabled={isRunning}
                  title={isRunning ? "Stop the stream to change quality" : "Choose output resolution before going live"}
                >
                  {OUTPUT_QUALITY_OPTIONS.map((option) => (
                    <option key={option.id} value={option.id}>
                      {option.resolution} — {option.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            {typeof window !== "undefined" && window.inspiretechCompanion && (
              <div style={styles.parameterRow} className="itc-parameter-row">
                <label className="itc-studio-label" style={styles.paramLabel}>
                  Route audio to VB-CABLE
                </label>
                <input
                  type="checkbox"
                  checked={routeAudioToVirtualCable}
                  onChange={(e) => handleRouteVirtualAudioChange(e.target.checked)}
                  disabled={isRunning}
                  style={styles.paramCheckbox}
                  className="itc-checkbox"
                />
              </div>
            )}
            <div style={styles.paramsLockedNote} className="itc-devices-note">
              {isRunning
                ? "Camera locked while live — stop transformation to switch"
                : weakNetwork
                ? networkQuality.message
                : "Vidu captures the camera itself — pick a reference photo, then Start Transformation."}
            </div>
            {typeof window !== "undefined" && window.inspiretechCompanion && (
              <div style={styles.compatNote} className="itc-devices-compat">
                <strong>Calling app setup:</strong> Camera → <strong>InspireTech Camera</strong>.
                {routeAudioToVirtualCable
                  ? " Microphone → CABLE Output (VB-Audio Virtual Cable) when routing voice to calls."
                  : " Use your normal physical microphone in calling apps unless you enable VB-CABLE routing above."}
                {" "}WhatsApp Desktop cannot see InspireTech Camera — use Telegram/Discord or WhatsApp Web.
              </div>
            )}
              </>
            )}
          </div>
          </div>
  );

  const renderSceneRail = () => (
    <aside className="itc-companion-panel itc-sidebar itc-sidebar-right itc-scene-rail">
      <div className="itc-prompt-dock itc-scene-dock itc-glass-dock">
        <div className="itc-scene-dock-toolbar">
          <div className="itc-scene-dock-toolbar-main">
            <p className="itc-prompt-dock-title">Backgrounds</p>
            <p className="itc-prompt-dock-subtitle">
              {isRunning
                ? "Tap a scene to re-apply your character with that backdrop."
                : "Pick a scene to place your character in it, or keep character swap."}
            </p>
          </div>
          <span className={`itc-scene-dock-status-pill${isRunning ? " is-live" : ""}`}>
            {isRunning ? "Live" : "Standby"}
          </span>
        </div>
        <div className="itc-scene-dock-toggles">
          <label
            className="itc-prompt-enhance-toggle"
            title="Uploads a higher-resolution reference for a sharper swap."
          >
            <input
              type="checkbox"
              checked={enhanceMask}
              onChange={(e) => setEnhanceMask(e.target.checked)}
              disabled={!backgroundChangerAccess}
              className="itc-checkbox"
            />
            <span>Enhance reference</span>
          </label>
          <label
            className="itc-prompt-enhance-toggle"
            title="Replace your background with the environment from your reference photo."
          >
            <input
              type="checkbox"
              checked={useReferenceBackground}
              onChange={(e) => void handleReferenceBackgroundToggle(e.target.checked)}
              disabled={!backgroundChangerAccess || !selectedFile}
              className="itc-checkbox"
            />
            <span>Reference as background</span>
          </label>
        </div>
        <div className="itc-scene-gallery itc-scene-gallery-pro">
          <button
            type="button"
            className={`itc-scene-card${!activeBackgroundSceneId && !useReferenceBackground ? " is-active" : ""}${applyingSceneId === "subject_replacement" ? " is-applying" : ""}`}
            onClick={() => void selectCharacterMode()}
            disabled={!backgroundChangerAccess || Boolean(applyingSceneId) || !selectedFile}
            title={
              selectedFile
                ? "Swap the live person with your reference character"
                : "Upload a reference photo first"
            }
          >
            <span className="itc-scene-card-media">
              {imagePreview ? (
                <img className="itc-scene-card-image" src={imagePreview} alt="" />
              ) : (
                <span className="itc-scene-card-image itc-scene-character-placeholder">CHAR</span>
              )}
              {!activeBackgroundSceneId && !useReferenceBackground && (
                <span className="itc-scene-card-check">✓</span>
              )}
              {applyingSceneId === "subject_replacement" && <span className="itc-scene-card-shimmer" />}
            </span>
            <span className="itc-scene-card-body">
              <span className="itc-scene-card-label">Character swap</span>
              <span className="itc-scene-card-tagline">Use your reference photo</span>
            </span>
          </button>
          {BACKGROUND_SCENES.map((scene) => {
            const isActive = activeBackgroundSceneId === scene.id;
            const isApplying = applyingSceneId === scene.id;
            return (
              <button
                key={scene.id}
                type="button"
                className={`itc-scene-card${isActive ? " is-active" : ""}${isApplying ? " is-applying" : ""}`}
                onClick={() => void selectBackgroundScene(scene)}
                disabled={!backgroundChangerAccess || Boolean(applyingSceneId)}
                title={scene.prompt}
              >
                <span className="itc-scene-card-media">
                  <img className="itc-scene-card-image" src={scene.image} alt="" loading="lazy" />
                  {isActive && <span className="itc-scene-card-check">✓</span>}
                  {isApplying && <span className="itc-scene-card-shimmer" />}
                </span>
                <span className="itc-scene-card-body">
                  <span className="itc-scene-card-label">{scene.label}</span>
                  <span className="itc-scene-card-tagline">{scene.tagline}</span>
                </span>
              </button>
            );
          })}
        </div>
        {!backgroundChangerAccess && (
          <p className="itc-prompt-dock-subtitle" style={{ marginTop: 10 }}>
            Background changes are not included in your current plan.
          </p>
        )}
        {backgroundUpdatedNote && (
          <div className="itc-background-updated-toast">{backgroundUpdatedNote}</div>
        )}
      </div>
    </aside>
  );

  // No access token yet — show sign-in gate (landing page lives at /).
  if (!accessToken || !sessionReady) {
    const verifyingSaved = Boolean(accessToken && !sessionReady);
    return (
      <>
        <AccessGate
          companionMode={isCompanionApp()}
          hideHomeLink={isNativeMobileApp()}
          onAuthenticated={handleGateAuthenticated}
          tokenError={tokenError}
          loading={gateLoading || verifyingSaved}
          setupMessage={verifyingSaved ? "Checking your saved access token…" : gateSetupMessage}
        />
        {renderAppUpdateModal()}
      </>
    );
  }

  return (
    <>
    <div
      style={styles.appContainer}
      className={`itc-app${proStudioShell ? " itc-app-companion" : ""}${isMobileLayout ? " itc-app-mobile" : ""}${isMobileWebStudio ? " itc-mobile-web" : ""}${mobileOutputFocus ? " itc-output-theater itc-mobile-theater" : ""}${isMobileLayout && !mobileControlsOpen ? " itc-mobile-sidebar-collapsed" : ""}`}
    >
      {proStudioShell ? (
        renderProStudioTopbar()
      ) : (
      <header className={`itc-top-header${companionToolbar ? " itc-top-header-companion" : ""}`}>
        <div className="itc-header-brand">
          <div className="itc-header-brand-id">
            {isMobileWebStudio ? (
              <span className="itc-mobile-brand-lockup">
                <img src={brandMarkSrc} alt="" className="itc-mobile-brand-mark" />
                <span className="itc-mobile-brand-text">
                  <strong>INSPIRE_TECH</strong>
                  <small>Mobile Studio</small>
                </span>
              </span>
            ) : (
              <LogoLockup size={companionToolbar ? "sm" : "md"} />
            )}
            {!isMobileWebStudio && !companionToolbar && <span className="itc-header-version">v2.8</span>}
          </div>
          <div className="itc-header-actions">
            <button
              type="button"
              className="itc-header-link"
              onClick={() => {
                if (isRunning) stopTransformation();
                clearAccessToken();
              }}
            >
              Switch token
            </button>
            {companionToolbar && driverSetupFailed && (
              <button
                type="button"
                className="itc-header-link"
                disabled={driverSetupBusy}
                onClick={retryCompanionDriverSetup}
              >
                {driverSetupBusy ? "Retrying drivers…" : "Retry driver install"}
              </button>
            )}
            {companionToolbar && desktopAppVersion && (
              <span className="itc-header-version">Desktop v{desktopAppVersion}</span>
            )}
            {companionToolbar && (
              <button
                type="button"
                className="itc-header-link"
                onClick={handleManualAppUpdateCheck}
              >
                Updates
              </button>
            )}
            {!companionToolbar && (
              <Link to="/" className="itc-header-link">
                Home
              </Link>
            )}
          </div>
        </div>

        {companionToolbar ? (
          <div className="itc-header-companion-bar">
            <nav className="itc-desktop-toolbar" aria-label="Studio sections">
              {studioNavItems.map((section) => (
                <button
                  key={section.id}
                  type="button"
                  className={`itc-desktop-toolbar-item${companionNavSection === section.id ? " is-active" : ""}`}
                  onClick={() => setCompanionNavSection(section.id)}
                >
                  <span className="itc-desktop-toolbar-icon" aria-hidden="true">
                    {section.icon}
                  </span>
                  <span>{section.label}</span>
                  {section.id === "drivers" && driverSetupFailed && (
                    <span className="itc-desktop-toolbar-badge" aria-label="Driver setup needs attention" />
                  )}
                </button>
              ))}
            </nav>
            {renderStatusRibbon()}
          </div>
        ) : (
          renderStatusRibbon()
        )}
      </header>
      )}

      {isMobileWebStudio && (
        <div className="itc-mobile-toolbar-row">
          <nav className="itc-mobile-toolbar" aria-label="Mobile studio sections">
            {MOBILE_NAV_ITEMS.map((item) => {
              const active = mobileTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  className={`itc-mobile-toolbar-item${active ? " is-active" : ""}`}
                  onClick={() => openMobileTab(item.id)}
                  aria-label={item.ariaLabel}
                  aria-current={active ? "page" : undefined}
                >
                  <MobileUiIcon name={item.icon} size={20} />
                  <span>{item.label}</span>
                </button>
              );
            })}
          </nav>
        </div>
      )}

      {isMobileWebStudio && mobileWorkspace !== "studio" ? (
        <main className="itc-mobile-workspace">
          {mobileWorkspace === "dashboard" && (
            <div className="itc-mobile-dashboard">
              <IosInstallCard />
              <div className="itc-workspace-head">
                <div>
                  <span className="itc-workspace-eyebrow">Mobile Studio</span>
                  <h2>Your studio, on the go</h2>
                  <p className="itc-workspace-sub">Transform your look live and share it in any call.</p>
                </div>
              </div>

              <section className="itc-mobile-hero-card">
                <div className="itc-mobile-hero-top">
                  <span className={`itc-mobile-live-pill${isRunning ? " is-live" : ""}`}>
                    <span className="itc-mobile-live-dot" aria-hidden="true" />
                    {isRunning ? "Live now" : connectionStatusLabel}
                  </span>
                  <MobileUiIcon name="sparkles" size={18} />
                </div>
                <h3>{isRunning ? "Your transformation is live." : "Ready for your next live look."}</h3>
                <p>{isRunning ? "Keep your session running or share a private call link." : "Pick a reference photo, enable your camera, and go live in a few taps."}</p>
                <div className="itc-connect-actions">
                  <button type="button" className="itc-btn itc-btn-primary" onClick={() => openMobileTab("studio")}>
                    {isRunning ? "View live output" : "Open Studio"}
                    <MobileUiIcon name="arrow" size={16} />
                  </button>
                  <button type="button" className="itc-btn itc-btn-secondary" onClick={() => openMobileTab("apps")}>
                    Calling apps
                  </button>
                </div>
              </section>

              <section className="itc-mobile-balance-strip">
                <span className="itc-mobile-balance-icon" aria-hidden="true"><MobileUiIcon name="wallet" size={21} /></span>
                <div className="itc-mobile-balance-strip-copy">
                  <span>Available credits</span>
                  <strong>{creditsLoaded ? credits.toLocaleString() : "…"} <small>credits</small></strong>
                  <small>{formatLiveTimeFromCredits(credits)} live time</small>
                </div>
                <button type="button" className="itc-mobile-topup-chip" onClick={() => openMobileTab("credits")}>
                  Top up
                </button>
              </section>

              <div className="itc-mobile-section-heading">
                <h3>Quick access</h3>
              </div>
              <div className="itc-apps-grid">
                <button type="button" className="itc-app-card itc-dashboard-card" onClick={() => openMobileTab("studio")}>
                  <span className="itc-app-card-icon is-studio" aria-hidden="true"><MobileUiIcon name="studio" size={24} /></span>
                  <span className="itc-app-card-name">Studio</span>
                  <span className="itc-app-card-meta">Reference, camera, scenes and output</span>
                  <span className="itc-app-card-link">Open Studio <MobileUiIcon name="arrow" size={14} /></span>
                </button>
                <button type="button" className="itc-app-card itc-dashboard-card" onClick={() => openMobileTab("apps")}>
                  <span className="itc-dashboard-app-icons" aria-hidden="true">
                    <CallAppIcon packageName="com.whatsapp" size="xs" />
                    <CallAppIcon packageName="org.telegram.messenger" size="xs" />
                    <CallAppIcon packageName="org.thoughtcrime.securesms" size="xs" />
                  </span>
                  <span className="itc-app-card-name">Calling apps</span>
                  <span className="itc-app-card-meta">WhatsApp, Telegram, Signal &amp; more</span>
                  <span className="itc-app-card-link">Choose an app <MobileUiIcon name="arrow" size={14} /></span>
                </button>
              </div>

              <section className="itc-mobile-steps-card">
                <h3>How it works</h3>
                <div className="itc-mobile-step-row"><span>1</span><p><strong>Choose your look</strong><small>Upload a reference photo in Studio.</small></p></div>
                <div className="itc-mobile-step-row"><span>2</span><p><strong>Go live</strong><small>Enable camera access and start transforming.</small></p></div>
                <div className="itc-mobile-step-row"><span>3</span><p><strong>Share your call link</strong><small>Send it through Signal, WhatsApp, Telegram and more.</small></p></div>
              </section>
            </div>
          )}
          {mobileWorkspace === "credits" && (
            <div className="itc-mobile-credits-page">
              <div className="itc-workspace-head">
                <div>
                  <span className="itc-workspace-eyebrow">Wallet &amp; billing</span>
                  <h2>Credit purchase</h2>
                  <p className="itc-workspace-sub">Flexible packs for every live session.</p>
                </div>
                <button
                  type="button"
                  className="itc-mobile-back-btn"
                  onClick={() => openMobileTab(mobileBackTarget === "credits" ? "dashboard" : mobileBackTarget)}
                >
                  <MobileUiIcon name="back" size={17} />
                  <span>Back</span>
                </button>
              </div>

              <section className={`itc-mobile-credit-balance${isLowCredit ? " is-low" : ""}`}>
                <div className="itc-mobile-credit-balance-top">
                  <span>Current balance</span>
                  <span className="itc-mobile-balance-tag">{isLowCredit ? "Low balance" : "Active wallet"}</span>
                </div>
                <div className="itc-mobile-credit-balance-value">
                  <strong>{creditsLoaded ? credits.toLocaleString() : "…"}</strong>
                  <span>credits</span>
                </div>
                <div className="itc-mobile-credit-balance-meta">
                  <span>{formatLiveTimeFromCredits(credits)} live</span>
                  <span>~{DISPLAY_CREDITS_PER_SECOND} credits/sec</span>
                </div>
              </section>

              {!allowPurchase ? (
                <section className="itc-connect-card itc-mobile-locked-card">
                  <span className="itc-workspace-eyebrow">{isTrialAccount ? "Trial plan" : "Checkout"}</span>
                  <h3>{isTrialAccount ? "Unlock top-ups" : "Purchase locked"}</h3>
                  <p>
                    {trialEnded
                      ? "Your free trial has ended. Message us on WhatsApp to choose a paid plan and unlock studio checkout."
                      : isTrialAccount
                      ? "Your trial includes starter credits. Choose a paid plan on WhatsApp to unlock self-serve credit top-ups."
                      : "Self-serve checkout is not enabled on this account yet. Contact us on WhatsApp and we’ll help you get started."}
                  </p>
                  <WhatsAppLink message={WHATSAPP_TRIAL_PURCHASE_MESSAGE} className="itc-btn itc-btn-primary" showFallback={false}>
                    Message us on WhatsApp
                  </WhatsAppLink>
                  {checkoutContactError && <div className="itc-call-share-error">{checkoutContactError}</div>}
                </section>
              ) : (
                <>
                  <div className="itc-mobile-section-heading">
                    <div>
                      <h3>Choose your pack</h3>
                      <p>All packs include real-time Vidu S2 character swap.</p>
                    </div>
                    <span className="itc-mobile-pack-count">{TOP_UP_OPTIONS.length} packs</span>
                  </div>
                  <div className="itc-mobile-credit-list">
                    {TOP_UP_OPTIONS.map((opt) => {
                      const unlockLabel = opt.credits >= BACKGROUND_MIN_PURCHASE_CREDITS
                        ? "Voice + scenes included"
                        : opt.credits >= VOICE_MIN_PURCHASE_CREDITS
                        ? "Voice changer included"
                        : "Credits roll over";
                      return (
                        <button
                          key={opt.credits}
                          type="button"
                          className={`itc-mobile-credit-pack${opt.popular ? " is-popular" : ""}${selectedTopUp?.credits === opt.credits ? " is-selected" : ""}`}
                          onClick={() => purchaseCredits(opt.credits)}
                          aria-label={`Buy ${opt.credits.toLocaleString()} credits for ${formatNaira(opt.naira)}`}
                        >
                          <span className="itc-mobile-pack-topline">
                            <span className="itc-mobile-pack-type">{opt.credits >= 5000 ? "Creator pack" : "Credit top-up"}</span>
                            {opt.popular && <span className="itc-mobile-pack-badge">Most popular</span>}
                          </span>
                          <span className="itc-mobile-pack-body">
                            <span className="itc-mobile-pack-icon" aria-hidden="true"><MobileUiIcon name="bolt" size={19} /></span>
                            <span className="itc-mobile-pack-info">
                              <strong>{opt.credits.toLocaleString()} <small>credits</small></strong>
                              <span>{formatLiveTimeFromCredits(opt.credits)} live <em>· approx.</em></span>
                            </span>
                            <span className="itc-mobile-pack-price">
                              <strong>{formatNaira(opt.naira)}</strong>
                              <span>≈ {formatUsdFromNaira(opt.naira)}</span>
                            </span>
                          </span>
                          <span className="itc-mobile-pack-footer">
                            <span className="itc-mobile-pack-perk"><MobileUiIcon name="check" size={14} />{unlockLabel}</span>
                            <span className="itc-mobile-pack-buy">Buy now <MobileUiIcon name="arrow" size={15} /></span>
                          </span>
                        </button>
                      );
                    })}
                  </div>
                  <div className="itc-mobile-payment-note">
                    <span className="itc-mobile-payment-shield" aria-hidden="true"><MobileUiIcon name="shield" size={20} /></span>
                    <div>
                      <strong>Secure checkout with Flutterwave</strong>
                      <p>Pay by card, USSD, or bank transfer. Credits are added automatically after a successful payment.</p>
                    </div>
                  </div>
                </>
              )}
            </div>
          )}
          {mobileWorkspace === "apps" && (
            <CallAppsDirectory
              apps={MOBILE_CURATED_CALL_APPS}
              telegramConnected={telegramConnected}
              whatsappConnected={whatsappConnected}
              signalConnected={signalConnected}
              messengerConnected={messengerConnected}
              isRunning={isRunning}
              selectedFile={selectedFile}
              onSelectApp={(app) => {
                setSelectedCallApp(app);
                setCallAppError("");
                openMobileTab("connect");
              }}
            />
          )}
          {mobileWorkspace === "connect" && selectedCallApp && (
            <div>
              {selectedCallApp.packageName === "org.telegram.messenger" ? (
                !telegramConnected ? (
                  <TelegramConnectWorkspace
                    handle={telegramHandle}
                    setHandle={setTelegramHandle}
                    code={telegramCode}
                    setCode={setTelegramCode}
                    password={telegramPassword}
                    setPassword={setTelegramPassword}
                    busy={telegramBusy}
                    needsPassword={telegramNeedsPassword}
                    statusInfo={telegramStatus}
                    callAppError={callAppError}
                    onSendCode={sendTelegramCode}
                    onSignIn={signInTelegram}
                    onRetryStatus={loadTelegramStatus}
                    onBack={() => { setCallAppError(""); openMobileTab("apps"); }}
                  />
                ) : (
                  <>
                    {selectedTelegramContact ? (
                      <div className="itc-tg-shell">
                        <div className="itc-tg-chat-header">
                          <button type="button" className="itc-tg-icon-btn" onClick={() => setSelectedTelegramContact(null)} aria-label="Back to chats">&lsaquo;</button>
                          <span className="itc-tg-avatar">{(selectedTelegramContact.name || "?").charAt(0)}</span>
                          <div className="itc-tg-header-meta">
                            <div className="itc-tg-chat-name">{selectedTelegramContact.name}</div>
                            <div className="itc-tg-chat-sub">{selectedTelegramContact.username ? `@${selectedTelegramContact.username}` : "Telegram contact"}</div>
                          </div>
                          <button
                            type="button"
                            className="itc-tg-call-btn"
                            disabled={telegramChatBusy}
                            onClick={() => void startTelegramCall()}
                            aria-label={`Call ${selectedTelegramContact.name}`}
                          >
                            {telegramChatBusy ? "Starting..." : "Call"}
                          </button>
                        </div>
                        {callAppError && (
                          <div className="itc-call-share-error" style={{ margin: "8px 12px 0" }}>
                            {callAppError}
                          </div>
                        )}
                        <div className="itc-tg-ref-bar">
                          {imagePreview && <img src={imagePreview} alt="Studio reference" />}
                          <span>{selectedFile ? `Live transformation reference: ${selectedFile.name}` : "Select a reference image in Studio to use in your call."}</span>
                          {!selectedFile && <button type="button" className="itc-tg-link-btn" onClick={() => openMobileTab("studio")}>Studio</button>}
                        </div>
                        <div className="itc-tg-messages">
                          {telegramMessages.length === 0 && <div className="itc-tg-empty">No messages in this chat yet.</div>}
                          {telegramMessages.map((msg) => (
                            <div key={msg.id} className={`itc-tg-bubble-row${msg.out ? " is-out" : ""}`}>
                              <div className={`itc-tg-bubble${msg.out ? " is-out" : ""}`}>
                                <div className="itc-tg-bubble-text">{msg.text}</div>
                                <div className="itc-tg-bubble-time">{formatTelegramChatTime(msg.date, false)}</div>
                              </div>
                            </div>
                          ))}
                          <div ref={telegramMessagesEndRef} />
                        </div>
                        <form className="itc-tg-composer" onSubmit={(e) => { e.preventDefault(); void sendTelegramChatText(); }}>
                          <input value={telegramDraft} onChange={(e) => setTelegramDraft(e.target.value)} placeholder="Message" aria-label="Telegram message" />
                          <button type="submit" className="itc-tg-send-btn" disabled={telegramChatBusy || !telegramDraft.trim()}>Send</button>
                        </form>
                      </div>
                    ) : (
                      <div className="itc-tg-shell">
                        <div className="itc-tg-list-header">
                          <span className="itc-tg-avatar">{(telegramStatus?.account?.name || "T").charAt(0)}</span>
                          <div className="itc-tg-header-meta">
                            <div className="itc-tg-chat-name">Telegram</div>
                            <div className="itc-tg-chat-sub">{telegramStatus?.account?.name || "Connected"}{telegramStatus?.account?.username ? ` @${telegramStatus.account.username}` : ""}</div>
                          </div>
                          <button type="button" className="itc-tg-link-btn" onClick={() => { setSelectedTelegramContact(null); openMobileTab("apps"); }}>Apps</button>
                          <button type="button" className="itc-tg-link-btn" onClick={() => void loadTelegramContacts()}>Refresh</button>
                          <button
                            type="button"
                            className="itc-tg-link-btn is-muted"
                            onClick={async () => {
                              try {
                                await endTelegramCall();
                                await telegramApi("/api/telegram/logout", { token: accessToken, method: "POST" });
                                setTelegramConnected(false);
                                setTelegramStatus({ configured: true, connected: false, account: null });
                                setTelegramContacts([]);
                                setSelectedTelegramContact(null);
                                setTelegramMessages([]);
                                setStatus("Telegram disconnected.");
                              } catch (e) { setCallAppError(e.message); }
                            }}
                          >
                            Logout
                          </button>
                        </div>
                        <div className="itc-tg-search">
                          <input value={telegramChatSearch} onChange={(e) => setTelegramChatSearch(e.target.value)} placeholder="Search" aria-label="Search Telegram chats" />
                        </div>
                        <div className="itc-tg-chat-list">
                          {telegramContacts.filter((chat) => {
                            const q = telegramChatSearch.trim().toLowerCase();
                            return !q || `${chat.name || ""} ${chat.username || ""}`.toLowerCase().includes(q);
                          }).map((chat) => (
                            <button
                              key={chat.id}
                              type="button"
                              className="itc-tg-chat-item"
                              onClick={() => { setSelectedTelegramContact(chat); setTelegramMessages([]); setCallAppError(""); }}
                            >
                              <span className="itc-tg-avatar itc-tg-avatar-lg">{(chat.name || "?").charAt(0)}</span>
                              <div className="itc-tg-chat-body">
                                <div className="itc-tg-chat-top">
                                  <span className="itc-tg-chat-name">{chat.name}</span>
                                  <span className="itc-tg-chat-time">{formatTelegramChatTime(chat.lastDate, true)}</span>
                                </div>
                                <div className="itc-tg-chat-bottom">
                                  <span className="itc-tg-chat-preview">{chat.lastOut ? "You: " : ""}{chat.lastMessage || "Open chat"}</span>
                                  {chat.unreadCount > 0 && <span className="itc-tg-unread">{chat.unreadCount}</span>}
                                </div>
                              </div>
                            </button>
                          ))}
                          {telegramContacts.length === 0 && <div className="itc-tg-empty">No recent private chats found. Tap Refresh.</div>}
                        </div>
                      </div>
                    )}
                    {telegramCall?.minimized && (
                      <div className="itc-tg-minibar">
                        <span>On call with {telegramCall.contact?.name}</span>
                        <button type="button" className="itc-tg-link-btn" onClick={() => setTelegramCall((prev) => (prev ? { ...prev, minimized: false } : prev))}>Open</button>
                        <button type="button" className="itc-tg-link-btn is-danger" onClick={() => void endTelegramCall()}>End</button>
                      </div>
                    )}

                  </>
                )
              ) : selectedCallApp.packageName === "com.whatsapp" ? (
                <WhatsAppWorkspace
                  accessToken={accessToken}
                  onStartCall={(chat) => void startWhatsappCall(chat)}
                  onStatusChange={(st) => { setWhatsappStatus(st); if (st) setWhatsappConnected(Boolean(st.connected)); }}
                  onBack={() => { setCallAppError(""); openMobileTab("apps"); }}
                />
              ) : selectedCallApp.packageName === "com.facebook.orca" ? (
                <MessengerWorkspace
                  accessToken={accessToken}
                  onStartCall={(chat) => void startMessengerCall(chat)}
                  onStatusChange={(st) => { setMessengerStatus(st); if (st) setMessengerConnected(Boolean(st.connected)); }}
                  callAppError={callAppError}
                  onBack={() => { setCallAppError(""); openMobileTab("apps"); }}
                />
              ) : selectedCallApp.packageName === "com.beint.zangi" ? (
                <ZangiWorkspace
                  app={selectedCallApp}
                  isRunning={isRunning}
                  selectedFile={selectedFile}
                  imagePreview={imagePreview}
                  onBack={() => { setCallAppError(""); openMobileTab("apps"); }}
                  onOpenStudio={() => openMobileTab("studio")}
                  onOpenRoomLink={() => {
                    setCallLinkMode(isRunning ? "quick" : "guided");
                    setCallLinkOpen(true);
                  }}
                />
              ) : selectedCallApp.packageName === "org.thoughtcrime.securesms" ? (
                <SignalWorkspace
                  accessToken={accessToken}
                  onStatusChange={(st) => { setSignalStatus(st); if (st) setSignalConnected(Boolean(st.connected)); }}
                  onBack={() => { setCallAppError(""); openMobileTab("apps"); }}
                />
              ) : selectedCallApp.packageName === "us.zoom.videomeetings" ? (
                <ZoomWorkspace
                  accessToken={accessToken}
                  isRunning={isRunning}
                  selectedFile={selectedFile}
                  imagePreview={imagePreview}
                  onStartTransformation={() => startTransformation()}
                  getOutputVideoElement={() => outputCaptureVideoRef.current || outputVideoRef.current}
                  onBack={() => { setCallAppError(""); openMobileTab("apps"); }}
                />
              ) : (
                <ExternalCallAppWorkspace
                  app={selectedCallApp}
                  isRunning={isRunning}
                  selectedFile={selectedFile}
                  imagePreview={imagePreview}
                  onBack={() => { setCallAppError(""); openMobileTab("apps"); }}
                  onOpenStudio={() => openMobileTab("studio")}
                  onOpenRoomLink={() => {
                    setCallLinkMode(isRunning ? "quick" : "guided");
                    setCallLinkOpen(true);
                  }}
                />
              )}
            </div>
          )}
        </main>
      ) : (
      <div
        style={proStudioShell ? undefined : styles.mainWorkspace}
        className={proStudioShell ? "itc-companion-body itc-companion-body-horizontal" : "itc-main-workspace"}
      >
        {isMobileWebStudio && (
          <div className="itc-mobile-studio-bar">
            <div>
              <span className="itc-workspace-eyebrow">Creator studio</span>
              <h2>{isRunning ? "Live output" : "Prepare your look"}</h2>
            </div>
            <button type="button" className="itc-mobile-credit-chip" onClick={() => openMobileTab("credits")} aria-label="Buy credits">
              <MobileUiIcon name="wallet" size={15} />
              <span>{creditsLoaded ? credits.toLocaleString() : "…"}</span>
            </button>
          </div>
        )}
        <aside
          style={proStudioShell ? undefined : styles.controlSidebar}
          className={proStudioShell ? "itc-companion-panel itc-sidebar" : "itc-sidebar"}
        >

          {!proStudioShell && renderDevicesPanel()}

          <div className={`${studioPanelSectionClass("credits")} itc-sidebar-section itc-sidebar-section-credits`}>
          <div style={styles.sectionCard} className="itc-card itc-section-card">
            <div className="itc-studio-card-title">
              {!isMobileWebStudio && <span aria-hidden="true">💳</span>}
              <span>{isMobileWebStudio ? "Credits" : "Credit balance"}</span>
            </div>
            {ledgerUnreachable ? (
              <div style={styles.ledgerErrorNote}>
                Can't reach the billing server. Check your connection and try again.
              </div>
            ) : (
              <>
                {isTrialLocked ? (
                  <div className={`itc-trial-banner${trialEnded ? " is-ended" : ""}`}>
                    {trialEnded
                      ? "Trial ended — message us on WhatsApp to buy a plan and unlock checkout."
                      : `Trial · ${trialTimeLeftLabel} left · self-serve top-up stays locked until you purchase.`}
                  </div>
                ) : null}
                <div style={styles.creditBalanceRow}>
                  <span style={styles.creditBalanceNumber}>{creditsLoaded ? credits.toLocaleString() : "…"}</span>
                  {!isMobileWebStudio && (
                    <span style={styles.creditBalanceSub}>credits · {creditsLoaded ? formatUsdFromCredits(credits) : "—"}</span>
                  )}
                </div>
                {!isMobileWebStudio && (
                  <>
                    <div style={styles.creditBarTrack}>
                      <div style={{...styles.creditBarFill, width: `${creditPercent}%`, backgroundColor: isLowCredit || trialEnded ? c.rose : c.primary}} />
                    </div>
                    <div style={styles.creditMeta}>
                      <span>~{DISPLAY_CREDITS_PER_SECOND} credits/sec while live (billed when output starts)</span>
                      {isRunning && <span>Used this session: {sessionCreditsUsed} ({formatUsdFromCredits(sessionCreditsUsed)})</span>}
                    </div>
                  </>
                )}
                {isMobileWebStudio && isRunning && (
                  <p className="itc-mobile-setup-hint">~{DISPLAY_CREDITS_PER_SECOND} credits/sec once live output begins.</p>
                )}
              </>
            )}
            <button
              style={styles.topUpButton}
              className="itc-btn itc-btn-topup"
              onClick={() => (isMobileWebStudio ? openMobileTab("credits") : setShowAddCredits(true))}
            >
              {isTrialLocked ? (trialEnded ? "Buy a plan" : "Upgrade / buy plan") : isMobileWebStudio ? "Buy credits" : "+ Add Credits"}
            </button>
          </div>
          </div>

          {!isMobileWebStudio && (
          <div className={`${studioPanelSectionClass("studio")} itc-sidebar-section itc-sidebar-section-ref`}>
          <div style={styles.sectionCard} className="itc-card itc-section-card">
            <div className="itc-studio-card-title">
              <span>🖼️</span> Reference images
            </div>
            <div className="itc-reference-slots">
              {[0, 1, 2].map((index) => {
                const slot = referenceSlots[index];
                const isActive = Boolean(slot?.file && selectedFile === slot.file);
                return (
                  <button
                    key={index}
                    type="button"
                    className={`itc-reference-slot${slot ? " has-image" : ""}${isActive ? " is-active" : ""}`}
                    onClick={() => selectReferenceSlot(index)}
                    title={slot ? "Use this reference image" : `Upload reference image ${index + 1}`}
                  >
                    {slot ? (
                      <>
                        <img src={slot.preview} alt={`Reference ${index + 1}`} />
                        <span className="itc-reference-slot-badge">
                          {isActive ? "Active" : `Reference ${index + 1}`}
                        </span>
                        <span className="itc-reference-slot-change">Change</span>
                      </>
                    ) : (
                      <span className="itc-reference-slot-empty">
                        <span className="itc-reference-slot-plus" aria-hidden="true">+</span>
                        <span>Upload reference {index + 1}</span>
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </div>
          </div>
          )}

          {!isMobileWebStudio && (
          <div className={`${studioPanelSectionClass("studio")} itc-sidebar-section itc-sidebar-section-preview`}>
          <div style={styles.sectionCard} className="itc-card itc-section-card">
            <div className="itc-studio-card-title">
              <span>👁️</span> Local preview
            </div>
            <div style={styles.sidebarVideoWrapper} className="itc-local-video-wrapper">
              <video
                ref={localVideoRef}
                autoPlay
                playsInline
                muted
                style={{
                  ...styles.localPreviewVideo,
                  ...(mirrorLocalPreview ? { transform: "scaleX(-1)" } : {}),
                }}
                className="itc-local-video"
              />
            </div>
          </div>
          </div>
          )}

          {!isMobileWebStudio && (
          <div className={`${studioPanelSectionClass("credits")} itc-sidebar-section itc-sidebar-section-topup`}>
          <div ref={creditSectionRef} style={{...styles.sectionCard, ...(showAddCredits ? styles.sectionCardAlert : {})}} className="itc-card itc-section-card">
            <div className="itc-studio-card-title">
              <span>{isMobileWebStudio ? "" : "💳 "}</span>
              {allowPurchase ? "Buy credits" : isTrialAccount ? "Trial account" : "Purchase locked"}
            </div>
            {!allowPurchase ? (
              <div style={styles.checkoutContactBlock}>
                <p style={styles.checkoutContactHint}>
                  {trialEnded
                    ? "Your free trial has ended. Self-serve checkout stays locked until admin unlocks you after a paid plan."
                    : isTrialAccount
                    ? "Your free trial includes starter credits only. Self-serve top-up is locked until you purchase a real plan with us."
                    : "Checkout is locked on this account. Contact us to unlock purchasing."}
                </p>
                <p style={styles.checkoutContactHint}>
                  Message us on WhatsApp with the plan you want ($70 / $80 / $120). Access requests include our USDT
                  address with the price list — we unlock your account after payment.
                </p>
                <WhatsAppLink
                  message={WHATSAPP_TRIAL_PURCHASE_MESSAGE}
                  className="itc-btn itc-btn-secondary"
                >
                  {trialEnded ? "Message WhatsApp to purchase" : "Contact admin on WhatsApp"}
                </WhatsAppLink>
                {checkoutContactError && (
                  <div style={{ ...styles.checkoutContactError, marginTop: 10 }}>{checkoutContactError}</div>
                )}
              </div>
            ) : (
              <>
            {!isMobileWebStudio && (
              <p style={styles.modalSubtitle}>
                Choose a pack to pay securely with Flutterwave. Credits are added after a successful payment.
              </p>
            )}
            <div style={styles.creditCardGrid} className="itc-credit-grid">
              {TOP_UP_OPTIONS.map((opt) => {
                const isSelected = selectedTopUp?.credits === opt.credits;
                return (
                <div
                  key={opt.credits}
                  className={`itc-credit-card${opt.popular ? " is-popular" : ""}${isSelected ? " is-selected" : ""}`}
                  style={{
                    ...styles.creditCard,
                    ...(opt.popular ? styles.creditCardPopular : {}),
                    ...(isSelected ? styles.creditCardSelected : {}),
                  }}
                >
                  {opt.popular && <div style={styles.popularBadge}>Popular</div>}
                  <div style={{...styles.creditCardIcon, ...(opt.popular ? styles.creditCardIconPopular : {})}}>⚡</div>
                  <div style={styles.creditCardAmount}>{opt.credits.toLocaleString()}</div>
                  <div style={styles.creditCardLabel}>{formatLiveTimeFromCredits(opt.credits)} live</div>
                  <div style={styles.creditCardPrice}>
                    <span style={styles.creditCardPriceMain}>{formatNaira(opt.naira)}</span>
                    <span style={styles.creditCardPriceSub}>≈ {formatUsdFromNaira(opt.naira)}</span>
                  </div>
                  <button
                    type="button"
                    style={{...styles.creditCardBuyBtn, ...(opt.popular ? styles.creditCardBuyBtnPopular : {}), ...(isSelected ? styles.creditCardBuyBtnSelected : {})}}
                    className="itc-credit-select-btn"
                    onClick={() => purchaseCredits(opt.credits)}
                  >
                    Pay
                  </button>
                </div>
                );
              })}
            </div>
            {checkoutContactError && (
              <div style={{ ...styles.checkoutContactError, marginTop: 10 }}>{checkoutContactError}</div>
            )}
            <div style={styles.modalNote}>
              Studio top-ups use Flutterwave (card / USSD). New access-token requests are paid with USDT on WhatsApp.
            </div>
              </>
            )}
          </div>
          </div>
          )}

          {companionToolbar && (
            <div className={studioPanelSectionClass("drivers")}>
              <div style={styles.sectionCard} className="itc-card itc-section-card">
                <div className="itc-studio-card-title">
                  <span>🖥️</span> Virtual drivers
                </div>
                <div style={styles.compatNote}>
                  <strong>InspireTech Camera</strong>{" "}
                  {driverCameraInstalled == null
                    ? "— checking…"
                    : driverCameraInstalled
                    ? "is installed"
                    : "is not installed"}
                  . Pick it as your camera in calling apps (Zoom, Telegram, Discord, WhatsApp Web).
                </div>
                <div style={styles.compatNote}>
                  <strong>VB-Audio Virtual Cable</strong>{" "}
                  {vbCableBundled === false
                    ? "is not bundled in this build — download the latest installer from inspirestream.xyz."
                    : driverAudioInstalled == null
                    ? "— checking…"
                    : driverAudioInstalled
                    ? "is installed"
                    : "is not installed"}
                  .{" "}
                  {routeAudioToVirtualCable
                    ? "Voice is routed to CABLE Output for calling apps."
                    : "Enable “Route audio to VB-CABLE” under Devices after installing."}
                </div>
                <div style={styles.compatNote}>
                  WhatsApp Desktop cannot see InspireTech Camera — use Telegram, Discord, or WhatsApp Web.
                </div>
                <div style={styles.buttonStack}>
                  <button
                    type="button"
                    className="itc-btn itc-btn-primary"
                    disabled={driverSetupBusy}
                    onClick={reinstallCompanionCamera}
                  >
                    {driverSetupBusy ? "Installing camera driver…" : driverCameraInstalled ? "Reinstall InspireTech Camera" : "Install InspireTech Camera"}
                  </button>
                  <button
                    type="button"
                    className="itc-btn itc-btn-secondary"
                    disabled={driverSetupBusy || vbCableBundled === false}
                    onClick={() => installCompanionVbCable({ forceReinstall: Boolean(driverAudioInstalled) })}
                  >
                    {driverSetupBusy
                      ? "Installing VB-CABLE…"
                      : driverAudioInstalled
                      ? "Reinstall VB-CABLE"
                      : "Install VB-CABLE"}
                  </button>
                  {driverSetupFailed && (
                    <button
                      type="button"
                      className="itc-btn itc-btn-secondary"
                      disabled={driverSetupBusy}
                      onClick={retryCompanionDriverSetup}
                    >
                      Retry full driver setup
                    </button>
                  )}
                </div>
              </div>
            </div>
          )}

          {proStudioShell && (
            <div className={studioPanelSectionClass("account")}>
              <div style={styles.sectionCard} className="itc-card itc-section-card">
                <div className="itc-studio-card-title">
                  <span>⚙️</span> {companionToolbar ? "Desktop app" : "Account"}
                </div>
                {companionToolbar ? (
                  <>
                    <div style={styles.creditMeta}>
                      <span>Installed version: {desktopAppVersion || "…"}</span>
                    </div>
                    <div style={styles.buttonStack}>
                      <button
                        type="button"
                        className="itc-btn itc-btn-secondary"
                        onClick={handleManualAppUpdateCheck}
                      >
                        Check for app updates
                      </button>
                      <button
                        type="button"
                        className="itc-btn itc-btn-secondary"
                        onClick={() => {
                          if (isRunning) stopTransformation();
                          clearAccessToken();
                        }}
                      >
                        Switch access token
                      </button>
                    </div>
                  </>
                ) : (
                  <>
                    <div style={styles.creditMeta}>
                      <span>Platform: Web studio</span>
                      <span>Output quality is set before you go live.</span>
                    </div>
                    <div style={styles.buttonStack}>
                      <button
                        type="button"
                        className="itc-btn itc-btn-secondary"
                        onClick={() => {
                          if (isRunning) stopTransformation();
                          clearAccessToken();
                        }}
                      >
                        Switch access token
                      </button>
                      <Link to="/" className="itc-btn itc-btn-secondary" style={{ textAlign: "center", textDecoration: "none" }}>
                        Back to home
                      </Link>
                    </div>
                  </>
                )}
              </div>
            </div>
          )}

          {companionToolbar && !proStudioShell && (
            <div className={studioPanelSectionClass("account")}>
              <div style={styles.sectionCard} className="itc-card itc-section-card">
                <div className="itc-studio-card-title">
                  <span>⚙️</span> Desktop app
                </div>
                <div style={styles.creditMeta}>
                  <span>Installed version: {desktopAppVersion || "…"}</span>
                </div>
                <div style={styles.buttonStack}>
                  <button
                    type="button"
                    className="itc-btn itc-btn-secondary"
                    onClick={handleManualAppUpdateCheck}
                  >
                    Check for app updates
                  </button>
                  <button
                    type="button"
                    className="itc-btn itc-btn-secondary"
                    onClick={() => {
                      if (isRunning) stopTransformation();
                      clearAccessToken();
                    }}
                  >
                    Switch access token
                  </button>
                </div>
              </div>
            </div>
          )}
        </aside>

        <div className={proStudioShell ? "itc-companion-stage itc-studio-stage" : "itc-studio-stage"}>
        {(!isMobileWebStudio || isRunning || callLinkOpen || mobileOutputFocus || Boolean(outputStream)) && (
        <main style={styles.outputCanvas} className="itc-output-canvas">
          <div style={styles.canvasControlBar} className={`itc-canvas-control-bar${isMobileWebStudio ? " itc-canvas-control-bar-mobile" : ""}`}>
            <div style={styles.canvasTitleGroup} className="itc-canvas-title-group">
              <h2 className="itc-canvas-title">{isMobileWebStudio ? "Live output" : "Output monitor"}</h2>
              {!isMobileWebStudio && (
                <span className="itc-canvas-subtitle" style={styles.canvasSubtitle}>
                  {outputQualityConfig.label} · {outputQualityConfig.subtitle} · Vidu S2
                </span>
              )}
            </div>
            <div style={styles.actionRow} className="itc-action-row itc-desktop-action-row">
              <button
                style={{...styles.actionButton, ...styles.startButton, opacity: startBlocked ? 0.5 : 1}}
                className="itc-btn itc-btn-start"
                onClick={startTransformation}
                disabled={startBlocked}
                title={weakNetwork ? networkQuality.message : undefined}
              >
                Start transformation
              </button>
              <button
                style={{...styles.actionButton, ...styles.stopButton, opacity: !isRunning ? 0.5 : 1}}
                className="itc-btn itc-btn-stop"
                onClick={stopTransformation}
                disabled={!isRunning}
              >
                Stop transformation
              </button>
              <button
                style={{...styles.actionButton, ...styles.popOutButton, opacity: !pipSupported && !isMobileLayout && !outputTheaterSupported ? 0.5 : 1}}
                className="itc-btn itc-btn-secondary"
                onClick={handlePopOutVideo}
                disabled={!pipSupported && !isMobileLayout && !outputTheaterSupported}
                title={
                  isMobileLayout || !pipSupported
                    ? "Expand output to full screen"
                    : pipSupported
                    ? "Pop the output video into its own floating window — capture that window in OBS/your calling app"
                    : "Full screen output"
                }
              >
                {isPoppedOut || mobileOutputFocus
                  ? "Return to app"
                  : isMobileLayout || !pipSupported
                  ? "Full screen output"
                  : "Pop out for OBS"}
              </button>
              <button
                type="button"
                style={{...styles.actionButton, ...styles.popOutButton, opacity: !isRunning || !outputStream ? 0.5 : 1}}
                className="itc-btn itc-btn-secondary"
                onClick={() => {
                  setCallLinkMode("quick");
                  setCallLinkOpen(true);
                }}
                disabled={!isRunning || !outputStream}
                title="Start your transformation first, then create a call link"
              >
                Create call link
              </button>
              {!isMobileWebStudio && (
                <button
                  type="button"
                  style={{...styles.actionButton, ...styles.popOutButton}}
                  className="itc-btn itc-btn-secondary"
                  onClick={() => {
                    setCallLinkMode("guided");
                    setCallLinkOpen(true);
                  }}
                  title="Open guided call setup"
                >
                  Guided call
                </button>
              )}
            </div>
          </div>

          <div style={styles.canvasViewportContainer} className="itc-canvas-viewport">
            <div style={styles.outputColumn} className="itc-output-column">
              {isRunning && (
                <div style={styles.timerBadgeRow} className="itc-timer-badge-row">
                  <div style={styles.timerBadgeOutside}>{formatTime(elapsedSeconds)}</div>
                  {!isMobileWebStudio && (
                    <div style={{...styles.timerBadgeOutside, color: isLowCredit ? c.rose : c.primary}}>
                      {credits} credits left
                    </div>
                  )}
                </div>
              )}
              <div style={styles.fixedOutputContainer} className={`itc-fixed-output${isRunning ? " itc-live" : ""}${sceneTransitionActive ? " itc-scene-transitioning" : ""}`}>
                <video ref={outputVideoRef} autoPlay playsInline muted style={styles.outputVideo} className="itc-output-video" />
                {isRunning && referenceHoldVisible && (
                  <div className="itc-output-ref-hold">
                    {imagePreview && (
                      <img src={imagePreview} alt="Character reference" className="itc-output-ref-hold-img" />
                    )}
                    <span className="itc-output-ref-hold-label">Preparing character…</span>
                  </div>
                )}
                {sceneTransitionActive && isRunning && (
                  <div className="itc-scene-transition-overlay" aria-live="polite">
                    <div className="itc-scene-transition-bar-track">
                      <div className="itc-scene-transition-bar-fill" />
                    </div>
                    <span className="itc-scene-transition-label">Switching scene…</span>
                  </div>
                )}
                {isRunning && (
                  <div className="itc-output-live-bar">
                    <select
                      className="itc-quality-select itc-quality-select-overlay"
                      value={outputQuality}
                      disabled
                      aria-label="Current output quality"
                      title="Stop the stream to change quality — set Full HD (1080p) before going live"
                    >
                      {OUTPUT_QUALITY_OPTIONS.map((option) => (
                        <option key={option.id} value={option.id}>
                          {option.resolution}
                        </option>
                      ))}
                    </select>
                  </div>
                )}
                {isRunning && outputTheaterSupported && !isMobileLayout && (
                  <button
                    type="button"
                    className={`itc-output-fullscreen-toggle${mobileOutputFocus ? " is-active" : ""}${mobileOutputFocus && !theaterControlsVisible ? " itc-theater-controls-hidden" : ""}`}
                    onClick={(event) => {
                      event.stopPropagation();
                      void toggleOutputTheater();
                    }}
                    onTouchStart={(event) => event.stopPropagation()}
                    aria-label={mobileOutputFocus ? "Exit full screen" : "Full screen"}
                    title={mobileOutputFocus ? "Exit full screen" : "Full screen output"}
                  >
                    {mobileOutputFocus ? (
                      <span aria-hidden="true" className="itc-output-fullscreen-toggle-icon">
                        ✕
                      </span>
                    ) : (
                      <span aria-hidden="true" className="itc-output-fullscreen-toggle-icon">
                        ⛶
                      </span>
                    )}
                  </button>
                )}
              </div>

              {proStudioShell && renderDevicesPanel()}
            </div>
          </div>
        </main>
        )}
        </div>

        {proStudioShell && renderSceneRail()}

      </div>
      )}

      {mobileOutputFocus && (
        <>
          <div
            className="itc-mobile-theater-tap-layer itc-output-theater-tap-layer"
            onClick={revealTheaterControls}
            onTouchStart={revealTheaterControls}
            aria-hidden="true"
          />
          <div className="itc-mobile-theater-actions">
            <div className="itc-theater-rvc-slot">{renderVoiceQuickBar(false)}</div>
            <button
              type="button"
              className="itc-btn itc-btn-stop itc-mobile-theater-btn"
              onClick={(event) => {
                event.stopPropagation();
                stopTransformation();
              }}
              onTouchStart={(event) => event.stopPropagation()}
            >
              Stop transformation
            </button>
            {isRunning && (
              <button
                type="button"
                className="itc-btn itc-btn-secondary itc-mobile-theater-btn"
                onClick={(event) => {
                  event.stopPropagation();
                  void exitOutputTheater();
                  setCallLinkMode("quick");
                  setCallLinkOpen(true);
                }}
                onTouchStart={(event) => event.stopPropagation()}
              >
                Call link
              </button>
            )}
          </div>
        </>
      )}

      {isMobileLayout && !mobileOutputFocus && (!isMobileWebStudio || mobileWorkspace === "studio" || isRunning) && (
        <div className={`itc-mobile-action-dock${isMobileWebStudio ? " itc-mobile-action-dock-simple" : ""}${isMobileWebStudio && isRunning ? " itc-mobile-action-dock-live" : ""}`}>
          {isMobileWebStudio ? (
            isRunning ? (
              mobileWorkspace === "studio" ? (
                <>
                  <button type="button" className="itc-btn itc-btn-stop" onClick={stopTransformation}>Stop</button>
                  <button
                    type="button"
                    className="itc-btn itc-btn-secondary"
                    onClick={() => { setCallLinkMode("quick"); setCallLinkOpen(true); }}
                  >
                    Call link
                  </button>
                  <button type="button" className="itc-btn itc-btn-secondary" onClick={() => setMobileControlsOpen((open) => !open)}>
                    {mobileControlsOpen ? "Hide setup" : "Setup"}
                  </button>
                </>
              ) : (
                <>
                  <button type="button" className="itc-btn itc-btn-secondary" onClick={() => openMobileTab("studio")}>View live</button>
                  <button
                    type="button"
                    className="itc-btn itc-btn-secondary"
                    onClick={() => { setCallLinkMode("quick"); setCallLinkOpen(true); }}
                  >
                    Call link
                  </button>
                  <button type="button" className="itc-btn itc-btn-stop" onClick={stopTransformation}>Stop</button>
                </>
              )
            ) : (
              <>
                <button
                  type="button"
                  className="itc-btn itc-btn-start"
                  onClick={startTransformation}
                  disabled={startBlocked}
                  title={!selectedFile ? "Choose a reference photo first" : credits <= 0 ? "Top up your credits to go live" : weakNetwork ? networkQuality.message : undefined}
                >
                  Go live
                </button>
                <button type="button" className="itc-btn itc-btn-secondary" onClick={() => openMobileTab("apps")}>
                  Calling apps
                </button>
              </>
            )
          ) : (
            <>
              <button type="button" className="itc-btn itc-btn-secondary" onClick={() => setMobileControlsOpen((open) => !open)}>
                {mobileControlsOpen ? "Hide setup" : "Setup"}
              </button>
              <button type="button" className="itc-btn itc-btn-start" onClick={startTransformation} disabled={startBlocked}>
                Start
              </button>
              <button type="button" className="itc-btn itc-btn-stop" onClick={stopTransformation} disabled={!isRunning}>
                Stop
              </button>
              <button
                type="button"
                className="itc-btn itc-btn-secondary"
                onClick={() => {
                  if (isRunning) {
                    setCallLinkMode("quick");
                    setCallLinkOpen(true);
                  } else {
                    openMobileTab("apps");
                  }
                }}
              >
                {isRunning ? "Call link" : "Calling apps"}
              </button>
            </>
          )}
        </div>
      )}
    </div>
    {/* Canonical output sink for AliRTC: always mounted, never display:none, so the
        transformed stream is never lost when switching tabs or opening a call. */}
    <video
      ref={outputCaptureVideoRef}
      autoPlay
      playsInline
      muted
      aria-hidden="true"
      style={{ position: "fixed", left: 0, bottom: 0, width: 2, height: 2, opacity: 0, pointerEvents: "none" }}
    />
    {isMobileWebStudio && mobileWorkspace !== "studio" && (
      <video ref={outputVideoRef} autoPlay playsInline muted style={{ position: "fixed", left: 0, bottom: 0, width: 2, height: 2, opacity: 0, pointerEvents: "none" }} aria-hidden="true" />
    )}
    {telegramCall && !telegramCall.minimized && (
      <div className="itc-tg-call-screen">
        <div className="itc-tg-call-blank" />
        <video
          ref={telegramCallVideoRef}
          autoPlay
          playsInline
          muted
          className="itc-tg-call-image"
          style={{ display: outputStream ? "block" : "none" }}
        />
        <div className="itc-tg-call-top">
          <span className="itc-tg-avatar">{(telegramCall.contact?.name || "?").charAt(0)}</span>
          <div className="itc-tg-header-meta">
            <div className="itc-tg-chat-name">{telegramCall.contact?.name}</div>
            <div className="itc-tg-chat-sub">{telegramCall.statusText || "Ringing on Telegram..."}</div>
          </div>
          <button
            type="button"
            className="itc-tg-call-min-btn"
            onClick={() => setTelegramCall((prev) => (prev ? { ...prev, minimized: true } : prev))}
          >
            Chat
          </button>
        </div>
        <div className="itc-tg-pip">
          <img
            ref={telegramRemoteImgRef}
            alt="Recipient camera"
            style={{ display: telegramRemoteReady ? "block" : "none" }}
          />
          {!telegramRemoteReady && (
            <div className="itc-tg-pip-empty">
              <span className="itc-tg-avatar itc-tg-avatar-lg">{(telegramCall.contact?.name || "?").charAt(0)}</span>
            </div>
          )}
          <span className="itc-tg-pip-label">{telegramCall.contact?.name || "Recipient"}</span>
        </div>
        <div className="itc-tg-call-bottom">
          <div className="itc-tg-call-ref">
            <span>{telegramCall.statusText || "Ringing on Telegram..."}</span>
          </div>
          {telegramCall.transformState === "failed" && (
            <div className="itc-call-transform-warn">
              <span>{telegramCall.transformError || "Live character is not running yet."} Your call is still connected.</span>
              <button type="button" onClick={() => retryCallLiveTransform("telegram")}>Retry live video</button>
            </div>
          )}
          {renderVoiceQuickBar(true)}
          {renderCallAudioButtons()}
          <button type="button" className="itc-btn itc-btn-stop itc-tg-call-end" onClick={() => void endTelegramCall()}>
            {["ended", "declined", "busy", "missed", "error"].includes(telegramCall.status) ? "Close" : "End call"}
          </button>
        </div>
      </div>
    )}
    {whatsappCall && !whatsappCall.minimized && (
      <div className="itc-tg-call-screen">
        <div className="itc-tg-call-blank" />
        <video
          ref={whatsappCallVideoRef}
          autoPlay
          playsInline
          muted
          className="itc-tg-call-image"
          style={{ display: outputStream ? "block" : "none" }}
        />
        <div className="itc-tg-call-top">
          <span className="itc-tg-avatar itc-wa-avatar" style={{ background: "#00a884" }}>{(whatsappCall.contact?.name || "?").charAt(0)}</span>
          <div className="itc-tg-header-meta">
            <div className="itc-tg-chat-name">{whatsappCall.contact?.name}</div>
            <div className="itc-tg-chat-sub">{whatsappCall.statusText || "Ringing on WhatsApp..."}</div>
          </div>
        </div>
        <div className="itc-tg-pip">
          <img ref={whatsappRemoteImgRef} alt="Recipient camera" style={{ display: whatsappRemoteReady ? "block" : "none" }} />
          {!whatsappRemoteReady && (
            <div className="itc-tg-pip-empty">
              <span className="itc-tg-avatar itc-tg-avatar-lg">{(whatsappCall.contact?.name || "?").charAt(0)}</span>
            </div>
          )}
          <span className="itc-tg-pip-label">{whatsappCall.contact?.name || "Recipient"}</span>
        </div>
        <div className="itc-tg-call-bottom">
          <div className="itc-tg-call-ref">
            <span>{whatsappCall.statusText || "WhatsApp video call"}</span>
          </div>
          {whatsappCall.transformState === "failed" && (
            <div className="itc-call-transform-warn">
              <span>{whatsappCall.transformError || "Live character is not running yet."} Your call is still connected.</span>
              <button type="button" onClick={() => retryCallLiveTransform("whatsapp")}>Retry live video</button>
            </div>
          )}
          {callAppError && <div className="itc-call-share-error" style={{ marginBottom: 8 }}>{callAppError}</div>}
          {renderVoiceQuickBar(true)}
          {renderCallAudioButtons()}
          <button type="button" className="itc-btn itc-btn-stop itc-tg-call-end" onClick={() => void endWhatsappCall()}>
            {["ended", "declined", "busy", "missed", "error"].includes(whatsappCall.status) ? "Close" : "End call"}
          </button>
        </div>
      </div>
    )}
    {messengerCall && !messengerCall.minimized && (
      <div className="itc-tg-call-screen">
        <div className="itc-tg-call-blank" />
        <video
          ref={messengerCallVideoRef}
          autoPlay
          playsInline
          muted
          className="itc-tg-call-image"
          style={{ display: outputStream ? "block" : "none" }}
        />
        <div className="itc-tg-call-top">
          <span className="itc-tg-avatar itc-wa-avatar" style={{ background: "#0084ff" }}>{(messengerCall.contact?.name || "?").charAt(0)}</span>
          <div className="itc-tg-header-meta">
            <div className="itc-tg-chat-name">{messengerCall.contact?.name}</div>
            <div className="itc-tg-chat-sub">{messengerCall.statusText || "Ringing on Messenger..."}</div>
          </div>
        </div>
        <div className="itc-tg-pip">
          <img ref={messengerRemoteImgRef} alt="Recipient camera" style={{ display: messengerRemoteReady ? "block" : "none" }} />
          {!messengerRemoteReady && (
            <div className="itc-tg-pip-empty">
              <span className="itc-tg-avatar itc-tg-avatar-lg">{(messengerCall.contact?.name || "?").charAt(0)}</span>
            </div>
          )}
          <span className="itc-tg-pip-label">{messengerCall.contact?.name || "Recipient"}</span>
        </div>
        <div className="itc-tg-call-bottom">
          <div className="itc-tg-call-ref">
            <span>{messengerCall.statusText || "Messenger video call"}</span>
          </div>
          {messengerCall.transformState === "failed" && (
            <div className="itc-call-transform-warn">
              <span>{messengerCall.transformError || "Live character is not running yet."} Your call is still connected.</span>
              <button type="button" onClick={() => retryCallLiveTransform("messenger")}>Retry live video</button>
            </div>
          )}
          {callAppError && <div className="itc-call-share-error" style={{ marginBottom: 8 }}>{callAppError}</div>}
          {renderVoiceQuickBar(true)}
          {renderCallAudioButtons()}
          <button type="button" className="itc-btn itc-btn-stop itc-tg-call-end" onClick={() => void endMessengerCall()}>
            {["ended", "declined", "busy", "missed", "error"].includes(messengerCall.status) ? "Close" : "End call"}
          </button>
        </div>
      </div>
    )}
    <input
      type="file"
      ref={referenceSlotInputRef}
      accept="image/*"
      style={{ display: "none" }}
      onChange={(e) => {
        const file = e.target.files?.[0];
        if (file) handleReferenceSlotUpload(pendingReferenceSlotRef.current, file);
        e.target.value = "";
      }}
    />
    <CallLinkShare
      open={callLinkOpen}
      onClose={() => setCallLinkOpen(false)}
      accessToken={accessToken}
      transformedStream={outputStream}
      isRunning={isRunning}
      sceneLabel={callSceneLabel}
      mode={callLinkMode}
      referenceSlots={referenceSlots}
      selectedFile={selectedFile}
      onSelectReference={selectReferenceSlot}
      onUploadReference={(index) => {
        if (index === undefined || index === null) {
          openNextReferenceSlot();
          return;
        }
        openReferenceSlot(index);
      }}
      onStartTransformation={startTransformation}
      startDisabled={startBlocked}
      initialPackageName={mobileWorkspace === "connect" ? selectedCallApp?.packageName || "" : ""}
    />
    {renderAppUpdateModal()}
    </>
  );
}

const styles = {
  gateContainer: { backgroundColor: c.bg, height: "100%", width: "100%", minHeight: "100vh", color: c.textSoft, fontFamily: f.sans, display: "flex", alignItems: "center", justifyContent: "center", padding: "20px", boxSizing: "border-box" },
  gateCard: { backgroundColor: c.surface, border: `1px solid ${c.border}`, borderRadius: r.lg, padding: "32px", maxWidth: "420px", width: "100%", boxShadow: s.lg },
  gateBrand: { fontSize: "14px", fontWeight: "800", fontFamily: f.sans, color: c.primary, marginBottom: "18px" },
  gateTitle: { fontSize: "18px", fontWeight: "800", fontFamily: f.sans, color: c.text, margin: "0 0 8px" },
  gateSubtitle: { fontSize: "12px", color: c.textMuted, margin: "0 0 20px", lineHeight: "1.5" },
  gateInput: { width: "100%", backgroundColor: c.bg, color: c.textSoft, border: `1px solid ${c.border}`, borderRadius: r.sm, padding: "10px 12px", fontFamily: "inherit", fontSize: "12px", marginBottom: "8px" },
  gateError: { fontSize: "11px", color: c.rose, marginBottom: "12px" },
  gateButton: { width: "100%", backgroundImage: g.primary, color: "#0a0b0e", border: "1px solid rgba(200, 247, 81,0.4)", padding: "10px 14px", borderRadius: r.sm, fontSize: "12px", fontWeight: "700", cursor: "pointer", fontFamily: "inherit", marginTop: "8px" },
  gateWhatsapp: { display: "block", textAlign: "center", fontSize: "11px", marginTop: "18px", fontWeight: "600" },
  appContainer: { backgroundColor: c.bg, height: "100dvh", maxHeight: "100dvh", width: "100%", color: c.textSoft, fontFamily: f.sans, display: "flex", flexDirection: "column", overflow: "hidden", margin: 0, padding: 0, boxSizing: "border-box" },
  topHeader: { display: "flex", flexWrap: "wrap", rowGap: "8px", justifyContent: "space-between", alignItems: "center", padding: "6px 16px", minHeight: "48px", borderBottom: `1px solid ${c.border}`, backgroundImage: g.header, flexShrink: 0, boxShadow: "0 1px 0 rgba(200, 247, 81,0.08)" },
  brandingGroup: { display: "flex", alignItems: "center", gap: "12px", flexShrink: 0 },
  brandIcon: { fontSize: "20px", color: c.primary, filter: "drop-shadow(0 0 8px rgba(200, 247, 81,0.45))" },
  logoText: { fontSize: "17px", fontWeight: "800", fontFamily: f.sans, letterSpacing: "-0.01em", color: c.text, display: "flex", alignItems: "baseline", gap: "8px" },
  logoVersion: { fontSize: "10px", fontWeight: "700", fontFamily: f.mono, color: c.textDim, backgroundColor: c.bgElevated, border: `1px solid ${c.border}`, borderRadius: "4px", padding: "2px 6px", letterSpacing: "0.03em" },
  switchTokenLink: { background: "transparent", border: "none", color: c.textDim, fontSize: "10px", fontFamily: "inherit", cursor: "pointer", textDecoration: "underline", padding: 0, marginLeft: "4px" },
  homeLink: { color: c.textDim, fontSize: "10px", fontFamily: "inherit", textDecoration: "underline", marginLeft: "8px" },
  systemStatusRibbon: { display: "flex", flexWrap: "wrap", gap: "0px", backgroundColor: c.bg, padding: "4px", borderRadius: r.sm, border: `1px solid ${c.border}` },
  statusPill: { backgroundColor: "transparent", padding: "4px 12px", display: "flex", alignItems: "center", gap: "8px", fontSize: "11px", borderRight: `1px solid ${c.border}` },
  statusPillLast: { backgroundColor: "transparent", padding: "4px 12px", display: "flex", alignItems: "center", gap: "8px", fontSize: "11px" },
  metaLabel: { color: c.textDim, fontWeight: "600" },
  metaValue: { color: c.primary, fontWeight: "700", transition: "color 0.3s cubic-bezier(0.4,0,0.2,1)" },
  creditsDollar: { color: c.textDim, fontWeight: "500", fontSize: "0.6875rem" },
  mainWorkspace: { display: "flex", flex: 1, width: "100%", minWidth: 0, minHeight: 0, overflow: "hidden", boxSizing: "border-box" },
  controlSidebar: { flex: "0 0 280px", width: "280px", maxWidth: "100%", borderRight: `1px solid ${c.border}`, backgroundColor: c.bgElevated, display: "flex", flexDirection: "column", gap: "1px", overflowY: "auto", padding: "8px", boxSizing: "border-box" },
  sectionCard: { backgroundColor: c.surface, border: `1px solid ${c.border}`, borderRadius: r.md, padding: "12px", marginBottom: "8px", display: "flex", flexDirection: "column", boxShadow: "0 1px 0 rgba(255,255,255,0.03) inset, 0 6px 16px -14px rgba(0,0,0,0.8)" },
  buttonStack: { display: "flex", flexDirection: "column", gap: "8px" },
  primaryButton: { backgroundImage: g.primary, color: "#0a0b0e", border: "1px solid rgba(200, 247, 81,0.4)", padding: "10px 14px", borderRadius: r.sm, fontSize: "0.8125rem", fontWeight: "600", cursor: "pointer", fontFamily: "inherit", textAlign: "left", boxShadow: "0 4px 14px -6px rgba(168, 214, 58,0.55)" },
  secondaryButton: { backgroundColor: c.bgElevated, color: c.textMuted, border: `1px solid ${c.border}`, padding: "10px 14px", borderRadius: r.sm, fontSize: "0.8125rem", fontWeight: "600", cursor: "pointer", fontFamily: "inherit", textAlign: "left" },
  imageBox: { height: "auto", backgroundColor: c.bg, borderRadius: r.sm, border: `1px dashed ${c.border}`, display: "flex", alignItems: "center", justifyContent: "center", overflow: "hidden", minHeight: "64px" },
  emptyBoxPlaceholder: { fontSize: "0.75rem", color: c.textDim },
  sidebarVideoWrapper: { position: "relative", width: "100%", aspectRatio: "16/9", backgroundColor: c.bg, borderRadius: r.sm, overflow: "hidden", border: `1px solid ${c.border}` },
  localPreviewVideo: { position: "absolute", inset: 0, display: "block", width: "100%", height: "100%", objectFit: "contain", objectPosition: "center", backgroundColor: c.bg },
  parameterRow: { display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "10px", fontSize: "0.8125rem" },
  paramLabel: { color: c.textMuted, fontWeight: "500", fontSize: "0.75rem" },
  paramSliderGroup: { display: "flex", alignItems: "center", gap: "8px" },
  paramSlider: { width: "100px", accentColor: c.primary },
  paramValue: { color: c.primary, fontWeight: "700", fontSize: "11px", minWidth: "32px", textAlign: "right" },
  paramCheckbox: { width: "14px", height: "14px", accentColor: c.primary },
  paramSelect: { backgroundColor: c.bg, color: c.textSoft, border: `1px solid ${c.border}`, borderRadius: "5px", padding: "4px 8px", fontFamily: "inherit", fontSize: "11px" },
  voiceSelectGroup: { display: "flex", flexDirection: "column", gap: "6px", marginBottom: "10px" },
  voiceSelectRow: { display: "flex", gap: "6px", alignItems: "stretch", width: "100%" },
  voiceSelect: { flex: 1, minWidth: 0, maxWidth: "100%", boxSizing: "border-box", backgroundColor: c.bg, color: c.textSoft, border: `1px solid ${c.border}`, borderRadius: "5px", padding: "6px 8px", fontFamily: "inherit", fontSize: "11px" },
  voicePreviewBtn: { flexShrink: 0, padding: "6px 10px", fontSize: "10px", whiteSpace: "nowrap" },
  paramsLockedNote: { fontSize: "10px", color: c.textDim, fontStyle: "italic", marginTop: "4px", paddingTop: "8px", borderTop: `1px solid ${c.border}` },
  compatNote: { fontSize: "10px", color: c.sky, lineHeight: 1.45, marginTop: "10px", padding: "10px", backgroundColor: "rgba(168, 214, 58,0.08)", border: `1px solid rgba(200, 247, 81,0.25)`, borderRadius: r.sm },
  creditBalanceRow: { display: "flex", alignItems: "baseline", gap: "8px", marginBottom: "8px" },
  creditBalanceNumber: { fontSize: "22px", fontWeight: "800", fontFamily: f.sans, color: c.text },
  creditBalanceSub: { fontSize: "10px", color: c.textDim },
  creditBarTrack: { width: "100%", height: "6px", borderRadius: "3px", backgroundColor: c.bgElevated, overflow: "hidden", marginBottom: "8px" },
  creditBarFill: { height: "100%", borderRadius: "3px", transition: "width 0.5s cubic-bezier(0.4,0,0.2,1), background-color 0.3s cubic-bezier(0.4,0,0.2,1)" },
  creditMeta: { display: "flex", flexDirection: "column", gap: "2px", fontSize: "10px", color: c.textDim, marginBottom: "10px" },
  ledgerErrorNote: { fontSize: "10px", color: c.rose, lineHeight: "1.5", marginBottom: "10px" },
  topUpButton: { backgroundColor: c.bgElevated, color: c.textMuted, border: `1px dashed ${c.borderLight}`, padding: "8px 12px", borderRadius: r.sm, fontSize: "11px", fontWeight: "600", cursor: "pointer", fontFamily: "inherit" },
  modalSubtitle: { fontSize: "11px", color: c.textMuted, margin: "0 0 14px" },
  checkoutContactBlock: { marginBottom: "14px" },
  checkoutContactTitle: { fontSize: "11px", fontWeight: "700", color: c.textSoft, marginBottom: "4px" },
  checkoutContactHint: { fontSize: "10px", color: c.textDim, margin: "0 0 8px", lineHeight: 1.45 },
  checkoutInput: {
    width: "100%",
    boxSizing: "border-box",
    backgroundColor: c.bg,
    color: c.textSoft,
    border: `1px solid ${c.border}`,
    borderRadius: r.sm,
    padding: "8px 10px",
    fontFamily: "inherit",
    fontSize: "11px",
    marginBottom: "6px",
  },
  checkoutContactError: { fontSize: "10px", color: c.rose, marginTop: "2px" },
  creditCardGrid: {
    display: "grid",
    gridTemplateColumns: "repeat(2, minmax(0, 1fr))",
    gap: "10px",
    alignItems: "stretch",
    width: "100%",
  },
  creditCard: {
    position: "relative",
    backgroundColor: c.bg,
    border: `1px solid ${c.border}`,
    borderRadius: "10px",
    padding: "16px 10px 12px",
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    textAlign: "center",
    gap: "4px",
    minWidth: 0,
    height: "100%",
    boxSizing: "border-box",
  },
  creditCardPopular: { border: `1px solid ${c.primary}`, boxShadow: "0 0 0 1px rgba(200, 247, 81,0.2)" },
  creditCardSelected: { border: `1px solid ${c.emerald || "#7cf5c8"}`, boxShadow: "0 0 0 1px rgba(124, 245, 200,0.28)" },
  popularBadge: { position: "absolute", top: "-9px", left: "50%", transform: "translateX(-50%)", backgroundImage: g.primary, color: "#0a0b0e", fontSize: "8px", fontWeight: "700", padding: "2px 8px", borderRadius: r.full, letterSpacing: "0.04em", whiteSpace: "nowrap" },
  creditCardIcon: { width: "28px", height: "28px", borderRadius: "50%", backgroundColor: c.surface, display: "flex", alignItems: "center", justifyContent: "center", fontSize: "11px", color: c.textDim, marginBottom: "2px", flexShrink: 0 },
  creditCardIconPopular: { backgroundImage: g.primary, color: "#0a0b0e" },
  creditCardAmount: { fontSize: "14px", fontWeight: "800", fontFamily: f.sans, color: c.text, lineHeight: 1.2 },
  creditCardLabel: {
    fontSize: "9px",
    color: c.textMuted,
    lineHeight: 1.3,
    minHeight: "24px",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
  },
  creditCardPrice: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    gap: "2px",
    margin: "4px 0 8px",
    width: "100%",
    minHeight: "34px",
  },
  creditCardPriceMain: {
    fontSize: "11px",
    fontWeight: "700",
    color: c.textSoft,
    lineHeight: 1.2,
    wordBreak: "break-word",
  },
  creditCardPriceSub: {
    fontSize: "9px",
    color: c.textDim,
    lineHeight: 1.2,
  },
  creditCardBuyBtn: {
    width: "100%",
    marginTop: "auto",
    backgroundColor: "transparent",
    color: c.textSoft,
    border: `1px solid ${c.border}`,
    padding: "7px 8px",
    borderRadius: r.full,
    fontSize: "11px",
    fontWeight: "600",
    cursor: "pointer",
    fontFamily: "inherit",
    minHeight: "32px",
    lineHeight: 1.2,
  },
  creditCardBuyBtnPopular: { backgroundColor: c.text, color: c.bg, border: `1px solid ${c.text}` },
  creditCardBuyBtnSelected: {
    backgroundColor: "rgba(124, 245, 200,0.18)",
    color: "#a8ffe0",
    border: "1px solid rgba(124, 245, 200,0.45)",
  },
  modalNote: { fontSize: "9px", color: c.textDim, fontStyle: "italic", marginTop: "12px", textAlign: "center" },
  sectionCardAlert: { border: `1px solid ${c.rose}`, boxShadow: "0 0 0 3px rgba(255, 122, 89,0.15)" },
  outputCanvas: { flex: 1, minWidth: 0, minHeight: 0, display: "flex", flexDirection: "column", backgroundColor: c.bg, overflow: "hidden" },
  canvasControlBar: { display: "flex", flexWrap: "wrap", justifyContent: "space-between", alignItems: "center", gap: "8px", padding: "8px 14px", borderBottom: `1px solid ${c.border}`, backgroundColor: c.bgElevated, flexShrink: 0 },
  canvasTitleGroup: { display: "flex", flexDirection: "column", gap: "1px", flex: "1 1 180px" },
  canvasTitle: { fontSize: "0.875rem", fontWeight: "700", fontFamily: fd, color: c.text, margin: 0, letterSpacing: "-0.02em" },
  canvasSubtitle: { fontSize: "0.6875rem", color: c.textDim, lineHeight: 1.4 },
  actionRow: { display: "flex", flexWrap: "wrap", gap: "6px", flex: "1 1 240px", justifyContent: "flex-end" },
  actionButton: { border: "1px solid transparent", padding: "7px 12px", borderRadius: r.sm, fontSize: "0.75rem", fontWeight: "600", cursor: "pointer", fontFamily: "inherit", letterSpacing: "-0.01em" },
  startButton: { backgroundImage: g.live, color: "#0a0b0e", boxShadow: "0 4px 14px -6px rgba(124, 245, 200,0.5)" },
  stopButton: { backgroundImage: g.stop, color: "#0a0b0e", boxShadow: "0 4px 14px -6px rgba(255, 122, 89,0.5)" },
  popOutButton: { backgroundColor: c.bgElevated, color: c.textMuted, border: `1px solid ${c.border}` },
  canvasViewportContainer: { flex: 1, minHeight: 0, display: "flex", alignItems: "flex-start", justifyContent: "center", padding: "10px 16px 12px", overflow: "auto" },
  outputColumn: { display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "flex-start", gap: "10px", width: "100%", maxWidth: "100%", minHeight: "min-content" },
  timerBadgeRow: { display: "flex", gap: "8px", flexWrap: "wrap", justifyContent: "center" },
  timerBadgeOutside: { backgroundColor: c.surface, border: `1px solid ${c.border}`, borderRadius: r.sm, padding: "4px 12px", fontSize: "11px", fontWeight: "700", color: c.primary, letterSpacing: "0.08em" },
  fixedOutputContainer: { backgroundColor: "#000", borderRadius: r.md, border: `1px solid ${c.border}`, position: "relative", overflow: "hidden", boxShadow: `0 24px 48px -20px rgba(0,0,0,0.8), 0 0 0 1px rgba(200, 247, 81,0.08)` },
  outputVideo: {
    width: "100%",
    height: "100%",
    objectFit: "contain",
    backgroundColor: "#000",
  },
  fittedImage: { width: "100%", height: "100%", objectFit: "contain" },
  canvasOverlay: { position: "absolute", top: 0, left: 0, right: 0, bottom: 0, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", backgroundColor: "rgba(7, 8, 11, 0.94)" },
  overlayPingWrap: { position: "relative", width: "24px", height: "24px", marginBottom: "16px", display: "flex", alignItems: "center", justifyContent: "center" },
  overlayRadarPing: { position: "absolute", width: "24px", height: "24px", borderRadius: "50%", border: `2px solid ${c.rose}`, animation: "radarPing 1.8s cubic-bezier(0.2,0.6,0.4,1) infinite" },
  overlayPingDot: { position: "absolute", width: "7px", height: "7px", borderRadius: "50%", backgroundColor: c.rose, boxShadow: "0 0 8px 1px rgba(255, 122, 89,0.7)" },
  overlayText: { fontSize: "0.9375rem", fontWeight: "600", fontFamily: fd, color: c.textMuted, marginBottom: "4px" },
  overlaySubtext: { fontSize: "0.8125rem", color: c.textDim, lineHeight: 1.55, textAlign: "center", maxWidth: "320px", padding: "0 16px" },
};










