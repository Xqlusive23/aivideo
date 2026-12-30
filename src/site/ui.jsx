import React, { useEffect, useRef, useState } from "react";
import {
  ANDROID_DOWNLOAD_URL,
  WINDOWS_DOWNLOAD_URL,
  WINDOWS_DOWNLOAD_FALLBACK,
} from "../siteConfig";

const BASE = import.meta.env.BASE_URL || "/";

export function useIsMobileDevice() {
  const detect = () =>
    typeof window !== "undefined" &&
    (/iPhone|iPad|iPod|Android|Mobile/i.test(navigator.userAgent) ||
      window.matchMedia("(max-width: 900px)").matches);

  const [isMobileDevice, setIsMobileDevice] = useState(detect);

  useEffect(() => {
    if (typeof window === "undefined") return undefined;
    const mediaQuery = window.matchMedia("(max-width: 900px)");
    const sync = () => setIsMobileDevice(detect());
    sync();
    mediaQuery.addEventListener("change", sync);
    return () => mediaQuery.removeEventListener("change", sync);
  }, []);

  return isMobileDevice;
}

export function WindowsIcon() {
  return (
    <svg className="itc-windows-icon" viewBox="0 0 24 24" aria-hidden="true">
      <path
        fill="currentColor"
        d="M3 5.5 10.5 4.2v7.1H3V5.5zm0 8.4h7.5v7.3L3 19.5v-5.6zm9-9.3L21 3.1v8.6h-9V4.6zm0 9.3h9v8.6l-9-1.4v-7.2z"
      />
    </svg>
  );
}

export function AndroidIcon() {
  return (
    <svg className="itc-windows-icon" viewBox="0 0 24 24" aria-hidden="true">
      <path
        fill="currentColor"
        d="M17.6 9.1c-.1-.1-1.9-.3-3.7.4-.2.1-.4.2-.6.2L11.8 8c-1.4-.8-2.8-.9-3.4-.8-1.4.2-2.4 1.1-2.9 2.2-1.9 3.2-.5 8 1.4 10.6.9 1.2 1.8 2.4 3.1 2.4 1.2 0 1.7-.8 3.2-.8s1.9.8 3.2.8c1.4 0 2.2-1.2 3.1-2.4.7-1 1-1.9 1.2-2.3-2.5-1-2.9-4.3-.4-5.5-.7-1.1-2-1.7-3.1-1.9zM13.9 4.8c.7-.8 1.1-2 1-3.1-1 .1-2.2.7-2.9 1.5-.6.7-1.1 1.9-1 3 1.1.1 2.2-.6 2.9-1.4z"
      />
    </svg>
  );
}

export function AndroidDownloadButton({
  className = "site-btn site-btn--ghost",
  label = "Download for Android",
}) {
  return (
    <a href={ANDROID_DOWNLOAD_URL} className={className} download="InspireTech.apk">
      <AndroidIcon />
      <span>{label}</span>
    </a>
  );
}

export function WindowsDownloadButton({
  className = "site-btn site-btn--ghost",
  disabled = false,
  label,
}) {
  const [downloadUrl, setDownloadUrl] = useState(WINDOWS_DOWNLOAD_URL);
  const [releaseLabel, setReleaseLabel] = useState("");

  useEffect(() => {
    if (disabled) return undefined;
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch("https://api.github.com/repos/Xqlusive23/aivideo/releases/latest", {
          headers: { Accept: "application/vnd.github+json" },
        });
        if (!res.ok) return;
        const data = await res.json();
        const asset =
          data.assets?.find((entry) => /\.exe$/i.test(entry.name) && /setup/i.test(entry.name)) ||
          data.assets?.find((entry) => /\.exe$/i.test(entry.name));
        if (cancelled || !asset?.browser_download_url) return;
        setDownloadUrl(asset.browser_download_url);
        const tag = String(data.tag_name || "").replace(/^v/i, "");
        if (tag) setReleaseLabel(`v${tag}`);
      } catch {
        if (!cancelled) setDownloadUrl(WINDOWS_DOWNLOAD_FALLBACK);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [disabled]);

  if (disabled) {
    return (
      <span
        className={`${className} itc-btn-disabled`}
        aria-disabled="true"
        title="The Windows desktop app is for PC only. Use Open studio in your mobile browser."
      >
        <WindowsIcon />
        <span>Windows app — desktop only</span>
      </span>
    );
  }

  const text =
    label || (releaseLabel ? `Download ${releaseLabel}` : "Download for Windows");

  return (
    <a href={downloadUrl} className={className} download>
      <WindowsIcon />
      <span>{text}</span>
    </a>
  );
}

export function Reveal({ children, className = "", delay = 0, as: Tag = "div", ...rest }) {
  const ref = useRef(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    if (typeof IntersectionObserver === "undefined") {
      el.classList.add("is-visible");
      return undefined;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting) {
            el.classList.add("is-visible");
            observer.unobserve(el);
          }
        });
      },
      { threshold: 0.14, rootMargin: "0px 0px -60px 0px" }
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const delayClass = delay ? ` reveal-delay-${delay}` : "";
  return (
    <Tag ref={ref} className={`reveal${delayClass}${className ? ` ${className}` : ""}`} {...rest}>
      {children}
    </Tag>
  );
}

const SHOWCASE_SCENES = [
  {
    image: `${BASE}backgrounds/broadcast-studio.jpg`,
    caption: "Become anyone — live on air.",
    chip: "Face lock · engaged",
  },
  {
    image: `${BASE}backgrounds/executive-ceo-office.jpg`,
    caption: "Walk into the room as the CEO.",
    chip: "Scene swap · active",
  },
  {
    image: `${BASE}backgrounds/sunset-beach.jpg`,
    caption: "Take the call from anywhere.",
    chip: "Virtual cam · streaming",
  },
  {
    image: `${BASE}backgrounds/corporate-meeting.jpg`,
    caption: "Show up as the character you choose.",
    chip: "Reference · matched",
  },
];

export function Showcase() {
  const videoUrl = String(import.meta.env.VITE_HERO_VIDEO_URL || "").trim();
  const [index, setIndex] = useState(0);
  const [loadedCount, setLoadedCount] = useState(1);

  useEffect(() => {
    if (videoUrl) return undefined;
    const timer = window.setInterval(() => {
      setIndex((current) => (current + 1) % SHOWCASE_SCENES.length);
    }, 5000);
    return () => window.clearInterval(timer);
  }, [videoUrl]);

  // Load the remaining scene stills one at a time so the hero paints fast
  // instead of firing ~9MB of background requests up front.
  useEffect(() => {
    if (videoUrl || typeof window === "undefined") return undefined;
    let cancelled = false;
    const preload = (src) =>
      new Promise((resolve) => {
        const img = new window.Image();
        img.onload = resolve;
        img.onerror = resolve;
        img.src = src;
      });
    (async () => {
      for (let i = 1; i < SHOWCASE_SCENES.length; i += 1) {
        // eslint-disable-next-line no-await-in-loop
        await preload(SHOWCASE_SCENES[i].image);
        if (cancelled) return;
        setLoadedCount((count) => Math.max(count, i + 1));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [videoUrl]);

  const scene = SHOWCASE_SCENES[index];

  return (
    <div className="showcase" aria-label="Live transformation preview">
      <div className="showcase-frame">
        <div className="showcase-media">
          {videoUrl ? (
            <video className="showcase-video" autoPlay muted loop playsInline poster={SHOWCASE_SCENES[0].image}>
              <source src={videoUrl} />
            </video>
          ) : (
            SHOWCASE_SCENES.map((entry, i) => (
              <div
                key={entry.image}
                className={`showcase-slide${i === index ? " is-active" : ""}`}
                style={
                  i === index || i < loadedCount
                    ? { backgroundImage: `url(${entry.image})` }
                    : undefined
                }
              />
            ))
          )}
        </div>
        <div className="showcase-tint" />
        <div className="showcase-scan" />

        <div className="showcase-hud">
          <span className="showcase-live">
            <span className="showcase-live-dot" />
            Live
          </span>
          <span className="showcase-hud-meta">
            <span>1080p</span>
            <span>·</span>
            <span>RT EDIT</span>
          </span>
        </div>

        <div className="showcase-reticle" aria-hidden="true">
          <span className="showcase-corner tl" />
          <span className="showcase-corner tr" />
          <span className="showcase-corner bl" />
          <span className="showcase-corner br" />
          <span className="showcase-reticle-label">Face tracked</span>
        </div>

        <span className="showcase-chip showcase-chip--tr">
          <span className="dot" />
          {scene.chip}
        </span>
        <span className="showcase-chip showcase-chip--bl">
          <span className="dot" />
          InspireTech Camera
        </span>

        <div className="showcase-caption">
          <span className="showcase-caption-label">Live preview</span>
          <span className="showcase-caption-text">{scene.caption}</span>
          <div className="showcase-progress">
            <div
              className="showcase-progress-bar"
              key={videoUrl ? "video" : index}
              style={videoUrl ? { animation: "none", transform: "scaleX(1)" } : undefined}
            />
          </div>
        </div>
      </div>
    </div>
  );
}
