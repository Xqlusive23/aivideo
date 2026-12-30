import { CallApps } from "./callAppsPlugin.js";
import whatsappIcon from "./assets/apps/whatsapp.png";
import telegramIcon from "./assets/apps/telegram.png";
import zangiIcon from "./assets/apps/zangi.jpg";
import signalIcon from "./assets/apps/signal.png";
import viberIcon from "./assets/apps/viber.jpg";
import messengerIcon from "./assets/apps/messenger.png";
import zoomIcon from "./assets/apps/zoom.png";
import meetIcon from "./assets/apps/meet.png";
import teamsIcon from "./assets/apps/teams.png";
import discordIcon from "./assets/apps/discord.png";
import instagramIcon from "./assets/apps/instagram.png";
import messagesIcon from "./assets/apps/messages.png";

export const PREFERRED_APPS_KEY = "itcPreferredCallApps";

export const KNOWN_CALL_APPS = [
  { packageName: "com.whatsapp", label: "WhatsApp", category: "calling", webUrl: "https://wa.me/" },
  { packageName: "org.telegram.messenger", label: "Telegram", category: "calling", webUrl: "https://t.me/share/url" },
  { packageName: "org.thoughtcrime.securesms", label: "Signal", category: "calling", webUrl: "https://signal.org/" },
  { packageName: "com.beint.zangi", label: "Zangi", category: "calling", webUrl: "https://zangi.com/" },
  { packageName: "com.facebook.orca", label: "Messenger", category: "calling", webUrl: "https://www.messenger.com/" },
  { packageName: "com.viber.voip", label: "Viber", category: "calling", webUrl: "viber://forward" },
  { packageName: "us.zoom.videomeetings", label: "Zoom", category: "calling", webUrl: "https://zoom.us/" },
  { packageName: "com.google.android.apps.tachyon", label: "Google Meet", category: "calling", webUrl: "https://meet.google.com/" },
  { packageName: "com.microsoft.teams", label: "Teams", category: "calling", webUrl: "https://teams.microsoft.com/" },
  { packageName: "com.discord", label: "Discord", category: "calling", webUrl: "https://discord.com/" },
  { packageName: "com.instagram.android", label: "Instagram", category: "chat", webUrl: "https://www.instagram.com/" },
  { packageName: "com.google.android.apps.messaging", label: "Messages", category: "chat", webUrl: "sms:" },
];

export const MOBILE_CALL_APP_PACKAGES = [
  "com.whatsapp",
  "org.telegram.messenger",
  "org.thoughtcrime.securesms",
  "us.zoom.videomeetings",
  "com.beint.zangi",
  "com.facebook.orca",
  "com.viber.voip",
];

const CALL_APP_ICON_SRC = {
  "com.whatsapp": whatsappIcon,
  "org.telegram.messenger": telegramIcon,
  "org.thoughtcrime.securesms": signalIcon,
  "com.beint.zangi": zangiIcon,
  "com.facebook.orca": messengerIcon,
  "com.viber.voip": viberIcon,
  "us.zoom.videomeetings": zoomIcon,
  "com.google.android.apps.tachyon": meetIcon,
  "com.google.android.apps.meetings": meetIcon,
  "com.microsoft.teams": teamsIcon,
  "com.discord": discordIcon,
  "com.instagram.android": instagramIcon,
  "com.google.android.apps.messaging": messagesIcon,
};

const CALL_APP_ICON_ALIASES = {
  "com.whatsapp.w4b": "com.whatsapp",
  "org.telegram.messenger.web": "org.telegram.messenger",
  "org.telegram.plus": "org.telegram.messenger",
  "com.facebook.mlite": "com.facebook.orca",
};

export function getCallAppIconSrc(packageName) {
  if (!packageName) return "";
  const key = CALL_APP_ICON_ALIASES[packageName] || packageName;
  return CALL_APP_ICON_SRC[key] || "";
}

export function preloadCallAppIcons() {
  if (typeof document === "undefined") return;
  const sources = new Set(MOBILE_CALL_APP_PACKAGES.map((pkg) => getCallAppIconSrc(pkg)).filter(Boolean));
  for (const src of sources) {
    if (document.querySelector(`link[data-itc-app-preload="${src}"]`)) continue;
    const link = document.createElement("link");
    link.rel = "preload";
    link.as = "image";
    link.href = src;
    link.setAttribute("data-itc-app-preload", src);
    document.head.appendChild(link);
  }
}

export function isNativeAndroid() {
  return Boolean(
    typeof window !== "undefined" &&
      window.Capacitor?.isNativePlatform?.() &&
      window.Capacitor.getPlatform() === "android"
  );
}

function getPlugin() {
  return isNativeAndroid() ? CallApps : null;
}

export function getPreferredApps() {
  try {
    const raw = typeof localStorage !== "undefined" && localStorage.getItem(PREFERRED_APPS_KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    if (Array.isArray(parsed)) return parsed.filter((entry) => typeof entry === "string");
  } catch {
    /* ignore invalid stored value */
  }
  return ["com.whatsapp", "org.telegram.messenger", "com.beint.zangi"];
}

export function savePreferredApps(packageNames) {
  const clean = Array.from(new Set((packageNames || []).filter(Boolean))).slice(0, 6);
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(PREFERRED_APPS_KEY, JSON.stringify(clean));
    }
  } catch {
    /* storage unavailable */
  }
  return clean;
}

export async function pickContact() {
  const plugin = getPlugin();
  if (plugin?.pickContact) {
    try {
      const result = await plugin.pickContact();
      if (result?.name || result?.phone) {
        return { name: result.name || "", phone: result.phone || "" };
      }
    } catch {
      /* fall through to manual entry */
    }
  }
  return null;
}

export async function getCallingApps() {
  const plugin = getPlugin();
  if (plugin?.getCallingApps) {
    try {
      const result = await plugin.getCallingApps();
      if (Array.isArray(result?.apps) && result.apps.length) return result.apps;
    } catch {
      /* fall through to web list */
    }
  }
  return KNOWN_CALL_APPS.map((app) => ({ ...app, icon: null, installed: true, canShareText: true }));
}

export async function openWithApp({ packageName, mode = "share", url = "", text = "", phone = "" }) {
  const plugin = getPlugin();
  if (plugin?.openWithApp) {
    try {
      const res = await plugin.openWithApp({ packageName, mode, url, text, phone });
      if (mode === "open" && res?.launched === false && !res?.error) {
        return { launched: false, error: "App is not installed on this device." };
      }
      return res;
    } catch (err) {
      return { launched: false, error: err?.message || String(err) };
    }
  }

  if (mode === "open") {
    const known = KNOWN_CALL_APPS.find((a) => a.packageName === packageName);
    const targetUrl = known?.webUrl && /^https?:/i.test(known.webUrl) ? known.webUrl : "";
    if (targetUrl && typeof window !== "undefined") {
      window.open(targetUrl, "_blank", "noopener,noreferrer");
      return { launched: true };
    }
    return { launched: false, error: "Direct app launch is available in the InspireTech Android app." };
  }

  if (packageName === "org.thoughtcrime.securesms") {
    if (typeof navigator !== "undefined" && navigator.share) {
      try {
        await navigator.share({ title: "InspireTech live call", text: text || url });
        return { launched: true };
      } catch (err) {
        if (err?.name === "AbortError") return { launched: false };
      }
    }
    await copyText(text || url);
    return { launched: false, error: "Link copied. Open Signal and paste it into your chat." };
  }

  const encodedText = encodeURIComponent(text);
  const encodedUrl = encodeURIComponent(url);
  let target = "";
  if (packageName === "com.whatsapp") {
    target = phone
      ? `https://wa.me/${encodeURIComponent(phone.replace(/\D/g, ""))}?text=${encodedText}`
      : `https://wa.me/?text=${encodedText}`;
  } else if (packageName === "org.telegram.messenger") {
    target = `https://t.me/share/url?url=${encodedUrl}&text=${encodedText}`;
  } else if (packageName === "com.beint.zangi") {
    // Zangi uses Private Numbers (not SMS phone numbers) and has no public web chat
    // client — never fall back to sms:. Open the official site directly on web.
    if (text) await copyText(text);
    target = "https://zangi.com/";
  } else if (packageName === "com.viber.voip") {
    target = `viber://forward?text=${encodedText}`;
  } else if (packageName === "com.google.android.apps.messaging") {
    target = `sms:${phone ? encodeURIComponent(phone) : ""}?body=${encodedText}`;
  } else if (packageName === "com.facebook.orca") {
    target = `https://www.facebook.com/dialog/send?link=${encodedUrl}&app_id=1502422772744166&redirect_uri=${encodedUrl}`;
  } else if (mode === "dial") {
    target = `tel:${encodeURIComponent(phone || "")}`;
  }

  if (target && typeof window !== "undefined") {
    window.open(target, "_blank", "noopener,noreferrer");
    return { launched: true };
  }
  if (typeof navigator !== "undefined" && navigator.share) {
    try {
      await navigator.share({ title: "InspireTech live call", text, url });
      return { launched: true };
    } catch {
      return { launched: false };
    }
  }
  return { launched: false, error: "Open a calling app and paste the link manually." };
}

export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    try {
      const input = document.createElement("textarea");
      input.value = text;
      input.style.position = "fixed";
      input.style.opacity = "0";
      document.body.appendChild(input);
      input.select();
      const ok = document.execCommand("copy");
      document.body.removeChild(input);
      return ok;
    } catch {
      return false;
    }
  }
}
