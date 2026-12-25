(() => {
  const themeCanvasRgb = {
    vanilla: [19, 19, 19],
    fluent: [32, 32, 32],
    "material-you": [20, 18, 24],
  };
  const themeLightCanvasRgb = {
    vanilla: [244, 242, 248],
    fluent: [243, 243, 243],
    "material-you": [254, 247, 255],
  };

  let theme = "vanilla";
  let scheme = "dark";
  try {
    const raw = window.localStorage.getItem("celemod-preferences");
    if (raw) {
      const state = JSON.parse(raw)?.state;
      const persisted = state?.theme;
      if (persisted in themeCanvasRgb) {
        theme = persisted;
        document.documentElement.setAttribute("data-theme", persisted);
      }
      const persistedScheme = state?.themeScheme;
      if (persistedScheme === "light") scheme = "light";
      else if (persistedScheme === "system") {
        const prefersLight =
          typeof window.matchMedia === "function" &&
          window.matchMedia("(prefers-color-scheme: light)").matches;
        scheme = prefersLight ? "light" : "dark";
      }
    }
  } catch {
    // Ignore storage access errors and keep the default Vanilla canvas.
  }
  document.documentElement.setAttribute("data-scheme", scheme);

  window.__CELEMOD_BOOT_SPIN_START__ = performance.now();

  const tauri = window.__TAURI_INTERNALS__;
  if (!tauri || typeof tauri.invoke !== "function") return;

  const palette =
    scheme === "light" ? themeLightCanvasRgb : themeCanvasRgb;
  const [r, g, b] = palette[theme] ?? palette.vanilla;
  const backgroundColor = [r, g, b, 255];
  let revealed = false;
  let observer = null;
  let safetyTimer = 0;

  const showNow = () => {
    if (revealed) return;
    revealed = true;
    if (observer) {
      observer.disconnect();
      observer = null;
    }
    if (safetyTimer) {
      window.clearTimeout(safetyTimer);
      safetyTimer = 0;
    }
    void tauri
      .invoke("show_main_window", { backgroundColor })
      .catch(() => {});
  };

  // Reveal as soon as the inline boot strawberry is decoded and ready to paint,
  // without waiting for the main JS bundle or DOMContentLoaded. Bound rAF with
  // a short timeout because hidden WebView2 windows may throttle rAF ticks.
  const scheduleRevealAfterDecode = (img) => {
    window.__CELEMOD_BOOT_SPIN_START__ = performance.now();
    const afterDecode = () => {
      if (revealed) return;
      const frameCap = window.setTimeout(showNow, 24);
      window.requestAnimationFrame(() => {
        window.clearTimeout(frameCap);
        showNow();
      });
    };
    if (img && typeof img.decode === "function") {
      void img.decode().catch(() => {}).finally(afterDecode);
    } else {
      afterDecode();
    }
  };

  const tryFindBootLogo = () => {
    const img = document.querySelector(".boot-splash-strawberry");
    if (!img) return false;
    if (observer) {
      observer.disconnect();
      observer = null;
    }
    scheduleRevealAfterDecode(img);
    return true;
  };

  if (!tryFindBootLogo()) {
    observer = new MutationObserver(() => {
      tryFindBootLogo();
    });
    observer.observe(document.documentElement, {
      childList: true,
      subtree: true,
    });
    safetyTimer = window.setTimeout(showNow, 150);
  }
})();
