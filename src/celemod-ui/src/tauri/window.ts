import { invokeCommand } from "./commands";

export type DesktopPlatform = "windows" | "macos" | "linux" | "android";
export type WindowRgba = [number, number, number, number];

const THEME_CANVAS_RGB: Record<string, readonly [number, number, number]> = {
  vanilla: [19, 19, 19],
  fluent: [32, 32, 32],
  "material-you": [20, 18, 24],
};

export function resolveWebviewBackgroundColor(
  themeId: string,
  options: { splashCovering: boolean; enableAcrylic: boolean },
): WindowRgba {
  if (!options.splashCovering && options.enableAcrylic) {
    return [0, 0, 0, 0];
  }
  const [r, g, b] = THEME_CANVAS_RGB[themeId] ?? THEME_CANVAS_RGB.vanilla;
  return [r, g, b, 255];
}

let mainWindowRevealScheduled = false;

declare global {
  interface Window {
    __CELEMOD_BOOT_REVEAL_TIMER__?: number;
  }
}

export function revealMainWindowOnce(
  backgroundColor: WindowRgba,
  preloadImageSrc?: string,
) {
  if (window.__CELEMOD_BOOT_REVEAL_TIMER__) {
    window.clearTimeout(window.__CELEMOD_BOOT_REVEAL_TIMER__);
    delete window.__CELEMOD_BOOT_REVEAL_TIMER__;
  }
  if (mainWindowRevealScheduled || !("__TAURI_INTERNALS__" in window)) return;
  mainWindowRevealScheduled = true;

  let revealed = false;
  let raf1 = 0;
  let raf2 = 0;
  const reveal = () => {
    if (revealed) return;
    revealed = true;
    window.clearTimeout(fallbackTimer);
    if (raf1) window.cancelAnimationFrame(raf1);
    if (raf2) window.cancelAnimationFrame(raf2);
    void invokeCommand("show_main_window", { backgroundColor }).catch(
      console.error,
    );
  };

  // Hidden WebView2 windows may throttle rAF, so bound the wait with a short
  // timer while still letting normal runs wait two frames for layout + paint.
  const fallbackTimer = window.setTimeout(reveal, 120);
  const scheduleFrames = () => {
    if (revealed) return;
    raf1 = window.requestAnimationFrame(() => {
      if (revealed) return;
      raf2 = window.requestAnimationFrame(reveal);
    });
  };

  if (preloadImageSrc) {
    const img = new Image();
    img.src = preloadImageSrc;
    if (typeof img.decode === "function") {
      void img.decode().catch(() => {}).finally(scheduleFrames);
      return;
    }
  }
  scheduleFrames();
}

export function detectDesktopPlatform(): DesktopPlatform {
  if (/android/i.test(navigator.userAgent)) return "android";
  const navigatorWithUserAgentData = navigator as Navigator & {
    userAgentData?: { platform?: string };
  };
  const platform =
    navigatorWithUserAgentData.userAgentData?.platform ??
    navigator.platform ??
    navigator.userAgent;
  if (/win/i.test(platform)) return "windows";
  if (/mac|iphone|ipad|ipod/i.test(platform)) return "macos";
  return "linux";
}

/**
 * Mobile layout is a property of the platform, not of the window width.
 *
 * The interface scale is applied with WebView zoom (`setZoom`), which shrinks
 * the CSS viewport: a 1100px window at 150% reports `innerWidth === 733`, so a
 * `(max-width: 760px)` check switched desktop users to the Android layout
 * (sidebar hidden, bottom navigation shown). Desktop windows also cannot get
 * narrower than `minWidth` (800px), so the width check only ever fired because
 * of that zoom.
 */
export function isMobileLayout(): boolean {
  return detectDesktopPlatform() === "android";
}

export function initializeWindowChrome() {
  const platform = detectDesktopPlatform();
  document.documentElement.dataset.platform = platform;
  document.documentElement.toggleAttribute(
    "data-mobile-layout",
    isMobileLayout(),
  );
}
