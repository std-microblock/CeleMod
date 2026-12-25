import { useEffect, useLayoutEffect, useState } from "react";
import { useAppStore, useEnableAcrylic } from "../states";
import {
  resolveThemeScheme,
  SYSTEM_LIGHT_QUERY,
  type ThemeScheme,
} from "../themes/scheme";
import { detectDesktopPlatform } from "../tauri/window";
import { getTheme, THEME_REGISTRY, type ThemeId } from "../themes/registry";
import {
  applyAccentTokensToRoot,
  deriveAccentTokens,
  normalizeHexColor,
  probeCssSystemAccentColor,
  resolveSeedAccentColor,
  saveCachedSystemAccentColor,
  type AccentColorMode,
} from "../themes/accent";
import { mountFluentInteractions } from "../styles/themes/fluent/runtime";
import { installMaterialYouInteractions } from "../styles/themes/material-you";
import { rpc } from "../rpc";

export { useEnableAcrylic } from "../states";
export { THEME_REGISTRY, getTheme };
export type { ThemeScheme };

const readSystemPrefersLight = () => {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function")
    return false;
  return window.matchMedia(SYSTEM_LIGHT_QUERY).matches;
};

/** Tracks the OS light/dark appearance while the webview is open. */
const useSystemPrefersLight = () => {
  const [prefersLight, setPrefersLight] = useState(readSystemPrefersLight);
  useEffect(() => {
    if (
      typeof window === "undefined" ||
      typeof window.matchMedia !== "function"
    )
      return;
    const query = window.matchMedia(SYSTEM_LIGHT_QUERY);
    const update = () => setPrefersLight(query.matches);
    update();
    query.addEventListener?.("change", update);
    return () => query.removeEventListener?.("change", update);
  }, []);
  return prefersLight;
};

export const createThemeContext = () => {
  const { enableAcrylic, setEnableAcrylic } = useEnableAcrylic();
  const theme = useAppStore((state) => state.theme);
  const setTheme = useAppStore((state) => state.setTheme);
  const themeScheme = useAppStore((state) => state.themeScheme);
  const setThemeScheme = useAppStore((state) => state.setThemeScheme);
  const systemPrefersLight = useSystemPrefersLight();
  const resolvedScheme = resolveThemeScheme(themeScheme, systemPrefersLight);
  const accentColorMode = useAppStore((state) => state.accentColorMode);
  const setAccentColorMode = useAppStore((state) => state.setAccentColorMode);
  const customAccentColor = useAppStore((state) => state.customAccentColor);
  const setCustomAccentColor = useAppStore(
    (state) => state.setCustomAccentColor,
  );
  const systemAccentColor = useAppStore((state) => state.systemAccentColor);
  const setSystemAccentColor = useAppStore(
    (state) => state.setSystemAccentColor,
  );

  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;

    const applySystemColor = (raw: string | null | undefined) => {
      const normalized =
        normalizeHexColor(raw) ?? probeCssSystemAccentColor() ?? null;
      if (disposed) return;
      saveCachedSystemAccentColor(normalized);
      setSystemAccentColor(normalized);
    };

    void rpc
      .invoke("get_system_accent_color")
      .then((color) => applySystemColor(color))
      .catch(() => applySystemColor(null));

    void rpc
      .listen("celemod://system-accent-changed", (color) => {
        applySystemColor(color);
      })
      .then((dispose) => {
        if (disposed) dispose();
        else unlisten = dispose;
      })
      .catch(() => undefined);

    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  const resolvedAccentColor = resolveSeedAccentColor(
    theme,
    accentColorMode,
    customAccentColor,
    systemAccentColor,
  );

  useLayoutEffect(() => {
    const root = document.documentElement;
    const definition = getTheme(theme);
    root.setAttribute("data-theme", definition.id);
    root.setAttribute("data-scheme", resolvedScheme);
    root.style.setProperty("--theme-id", definition.id);
    root.style.setProperty("--theme-features", definition.features.join(" "));
    // Expose registry metadata under --theme-* without overriding non-accent
    // surface/radius/shadow semantic tokens defined in html[data-theme="..."].
    for (const [name, value] of Object.entries(definition.variables)) {
      root.style.setProperty(`--theme-${name}`, value);
    }

    const accentTokens = deriveAccentTokens(theme, resolvedAccentColor, {
      source: accentColorMode,
      scheme: resolvedScheme,
    });
    applyAccentTokensToRoot(root, accentTokens);
    root.style.setProperty(
      "--theme-primary",
      accentTokens["--color-primary"] ?? resolvedAccentColor,
    );
  }, [theme, resolvedScheme, accentColorMode, resolvedAccentColor]);

  useEffect(() => {
    switch (theme) {
      case "fluent":
        return mountFluentInteractions();
      case "material-you":
        return installMaterialYouInteractions();
      default:
        return undefined;
    }
  }, [theme]);

  useLayoutEffect(() => {
    if (enableAcrylic)
      document.documentElement.setAttribute("window-blurbehind", "enabled");
    else document.body.parentElement?.removeAttribute("window-blurbehind");
  }, [enableAcrylic]);

  useEffect(() => {
    const platform = detectDesktopPlatform();
    if (platform !== "linux") {
      void rpc
        .invoke("set_window_vibrancy", {
          enabled: enableAcrylic,
        })
        .catch(console.error);
    }
  }, [enableAcrylic]);

  return {
    enableAcrylic,
    setEnableAcrylic,
    theme,
    setTheme: (value: ThemeId) => setTheme(value),
    themeScheme,
    setThemeScheme: (value: ThemeScheme) => setThemeScheme(value),
    resolvedScheme,
    themes: THEME_REGISTRY,
    themeDefinition: getTheme(theme),
    accentColorMode,
    setAccentColorMode: (value: AccentColorMode) => setAccentColorMode(value),
    customAccentColor,
    setCustomAccentColor: (value: string) => {
      const normalized = normalizeHexColor(value);
      if (normalized) setCustomAccentColor(normalized);
    },
    systemAccentColor,
    resolvedAccentColor,
  };
};
