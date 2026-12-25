import { describe, expect, test } from "vitest";
import {
  DEFAULT_THEME_SCHEME,
  normalizeThemeScheme,
  resolveThemeScheme,
} from "./scheme";

describe("theme colour scheme preference", () => {
  test("defaults to dark and rejects unknown values", () => {
    expect(DEFAULT_THEME_SCHEME).toBe("dark");
    expect(normalizeThemeScheme("light")).toBe("light");
    expect(normalizeThemeScheme("system")).toBe("system");
    expect(normalizeThemeScheme("dark")).toBe("dark");
    expect(normalizeThemeScheme(undefined)).toBe("dark");
    expect(normalizeThemeScheme("sepia")).toBe("dark");
  });

  test("explicit schemes ignore the system setting", () => {
    expect(resolveThemeScheme("light", false)).toBe("light");
    expect(resolveThemeScheme("dark", true)).toBe("dark");
  });

  test("system follows the system light preference", () => {
    expect(resolveThemeScheme("system", true)).toBe("light");
    expect(resolveThemeScheme("system", false)).toBe("dark");
  });
});
