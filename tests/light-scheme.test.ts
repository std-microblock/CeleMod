import { expect, test } from "vitest";
import { fileURLToPath } from "node:url";
import * as sass from "sass";

const css = sass
  .compile(fileURLToPath(new URL("../src/index.scss", import.meta.url)), {
    logger: sass.Logger.silent,
  })
  .css.replace(/\/\*[\s\S]*?\*\//g, "");

/** Custom properties declared in the block(s) whose selector matches exactly. */
const customPropertiesFor = (selector: string) => {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = new RegExp(`(?:^|\\})\\s*${escaped}\\s*\\{([^}]*)\\}`, "gm");
  const names = new Set<string>();
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(css))) {
    for (const line of match[1].split(";")) {
      const colon = line.indexOf(":");
      if (colon === -1) continue;
      const property = line.slice(0, colon).trim();
      if (property.startsWith("--")) names.add(property);
    }
  }
  return names;
};

test("the light scheme redeclares every core surface token", () => {
  const light = customPropertiesFor('html[data-scheme=light]');
  for (const token of [
    "--bg",
    "--bg1",
    "--bg2",
    "--bg3",
    "--fg",
    "--fg1",
    "--fg2",
    "--fg3",
    "--primary",
    "--color-success",
    "--color-warning",
    "--color-danger",
    "--color-info",
    "--color-scrim",
    "--shadow-card",
    "--shadow-elevated",
    "--shadow-dialog",
  ]) {
    expect(light.has(token), `light scheme must set ${token}`).toBe(true);
  }
  expect(css).toContain('html[data-scheme=light]');
  expect(css).toContain("color-scheme: light");
});

test("Material You and Fluent each get a light palette", () => {
  const md = customPropertiesFor(
    'html[data-scheme=light][data-theme=material-you]',
  );
  for (const token of [
    "--md-surface",
    "--md-on-surface",
    "--md-primary",
    "--md-on-primary",
    "--md-outline",
    "--md-outline-variant",
    "--md-surface-container",
    "--md-surface-container-highest",
  ]) {
    expect(md.has(token), `Material You light must set ${token}`).toBe(true);
  }

  const fluent = customPropertiesFor(
    'html[data-scheme=light][data-theme=fluent]',
  );
  for (const token of [
    "--fluent-bg",
    "--fluent-mica-base",
    "--fluent-text-primary",
    "--fluent-text-secondary",
    "--fluent-accent",
    "--fluent-stroke-control",
    "--fluent-fill-control",
  ]) {
    expect(fluent.has(token), `Fluent light must set ${token}`).toBe(true);
  }
});

test("the mod detail dialog has a light override above the per-theme blocks", () => {
  expect(css).toContain('html[data-scheme=light][data-theme] .mod-detail-dialog');
  const dialog = customPropertiesFor(
    'html[data-scheme=light][data-theme] .mod-detail-dialog',
  );
  for (const token of [
    "--detail-surface",
    "--detail-tint",
    "--detail-border",
    "--detail-fg",
    "--detail-accent",
  ]) {
    expect(dialog.has(token), `light detail dialog must set ${token}`).toBe(
      true,
    );
  }
});

test("webview background colour and boot splash follow the light scheme", async () => {
  const { resolveWebviewBackgroundColor } = await import(
    "../src/tauri/window"
  );
  expect(
    resolveWebviewBackgroundColor("vanilla", {
      splashCovering: true,
      enableAcrylic: false,
      scheme: "light",
    }),
  ).toEqual([244, 242, 248, 255]);
  expect(
    resolveWebviewBackgroundColor("material-you", {
      splashCovering: true,
      enableAcrylic: false,
      scheme: "light",
    }),
  ).toEqual([254, 247, 255, 255]);
  expect(
    resolveWebviewBackgroundColor("fluent", {
      splashCovering: true,
      enableAcrylic: false,
    }),
  ).toEqual([32, 32, 32, 255]);
  expect(
    resolveWebviewBackgroundColor("vanilla", {
      splashCovering: false,
      enableAcrylic: true,
      scheme: "light",
    }),
  ).toEqual([0, 0, 0, 0]);

  const { readFileSync } = await import("node:fs");
  const { fileURLToPath } = await import("node:url");
  const bootCss = readFileSync(
    fileURLToPath(new URL("../public/startup-boot.css", import.meta.url)),
    "utf8",
  );
  expect(bootCss).toContain('html.is-booting[data-scheme="light"]');
  const bootJs = readFileSync(
    fileURLToPath(new URL("../public/startup-boot.js", import.meta.url)),
    "utf8",
  );
  expect(bootJs).toContain("themeScheme");
  expect(bootJs).toContain("prefers-color-scheme: light");
  expect(bootJs).toContain('setAttribute("data-scheme", scheme)');
});
