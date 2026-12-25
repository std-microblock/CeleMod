import { getTheme, type ThemeId } from "./registry";

export type AccentColorMode = "system" | "custom";

export const DEFAULT_ACCENT_COLOR_MODE: AccentColorMode = "system";
export const DEFAULT_CUSTOM_ACCENT_COLOR = "#a77fdb";
export const SYSTEM_ACCENT_CACHE_KEY = "celemod-system-accent";

export interface AccentPreset {
  id: string;
  labelKey: string;
  hex: string;
}

export const ACCENT_PRESETS: readonly AccentPreset[] = [
  { id: "lavender", labelKey: "紫罗兰", hex: "#a77fdb" },
  { id: "sky", labelKey: "天蓝", hex: "#60cdff" },
  { id: "strawberry", labelKey: "草莓红", hex: "#f06c88" },
  { id: "emerald", labelKey: "翡翠绿", hex: "#4ec990" },
  { id: "amber", labelKey: "琥珀金", hex: "#f0b354" },
  { id: "cobalt", labelKey: "钴蓝", hex: "#5b9bff" },
  { id: "blossom", labelKey: "樱花粉", hex: "#ec8fd0" },
  { id: "coral", labelKey: "珊瑚橘", hex: "#f08a5d" },
] as const;

export interface Rgb {
  r: number;
  g: number;
  b: number;
}

export interface Hsl {
  h: number;
  s: number;
  l: number;
}

const clamp = (value: number, min: number, max: number) =>
  Math.min(max, Math.max(min, value));

export function normalizeHexColor(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim().replace(/^#/, "");
  if (/^[0-9a-fA-F]{3}$/.test(trimmed)) {
    const expanded = trimmed
      .split("")
      .map((ch) => ch + ch)
      .join("")
      .toLowerCase();
    return `#${expanded}`;
  }
  if (/^[0-9a-fA-F]{6}$/.test(trimmed)) {
    return `#${trimmed.toLowerCase()}`;
  }
  return null;
}

export function parseHexRgb(hex: string): Rgb {
  const normalized = normalizeHexColor(hex) ?? DEFAULT_CUSTOM_ACCENT_COLOR;
  return {
    r: Number.parseInt(normalized.slice(1, 3), 16),
    g: Number.parseInt(normalized.slice(3, 5), 16),
    b: Number.parseInt(normalized.slice(5, 7), 16),
  };
}

export function rgbToHex({ r, g, b }: Rgb): string {
  const toByte = (v: number) =>
    clamp(Math.round(v), 0, 255).toString(16).padStart(2, "0");
  return `#${toByte(r)}${toByte(g)}${toByte(b)}`;
}

export function rgbToHsl({ r, g, b }: Rgb): Hsl {
  const rn = clamp(r / 255, 0, 1);
  const gn = clamp(g / 255, 0, 1);
  const bn = clamp(b / 255, 0, 1);
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const delta = max - min;
  const l = (max + min) / 2;

  if (delta === 0) {
    return { h: 0, s: 0, l };
  }
  const s = l > 0.5 ? delta / (2 - max - min) : delta / (max + min);
  let h = 0;
  if (max === rn) {
    h = ((gn - bn) / delta + (gn < bn ? 6 : 0)) * 60;
  } else if (max === gn) {
    h = ((bn - rn) / delta + 2) * 60;
  } else {
    h = ((rn - gn) / delta + 4) * 60;
  }
  return { h: ((h % 360) + 360) % 360, s, l };
}

export function hslToRgb({ h, s, l }: Hsl): Rgb {
  const hue = ((h % 360) + 360) % 360;
  const sat = clamp(s, 0, 1);
  const light = clamp(l, 0, 1);
  if (sat === 0) {
    const gray = Math.round(light * 255);
    return { r: gray, g: gray, b: gray };
  }
  const q = light < 0.5 ? light * (1 + sat) : light + sat - light * sat;
  const p = 2 * light - q;
  const hue2rgb = (t: number) => {
    let x = t;
    if (x < 0) x += 1;
    if (x > 1) x -= 1;
    if (x < 1 / 6) return p + (q - p) * 6 * x;
    if (x < 1 / 2) return q;
    if (x < 2 / 3) return p + (q - p) * (2 / 3 - x) * 6;
    return p;
  };
  const hNorm = hue / 360;
  return {
    r: Math.round(hue2rgb(hNorm + 1 / 3) * 255),
    g: Math.round(hue2rgb(hNorm) * 255),
    b: Math.round(hue2rgb(hNorm - 1 / 3) * 255),
  };
}

export function hslToHex(hsl: Hsl): string {
  return rgbToHex(hslToRgb(hsl));
}

export function relativeLuminance({ r, g, b }: Rgb): number {
  const toLinear = (channel: number) => {
    const s = clamp(channel / 255, 0, 1);
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
}

export function contrastRatio(a: Rgb, b: Rgb): number {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  const lighter = Math.max(la, lb);
  const darker = Math.min(la, lb);
  return (lighter + 0.05) / (darker + 0.05);
}

export function pickContrastInk(
  backgroundHex: string,
  darkInkHex = "#130f1c",
  lightInkHex = "#ffffff",
): string {
  const bg = parseHexRgb(backgroundHex);
  const dark = parseHexRgb(darkInkHex);
  const light = parseHexRgb(lightInkHex);
  return contrastRatio(bg, dark) >= contrastRatio(bg, light)
    ? darkInkHex
    : lightInkHex;
}

/**
 * Ensures an accent color remains clearly legible on CeleMod's dark canvases.
 * System accents (e.g. dark Windows accents or charcoal palettes) get lifted
 * into a comfortable dark-mode tone, while user-selected custom colors are
 * preserved unless nearly indistinguishable from the dark surface.
 */
export function adaptAccentForDarkSurface(
  hex: string,
  source: AccentColorMode,
): string {
  const hsl = rgbToHsl(parseHexRgb(hex));
  if (source === "system") {
    const minLightness = hsl.s < 0.14 ? 0.68 : 0.62;
    const maxLightness = 0.82;
    if (hsl.l < minLightness || hsl.l > maxLightness) {
      return hslToHex({
        h: hsl.h,
        s: hsl.s < 0.14 ? hsl.s : clamp(hsl.s, 0.38, 0.92),
        l: clamp(hsl.l, minLightness, maxLightness),
      });
    }
    return normalizeHexColor(hex) ?? DEFAULT_CUSTOM_ACCENT_COLOR;
  }

  // Custom color: preserve exact color unless virtually black on #131313.
  if (hsl.l < 0.28) {
    return hslToHex({ h: hsl.h, s: hsl.s, l: 0.28 });
  }
  return normalizeHexColor(hex) ?? DEFAULT_CUSTOM_ACCENT_COLOR;
}

export const MANAGED_ACCENT_PROPERTIES = [
  "--primary",
  "--color-primary",
  "--color-on-primary",
  "--color-primary-hover",
  "--color-primary-active",
  "--color-primary-soft",
  "--color-primary-border",
  "--color-primary-text",
  "--focus-ring",
  "--fluent-accent",
  "--fluent-accent-hover",
  "--fluent-accent-pressed",
  "--fluent-accent-fg",
  "--fluent-focus",
  "--fluent-ambient-glow-1",
  "--fluent-ambient-glow-2",
  "--md-primary",
  "--md-on-primary",
  "--md-primary-container",
  "--md-on-primary-container",
  "--md-secondary",
  "--md-on-secondary",
  "--md-secondary-container",
  "--md-on-secondary-container",
  "--md-tertiary",
  "--md-on-tertiary",
  "--md-glow-primary",
  "--md-glow-tertiary",
] as const;

/** Light canvas each theme paints its surfaces on, used for contrast checks. */
export const LIGHT_CANVAS: Record<ThemeId, string> = {
  vanilla: "#f5f3f8",
  fluent: "#f3f3f3",
  "material-you": "#fef7ff",
};

/**
 * Deepens a color until it reaches `targetContrast` against `surfaceHex`.
 * Used on light canvases, where pale system accents (pale yellows, pastel
 * blues) would otherwise wash out against white surfaces.
 */
export function deepenForLightSurface(
  hex: string,
  surfaceHex: string,
  targetContrast: number,
): string {
  const surface = parseHexRgb(surfaceHex);
  const hsl = rgbToHsl(parseHexRgb(hex));
  const sat = hsl.s < 0.14 ? hsl.s : clamp(hsl.s, 0.35, 0.9);
  let candidate = normalizeHexColor(hex) ?? DEFAULT_CUSTOM_ACCENT_COLOR;
  let lightness = hsl.l;
  for (let step = 0; step < 48; step += 1) {
    if (contrastRatio(parseHexRgb(candidate), surface) >= targetContrast) {
      break;
    }
    lightness = Math.max(0.16, lightness - 0.025);
    candidate = hslToHex({ h: hsl.h, s: sat, l: lightness });
    if (lightness <= 0.16) break;
  }
  return candidate;
}

/**
 * Ensures an accent color remains clearly legible on CeleMod's light canvases.
 * System accents get deepened to a readable tone, while user-selected custom
 * colors are preserved unless they are too pale to read on white surfaces.
 */
export function adaptAccentForLightSurface(
  hex: string,
  source: AccentColorMode,
  surfaceHex = LIGHT_CANVAS.vanilla,
): string {
  const normalized = normalizeHexColor(hex) ?? DEFAULT_CUSTOM_ACCENT_COLOR;
  if (source === "system") {
    return deepenForLightSurface(normalized, surfaceHex, 4.2);
  }
  return deepenForLightSurface(normalized, surfaceHex, 2.6);
}

export type AccentScheme = "dark" | "light";

export function resolveSeedAccentColor(
  themeId: ThemeId,
  mode: AccentColorMode,
  customAccentColor: string,
  systemAccentColor: string | null,
): string {
  if (mode === "custom") {
    return (
      normalizeHexColor(customAccentColor) ??
      getTheme(themeId).variables.primary ??
      DEFAULT_CUSTOM_ACCENT_COLOR
    );
  }
  return (
    normalizeHexColor(systemAccentColor) ??
    getTheme(themeId).variables.primary ??
    DEFAULT_CUSTOM_ACCENT_COLOR
  );
}

/**
 * Generates theme-aware accent CSS custom properties from any seed hex color.
 */
export function deriveAccentTokens(
  themeId: ThemeId,
  seedHex: string,
  options: { source?: AccentColorMode; scheme?: AccentScheme } = {},
): Record<string, string> {
  const source = options.source ?? "system";
  const scheme = options.scheme ?? "dark";
  const normalized = normalizeHexColor(seedHex) ?? DEFAULT_CUSTOM_ACCENT_COLOR;
  const seedHsl = rgbToHsl(parseHexRgb(normalized));

  if (themeId === "material-you" && scheme === "light") {
    return deriveLightMaterialYouAccent(seedHsl, normalized, source);
  }

  if (themeId === "material-you") {
    const primarySat = seedHsl.s < 0.1 ? seedHsl.s : clamp(seedHsl.s, 0.45, 0.85);
    const mdPrimary =
      source === "custom" && seedHsl.l >= 0.48 && seedHsl.l <= 0.86
        ? normalized
        : hslToHex({ h: seedHsl.h, s: primarySat, l: 0.8 });
    const mdOnPrimary = pickContrastInk(
      mdPrimary,
      hslToHex({ h: seedHsl.h, s: clamp(primarySat * 0.72, 0, 0.65), l: 0.19 }),
      "#ffffff",
    );
    const mdPrimaryContainer = hslToHex({
      h: seedHsl.h,
      s: clamp(primarySat * 0.62, 0, 0.56),
      l: 0.32,
    });
    const mdOnPrimaryContainer = hslToHex({
      h: seedHsl.h,
      s: clamp(primarySat * 0.85, 0, 0.85),
      l: 0.92,
    });
    const secondarySat = seedHsl.s < 0.1 ? seedHsl.s : clamp(seedHsl.s * 0.34, 0.12, 0.32);
    const mdSecondary = hslToHex({ h: seedHsl.h, s: secondarySat, l: 0.79 });
    const mdOnSecondary = hslToHex({ h: seedHsl.h, s: secondarySat, l: 0.22 });
    const mdSecondaryContainer = hslToHex({
      h: seedHsl.h,
      s: secondarySat,
      l: 0.3,
    });
    const mdOnSecondaryContainer = hslToHex({
      h: seedHsl.h,
      s: secondarySat,
      l: 0.91,
    });
    const tertiaryHue = (seedHsl.h + 55) % 360;
    const tertiarySat = seedHsl.s < 0.1 ? 0.08 : clamp(seedHsl.s * 0.62, 0.28, 0.66);
    const mdTertiary = hslToHex({ h: tertiaryHue, s: tertiarySat, l: 0.82 });
    const mdOnTertiary = hslToHex({ h: tertiaryHue, s: tertiarySat, l: 0.22 });

    const glowPrimaryRgb = hslToRgb({
      h: seedHsl.h,
      s: clamp(primarySat * 0.6, 0, 0.55),
      l: 0.45,
    });
    const glowTertiaryRgb = parseHexRgb(mdTertiary);

    return {
      "--md-primary": mdPrimary,
      "--md-on-primary": mdOnPrimary,
      "--md-primary-container": mdPrimaryContainer,
      "--md-on-primary-container": mdOnPrimaryContainer,
      "--md-secondary": mdSecondary,
      "--md-on-secondary": mdOnSecondary,
      "--md-secondary-container": mdSecondaryContainer,
      "--md-on-secondary-container": mdOnSecondaryContainer,
      "--md-tertiary": mdTertiary,
      "--md-on-tertiary": mdOnTertiary,
      "--md-glow-primary": `rgb(${glowPrimaryRgb.r} ${glowPrimaryRgb.g} ${glowPrimaryRgb.b} / 20%)`,
      "--md-glow-tertiary": `rgb(${glowTertiaryRgb.r} ${glowTertiaryRgb.g} ${glowTertiaryRgb.b} / 9%)`,
      "--primary": mdPrimary,
      "--color-primary": mdPrimary,
      "--color-on-primary": mdOnPrimary,
      "--color-primary-hover": `color-mix(in srgb, ${mdPrimary} 92%, #ffffff)`,
      "--color-primary-active": `color-mix(in srgb, ${mdPrimary} 86%, #000000)`,
      "--color-primary-soft": `color-mix(in srgb, ${mdPrimary} 16%, transparent)`,
      "--color-primary-border": `color-mix(in srgb, ${mdPrimary} 48%, transparent)`,
      "--color-primary-text": mdPrimary,
      "--focus-ring": `color-mix(in srgb, ${mdPrimary} 62%, transparent)`,
    };
  }

  if (scheme === "light") {
    return deriveLightAccent(themeId, normalized, source);
  }

  const adapted = adaptAccentForDarkSurface(normalized, source);
  const adaptedHsl = rgbToHsl(parseHexRgb(adapted));

  if (themeId === "fluent") {
    const hover = hslToHex({
      h: adaptedHsl.h,
      s: adaptedHsl.s,
      l: clamp(adaptedHsl.l + 0.05, 0.25, 0.92),
    });
    const pressed = hslToHex({
      h: adaptedHsl.h,
      s: adaptedHsl.s,
      l: clamp(adaptedHsl.l - 0.08, 0.18, 0.85),
    });
    const darkInk = hslToHex({
      h: adaptedHsl.h,
      s: clamp(adaptedHsl.s * 0.72, 0, 0.72),
      l: 0.11,
    });
    const onAccent = pickContrastInk(adapted, darkInk, "#ffffff");
    const glow1 = hslToRgb({
      h: adaptedHsl.h,
      s: clamp(adaptedHsl.s * 0.45, 0, 0.45),
      l: 0.36,
    });
    const glow2 = hslToRgb({
      h: (adaptedHsl.h + 18) % 360,
      s: clamp(adaptedHsl.s * 0.65, 0, 0.65),
      l: 0.3,
    });
    const textAccent =
      adaptedHsl.l < 0.56
        ? `color-mix(in srgb, ${adapted} 74%, #ffffff)`
        : adapted;

    return {
      "--fluent-accent": adapted,
      "--fluent-accent-hover": hover,
      "--fluent-accent-pressed": pressed,
      "--fluent-accent-fg": onAccent,
      "--fluent-focus": adapted,
      "--fluent-ambient-glow-1": `rgba(${glow1.r}, ${glow1.g}, ${glow1.b}, 0.24)`,
      "--fluent-ambient-glow-2": `rgba(${glow2.r}, ${glow2.g}, ${glow2.b}, 0.18)`,
      "--primary": adapted,
      "--color-primary": adapted,
      "--color-on-primary": onAccent,
      "--color-primary-hover": hover,
      "--color-primary-active": pressed,
      "--color-primary-soft": `color-mix(in srgb, ${adapted} 14%, transparent)`,
      "--color-primary-border": `color-mix(in srgb, ${adapted} 45%, transparent)`,
      "--color-primary-text": textAccent,
      "--focus-ring": adapted,
    };
  }

  // Vanilla theme
  const onPrimary = pickContrastInk(adapted, "#130f1c", "#ffffff");
  return {
    "--primary": adapted,
    "--color-primary": adapted,
    "--color-on-primary": onPrimary,
    "--color-primary-hover": `color-mix(in srgb, ${adapted} 88%, #ffffff)`,
    "--color-primary-active": `color-mix(in srgb, ${adapted} 84%, #000000)`,
    "--color-primary-soft": `color-mix(in srgb, ${adapted} 15%, transparent)`,
    "--color-primary-border": `color-mix(in srgb, ${adapted} 45%, transparent)`,
    "--color-primary-text": `color-mix(in srgb, ${adapted} 68%, var(--color-fg))`,
    "--focus-ring": `color-mix(in srgb, ${adapted} 72%, transparent)`,
  };
}

const deriveLightMaterialYouAccent = (
  seedHsl: Hsl,
  normalized: string,
  source: AccentColorMode,
): Record<string, string> => {
  const primarySat = seedHsl.s < 0.1 ? seedHsl.s : clamp(seedHsl.s, 0.42, 0.82);
  const surface = LIGHT_CANVAS["material-you"];
  const seedContrast = contrastRatio(parseHexRgb(normalized), parseHexRgb(surface));
  const mdPrimary =
    source === "custom" && seedContrast >= 3.5
      ? normalized
      : deepenForLightSurface(normalized, surface, 4.6);
  const mdOnPrimary = pickContrastInk(
    mdPrimary,
    hslToHex({ h: seedHsl.h, s: clamp(primarySat * 0.72, 0, 0.65), l: 0.14 }),
    "#ffffff",
  );
  const mdPrimaryContainer = hslToHex({
    h: seedHsl.h,
    s: clamp(primarySat * 0.72, 0, 0.62),
    l: 0.9,
  });
  const mdOnPrimaryContainer = hslToHex({
    h: seedHsl.h,
    s: clamp(primarySat * 0.85, 0, 0.85),
    l: 0.12,
  });
  const secondarySat =
    seedHsl.s < 0.1 ? seedHsl.s : clamp(seedHsl.s * 0.34, 0.12, 0.32);
  const mdSecondary = hslToHex({ h: seedHsl.h, s: secondarySat, l: 0.4 });
  const mdOnSecondary = pickContrastInk(
    mdSecondary,
    hslToHex({ h: seedHsl.h, s: secondarySat, l: 0.12 }),
    "#ffffff",
  );
  const mdSecondaryContainer = hslToHex({
    h: seedHsl.h,
    s: clamp(secondarySat, 0.08, 0.3),
    l: 0.9,
  });
  const mdOnSecondaryContainer = hslToHex({
    h: seedHsl.h,
    s: secondarySat,
    l: 0.12,
  });
  const tertiaryHue = (seedHsl.h + 55) % 360;
  const tertiarySat =
    seedHsl.s < 0.1 ? 0.08 : clamp(seedHsl.s * 0.62, 0.28, 0.62);
  const mdTertiary = hslToHex({ h: tertiaryHue, s: tertiarySat, l: 0.4 });
  const mdOnTertiary = pickContrastInk(
    mdTertiary,
    hslToHex({ h: tertiaryHue, s: tertiarySat, l: 0.12 }),
    "#ffffff",
  );

  const glowPrimaryRgb = hslToRgb({
    h: seedHsl.h,
    s: clamp(primarySat * 0.6, 0, 0.55),
    l: 0.72,
  });
  const glowTertiaryRgb = parseHexRgb(mdTertiary);

  return {
    "--md-primary": mdPrimary,
    "--md-on-primary": mdOnPrimary,
    "--md-primary-container": mdPrimaryContainer,
    "--md-on-primary-container": mdOnPrimaryContainer,
    "--md-secondary": mdSecondary,
    "--md-on-secondary": mdOnSecondary,
    "--md-secondary-container": mdSecondaryContainer,
    "--md-on-secondary-container": mdOnSecondaryContainer,
    "--md-tertiary": mdTertiary,
    "--md-on-tertiary": mdOnTertiary,
    "--md-glow-primary": `rgb(${glowPrimaryRgb.r} ${glowPrimaryRgb.g} ${glowPrimaryRgb.b} / 22%)`,
    "--md-glow-tertiary": `rgb(${glowTertiaryRgb.r} ${glowTertiaryRgb.g} ${glowTertiaryRgb.b} / 10%)`,
    "--primary": mdPrimary,
    "--color-primary": mdPrimary,
    "--color-on-primary": mdOnPrimary,
    "--color-primary-hover": `color-mix(in srgb, ${mdPrimary} 92%, #000000)`,
    "--color-primary-active": `color-mix(in srgb, ${mdPrimary} 84%, #000000)`,
    "--color-primary-soft": `color-mix(in srgb, ${mdPrimary} 14%, transparent)`,
    "--color-primary-border": `color-mix(in srgb, ${mdPrimary} 44%, transparent)`,
    "--color-primary-text": mdPrimary,
    "--focus-ring": `color-mix(in srgb, ${mdPrimary} 62%, transparent)`,
  };
};

const deriveLightAccent = (
  themeId: ThemeId,
  normalized: string,
  source: AccentColorMode,
): Record<string, string> => {
  const adapted = adaptAccentForLightSurface(
    normalized,
    source,
    LIGHT_CANVAS[themeId],
  );
  const adaptedHsl = rgbToHsl(parseHexRgb(adapted));
  const hover = hslToHex({
    h: adaptedHsl.h,
    s: adaptedHsl.s,
    l: clamp(adaptedHsl.l - 0.05, 0.18, 0.6),
  });
  const pressed = hslToHex({
    h: adaptedHsl.h,
    s: adaptedHsl.s,
    l: clamp(adaptedHsl.l - 0.1, 0.12, 0.55),
  });

  if (themeId === "fluent") {
    const lightInk = "#ffffff";
    const darkInk = hslToHex({
      h: adaptedHsl.h,
      s: clamp(adaptedHsl.s * 0.72, 0, 0.72),
      l: 0.11,
    });
    const onAccent = pickContrastInk(adapted, darkInk, lightInk);
    const glow1 = hslToRgb({
      h: adaptedHsl.h,
      s: clamp(adaptedHsl.s * 0.45, 0, 0.45),
      l: 0.68,
    });
    const glow2 = hslToRgb({
      h: (adaptedHsl.h + 18) % 360,
      s: clamp(adaptedHsl.s * 0.65, 0, 0.65),
      l: 0.72,
    });
    return {
      "--fluent-accent": adapted,
      "--fluent-accent-hover": hover,
      "--fluent-accent-pressed": pressed,
      "--fluent-accent-fg": onAccent,
      "--fluent-focus": adapted,
      "--fluent-ambient-glow-1": `rgba(${glow1.r}, ${glow1.g}, ${glow1.b}, 0.5)`,
      "--fluent-ambient-glow-2": `rgba(${glow2.r}, ${glow2.g}, ${glow2.b}, 0.42)`,
      "--primary": adapted,
      "--color-primary": adapted,
      "--color-on-primary": onAccent,
      "--color-primary-hover": hover,
      "--color-primary-active": pressed,
      "--color-primary-soft": `color-mix(in srgb, ${adapted} 12%, transparent)`,
      "--color-primary-border": `color-mix(in srgb, ${adapted} 42%, transparent)`,
      "--color-primary-text": adapted,
      "--focus-ring": adapted,
    };
  }

  // Vanilla theme, light canvas
  const onPrimary = pickContrastInk(adapted, "#130f1c", "#ffffff");
  return {
    "--primary": adapted,
    "--color-primary": adapted,
    "--color-on-primary": onPrimary,
    "--color-primary-hover": hover,
    "--color-primary-active": pressed,
    "--color-primary-soft": `color-mix(in srgb, ${adapted} 13%, transparent)`,
    "--color-primary-border": `color-mix(in srgb, ${adapted} 40%, transparent)`,
    "--color-primary-text": `color-mix(in srgb, ${adapted} 80%, var(--color-fg))`,
    "--focus-ring": `color-mix(in srgb, ${adapted} 62%, transparent)`,
  };
};

export function applyAccentTokensToRoot(
  root: HTMLElement,
  tokens: Record<string, string>,
): void {
  for (const name of MANAGED_ACCENT_PROPERTIES) {
    if (name in tokens) {
      root.style.setProperty(name, tokens[name]);
    } else {
      root.style.removeProperty(name);
    }
  }
}

export function loadCachedSystemAccentColor(): string | null {
  try {
    return normalizeHexColor(localStorage.getItem(SYSTEM_ACCENT_CACHE_KEY));
  } catch {
    return null;
  }
}

export function saveCachedSystemAccentColor(color: string | null): void {
  try {
    if (color) {
      localStorage.setItem(SYSTEM_ACCENT_CACHE_KEY, color);
    } else {
      localStorage.removeItem(SYSTEM_ACCENT_CACHE_KEY);
    }
  } catch {
    // Ignore storage quota or sandbox restrictions.
  }
}

/**
 * Fallback probe for CSS `AccentColor` system keyword in browser environments
 * when native OS accent retrieval returns null.
 */
export function probeCssSystemAccentColor(): string | null {
  if (typeof document === "undefined" || !document.body) return null;
  try {
    const probe = document.createElement("span");
    probe.style.color = "AccentColor";
    probe.style.position = "fixed";
    probe.style.visibility = "hidden";
    probe.style.pointerEvents = "none";
    document.body.appendChild(probe);
    const computed = getComputedStyle(probe).color;
    probe.remove();
    const match = computed.match(/rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)/i);
    if (!match) return null;
    const r = Number(match[1]);
    const g = Number(match[2]);
    const b = Number(match[3]);
    if (
      !Number.isFinite(r) ||
      !Number.isFinite(g) ||
      !Number.isFinite(b) ||
      (r === 0 && g === 0 && b === 0)
    ) {
      return null;
    }
    return rgbToHex({ r, g, b });
  } catch {
    return null;
  }
}
