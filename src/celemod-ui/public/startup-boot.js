(() => {
  const themeCanvasRgb = {
    vanilla: [19, 19, 19],
    fluent: [32, 32, 32],
    "material-you": [20, 18, 24],
  };

  let theme = "vanilla";
  try {
    const raw = window.localStorage.getItem("celemod-preferences");
    if (raw) {
      const persisted = JSON.parse(raw)?.state?.theme;
      if (persisted in themeCanvasRgb) {
        theme = persisted;
        document.documentElement.setAttribute("data-theme", persisted);
      }
    }
  } catch {
    // Ignore storage access errors and keep the default Vanilla canvas.
  }

  // If the main JS bundle takes longer than expected (e.g. cold dev compile or
  // slow disk), reveal the already-painted opaque boot screen so startup still
  // feels responsive without ever flashing a blank/transparent window.
  const tauri = window.__TAURI_INTERNALS__;
  if (tauri && typeof tauri.invoke === "function") {
    const [r, g, b] = themeCanvasRgb[theme];
    window.__CELEMOD_BOOT_REVEAL_TIMER__ = window.setTimeout(() => {
      void tauri
        .invoke("show_main_window", { backgroundColor: [r, g, b, 255] })
        .catch(() => {});
    }, 450);
  }
})();
