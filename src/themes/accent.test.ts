import { describe, expect, test } from "vitest";
import {
  adaptAccentForDarkSurface,
  adaptAccentForLightSurface,
  contrastRatio,
  deriveAccentTokens,
  normalizeHexColor,
  parseHexRgb,
  pickContrastInk,
  resolveSeedAccentColor,
} from "./accent";

describe("theme accent color engine", () => {
  test("normalizes 3-digit and 6-digit hex colors and rejects invalid values", () => {
    expect(normalizeHexColor("#ABC")).toBe("#aabbcc");
    expect(normalizeHexColor("60CDFF")).toBe("#60cdff");
    expect(normalizeHexColor("  #a77fdb  ")).toBe("#a77fdb");
    expect(normalizeHexColor("#12345")).toBeNull();
    expect(normalizeHexColor("not-a-color")).toBeNull();
    expect(normalizeHexColor(null)).toBeNull();
  });

  test("defaults to system color when mode is system and falls back to theme default", () => {
    expect(resolveSeedAccentColor("vanilla", "system", "#ff0000", "#3584e4")).toBe(
      "#3584e4",
    );
    expect(resolveSeedAccentColor("fluent", "system", "#ff0000", null)).toBe(
      "#60cdff",
    );
    expect(resolveSeedAccentColor("vanilla", "custom", "#f06c88", "#3584e4")).toBe(
      "#f06c88",
    );
  });

  test("lifts dark system accents (like Windows charcoal/navy) for dark-surface readability", () => {
    const adaptedCharcoal = adaptAccentForDarkSurface("#595959", "system");
    const darkSurface = parseHexRgb("#131313");
    expect(contrastRatio(parseHexRgb(adaptedCharcoal), darkSurface)).toBeGreaterThan(
      5,
    );

    const adaptedNavy = adaptAccentForDarkSurface("#002060", "system");
    expect(contrastRatio(parseHexRgb(adaptedNavy), darkSurface)).toBeGreaterThan(
      4.5,
    );
  });

  test("preserves custom color fidelity and chooses high-contrast button ink", () => {
    const deepBlue = deriveAccentTokens("vanilla", "#2563eb", {
      source: "custom",
    });
    expect(deepBlue["--color-primary"]).toBe("#2563eb");
    expect(deepBlue["--color-on-primary"]).toBe("#ffffff");

    const brightCyan = deriveAccentTokens("fluent", "#60cdff", {
      source: "custom",
    });
    expect(brightCyan["--fluent-accent"]).toBe("#60cdff");
    expect(
      contrastRatio(
        parseHexRgb(brightCyan["--fluent-accent"]),
        parseHexRgb(brightCyan["--fluent-accent-fg"]),
      ),
    ).toBeGreaterThan(7);

    expect(pickContrastInk("#ffffff")).toBe("#130f1c");
    expect(pickContrastInk("#1e1b4b")).toBe("#ffffff");
  });

  test("derives complete Material You tonal tokens from any accent seed", () => {
    const tokens = deriveAccentTokens("material-you", "#4ec990", {
      source: "custom",
    });
    expect(tokens["--md-primary"]).toBe("#4ec990");
    expect(tokens["--md-on-primary"]).toMatch(/^#[0-9a-f]{6}$/);
    expect(tokens["--md-primary-container"]).toMatch(/^#[0-9a-f]{6}$/);
    expect(tokens["--md-secondary-container"]).toMatch(/^#[0-9a-f]{6}$/);
    expect(tokens["--md-tertiary"]).toMatch(/^#[0-9a-f]{6}$/);
    expect(tokens["--md-glow-primary"]).toContain("rgb(");
    expect(
      contrastRatio(
        parseHexRgb(tokens["--md-primary"]),
        parseHexRgb(tokens["--md-on-primary"]),
      ),
    ).toBeGreaterThan(4.5);
  });

  test("light scheme deepens pale accents and keeps dark ones", () => {
    const lightSurface = parseHexRgb("#f5f3f8");
    for (const seed of [
      "#f0b354",
      "#ffd166",
      "#002060",
      "#595959",
      "#2563eb",
      "#60cdff",
    ]) {
      const adapted = adaptAccentForLightSurface(seed, "system");
      expect(
        contrastRatio(parseHexRgb(adapted), lightSurface),
      ).toBeGreaterThan(4);
    }
    // A deep custom accent stays exactly as picked in light mode.
    const tokens = deriveAccentTokens("vanilla", "#2563eb", {
      source: "custom",
      scheme: "light",
    });
    expect(tokens["--color-primary"]).toBe("#2563eb");
    expect(tokens["--color-primary-hover"]).not.toBe("#2563eb");
  });

  test("light Material You and Fluent tokens stay legible on light canvases", () => {
    const my = deriveAccentTokens("material-you", "#4ec990", {
      source: "custom",
      scheme: "light",
    });
    expect(
      contrastRatio(
        parseHexRgb(my["--md-primary"]),
        parseHexRgb("#fef7ff"),
      ),
    ).toBeGreaterThan(4);
    expect(
      contrastRatio(
        parseHexRgb(my["--md-primary"]),
        parseHexRgb(my["--md-on-primary"]),
      ),
    ).toBeGreaterThan(4.5);
    expect(
      contrastRatio(
        parseHexRgb(my["--md-primary-container"]),
        parseHexRgb(my["--md-on-primary-container"]),
      ),
    ).toBeGreaterThan(7);
    expect(my["--color-primary-soft"]).toContain("14%");

    const fluent = deriveAccentTokens("fluent", "#60cdff", {
      source: "custom",
      scheme: "light",
    });
    expect(
      contrastRatio(
        parseHexRgb(fluent["--fluent-accent"]),
        parseHexRgb("#f3f3f3"),
      ),
    ).toBeGreaterThan(2.6);
  });
});
