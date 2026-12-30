// Presentation metadata for the pre-connect Calling Apps workspace.
// Brand colors and dark surfaces mirror each platform's real desktop/mobile dark theme
// so pre-connect previews feel like authentic workspaces rather than generic cards.

const APP_META = {
  "org.telegram.messenger": {
    brand: "#3390ec",
    brandSoft: "rgba(51, 144, 236, 0.14)",
    surfaceBg: "#0e1621",
    panelBg: "#17212b",
    elevatedBg: "#182533",
    bubbleOut: "#2b5278",
    headerTitle: "Telegram",
    capabilityLabel: "Native workspace",
    capabilityKind: "native",
    hubTagline: "Sync chats and place native P2P calls inside InspireTech — no links.",
    nativeSupported: true,
    note: "Sign in once with Telegram. Your contacts, messages and native video calls run directly inside InspireTech with your transformed camera feed.",
  },
  "com.whatsapp": {
    brand: "#25d366",
    brandSoft: "rgba(37, 211, 102, 0.13)",
    surfaceBg: "#0b141a",
    panelBg: "#111b21",
    elevatedBg: "#1f2c34",
    bubbleOut: "#005c4b",
    headerTitle: "WhatsApp",
    capabilityLabel: "Native workspace",
    capabilityKind: "native",
    hubTagline: "Link WhatsApp with QR or phone code — real chats and native video calls in-app.",
    nativeSupported: true,
    note: "WhatsApp runs natively inside InspireTech via WhatsApp Web multi-device pairing (unofficial client).",
  },
  "org.thoughtcrime.securesms": {
    brand: "#3a76f0",
    brandSoft: "rgba(58, 118, 240, 0.14)",
    surfaceBg: "#16181b",
    panelBg: "#1f2226",
    elevatedBg: "#2b2f36",
    bubbleOut: "#2c6bed",
    headerTitle: "Signal",
    capabilityLabel: "Native chats",
    capabilityKind: "native-chats",
    hubTagline: "Link via official Signal QR — real E2EE chats inside InspireTech.",
    nativeSupported: true,
    note: "Signal links as an official Linked Device for native E2EE text messaging. Calls open in the Signal app.",
  },
  "us.zoom.videomeetings": {
    brand: "#2d8cff",
    brandSoft: "rgba(45, 140, 255, 0.14)",
    surfaceBg: "#0e1320",
    panelBg: "#171b28",
    elevatedBg: "#222a3f",
    bubbleOut: "#2d8cff",
    headerTitle: "Zoom",
    capabilityLabel: "Official Zoom SDK",
    capabilityKind: "sdk",
    hubTagline: "Join native Zoom meetings or run a custom character video session via Zoom SDK.",
    nativeSupported: false,
    note: "Uses official Zoom Meeting SDK and Video SDK (custom video processor) with server-side JWT signatures.",
  },
  "com.beint.zangi": {
    brand: "#3276f5",
    brandSoft: "rgba(50, 118, 245, 0.14)",
    surfaceBg: "#111621",
    panelBg: "#19202e",
    elevatedBg: "#232c3f",
    bubbleOut: "#2f6df2",
    headerTitle: "Zangi",
    capabilityLabel: "Mobile app workspace",
    capabilityKind: "zangi",
    hubTagline: "Open Zangi directly (no links) with Private Number copy, or share a private room.",
    nativeSupported: false,
    note: "Zangi is mobile-only with one account per device — we launch the official app directly without links.",
  },
  "com.facebook.orca": {
    brand: "#0084ff",
    brandSoft: "rgba(0, 132, 255, 0.14)",
    surfaceBg: "#18191a",
    panelBg: "#242526",
    elevatedBg: "#3a3b3c",
    bubbleOut: "#0084ff",
    headerTitle: "Messenger",
    capabilityLabel: "Native workspace",
    capabilityKind: "native",
    hubTagline: "Sign in to messenger.com — real chats and native video calls with your character.",
    nativeSupported: true,
    note: "Runs Meta's official messenger.com in an isolated browser session with your character camera feed.",
  },
  "com.viber.voip": {
    brand: "#8b72f6",
    brandSoft: "rgba(139, 114, 246, 0.15)",
    surfaceBg: "#171221",
    panelBg: "#221a30",
    elevatedBg: "#2e2340",
    bubbleOut: "#5d4b9b",
    headerTitle: "Viber",
    capabilityLabel: "Native app handoff",
    capabilityKind: "external",
    hubTagline: "Open Viber directly on your contact or share a live room link.",
    nativeSupported: false,
    note: "Viber's Bot API covers messaging only — not video calls. Direct mode opens the Viber app on your contact directly.",
  },
};

const DEFAULT_META = {
  brand: "#8b5cf6",
  brandSoft: "rgba(139, 92, 246, 0.14)",
  surfaceBg: "#10131a",
  panelBg: "#171b24",
  elevatedBg: "#222836",
  bubbleOut: "#7c5cfc",
  headerTitle: "Calling app",
  capabilityLabel: "External app",
  capabilityKind: "external",
  hubTagline: "Open the native app on your contact, or use a private room session.",
  nativeSupported: false,
  note: "This app doesn't expose a public video-call API to third parties. Direct mode hands off to the official app on your contact.",
};

export function getCallWorkspaceMeta(appOrPackage) {
  const pkg = typeof appOrPackage === "string" ? appOrPackage : appOrPackage?.packageName;
  return APP_META[pkg] || { ...DEFAULT_META, headerTitle: appOrPackage?.label || "Calling app" };
}

// Clearly-labelled mock rows rendered dimmed behind the locked pre-connect preview —
// purely to preview what the real workspace looks like after sign-in.
export const TELEGRAM_PREVIEW_CHATS = [
  { name: "Studio team", message: "Sending you the new reference look…", time: "14:20", unread: 2, color: "#7c5cfc" },
  { name: "Saved Messages", message: "Reference portrait_v2.png", time: "12:45", color: "#3390ec" },
  { name: "Alex Morgan", message: "Call me when you're live ✨", time: "Tue", unread: 1, color: "#2eab67" },
  { name: "Creative Group", message: "Renders look super realistic today", time: "Mon", color: "#e17076" },
];
