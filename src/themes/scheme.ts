/** Colour scheme preference, orthogonal to the theme (Vanilla / MY / Fluent). */
export type ThemeScheme = "dark" | "light" | "system";

/** The scheme actually applied to the document after the preference is resolved. */
export type ResolvedThemeScheme = "dark" | "light";

export const DEFAULT_THEME_SCHEME: ThemeScheme = "dark";

/** Matches the system "prefer light" setting in the webview. */
export const SYSTEM_LIGHT_QUERY = "(prefers-color-scheme: light)";

export const normalizeThemeScheme = (value: unknown): ThemeScheme =>
  value === "dark" || value === "light" || value === "system"
    ? value
    : DEFAULT_THEME_SCHEME;

export const resolveThemeScheme = (
  scheme: ThemeScheme,
  systemPrefersLight: boolean,
): ResolvedThemeScheme =>
  scheme === "system" ? (systemPrefersLight ? "light" : "dark") : scheme;
