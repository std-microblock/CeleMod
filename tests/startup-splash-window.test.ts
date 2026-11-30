import { expect, test } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import * as sass from "sass";

const readRepoFile = (relativePath) =>
  readFileSync(fileURLToPath(new URL(relativePath, import.meta.url)), "utf8");

test("index.html enables deep window dragging and a spinning strawberry boot splash without inline <style> tags that disable CSP unsafe-inline", () => {
  const html = readRepoFile("../index.html");
  expect(html).toMatch(/<html\b[^>]*data-tauri-drag-region="deep"/);
  expect(html).toMatch(/<html\b[^>]*class="[^"]*\bis-booting\b/);
  expect(html).toMatch(/<script\s+src="\.\/startup-boot\.js"><\/script>/);
  expect(html).toMatch(/<link\s+rel="stylesheet"\s+href="\.\/startup-boot\.css"\s*\/?>/);
  // Tauri's custom-protocol CSP processor hashes inline <style> tags in index.html
  // into style-src ('sha256-...'), which disables 'unsafe-inline' and blocks
  // runtime-injected styles such as tauri-plugin-window-controls' #tbo-style.
  expect(html).not.toMatch(/<style\b/i);
  expect(html).toMatch(/class="boot-splash-strawberry"/);
  expect(html).toMatch(/__BOOT_SPLASH_LOGO__/);

  const bootStyles = readRepoFile("../public/startup-boot.css");
  expect(bootStyles).toMatch(/#131313/);
  expect(bootStyles).toMatch(/#202020/);
  expect(bootStyles).toMatch(/#141218/);

  const bootScript = readRepoFile("../public/startup-boot.js");
  expect(bootScript).toMatch(/celemod-preferences/);
  expect(bootScript).toMatch(/data-theme/);
  expect(bootScript).toMatch(/show_main_window/);
  expect(bootScript).toMatch(/__CELEMOD_BOOT_SPIN_START__/);
});

test("desktop Tauri configs keep the main window hidden until the boot splash paints and never allocate a Windows console", () => {
  for (const configPath of [
    "../src-tauri/tauri.conf.json",
    "../src-tauri/tauri.windows.conf.json",
    "../src-tauri/tauri.macos.conf.json",
  ]) {
    const config = JSON.parse(readRepoFile(configPath));
    expect(config.app.windows[0].visible, `${configPath} should start hidden to avoid blank/transparent startup flashes`).toBe(false);
  }

  const androidConfig = JSON.parse(
    readRepoFile("../src-tauri/tauri.android.conf.json"),
  );
  expect(androidConfig.app.windows[0].visible).not.toBe(false);

  const backendRs = readRepoFile("../src-tauri/src/backend.rs");
  expect(backendRs, "release startup must not allocate a black Windows console window").not.toMatch(/\bAllocConsole\b/);
});

test("StartupSplash styles expose all eight edge and corner resize handles", () => {
  const { css } = sass.compile(
    fileURLToPath(new URL("../src/index.scss", import.meta.url)),
    { logger: sass.Logger.silent },
  );

  const expectedCursors = [
    [".startup-splash-resize-handle.is-north", "ns-resize"],
    [".startup-splash-resize-handle.is-south", "ns-resize"],
    [".startup-splash-resize-handle.is-east", "ew-resize"],
    [".startup-splash-resize-handle.is-west", "ew-resize"],
    [".startup-splash-resize-handle.is-north-west", "nwse-resize"],
    [".startup-splash-resize-handle.is-north-east", "nesw-resize"],
    [".startup-splash-resize-handle.is-south-west", "nesw-resize"],
    [".startup-splash-resize-handle.is-south-east", "nwse-resize"],
  ];

  for (const [selector, cursor] of expectedCursors) {
    const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const match = css.match(new RegExp(`^${escaped}\\s*\\{([^}]+)\\}`, "m"));
    expect(match, `compiled CSS must include ${selector}`).toBeTruthy();
    expect(match[1]).toMatch(new RegExp(`cursor:\\s*${cursor}`));
  }
});

test("Tauri default capabilities permit both dragging and resize-dragging", () => {
  const capabilities = JSON.parse(
    readRepoFile("../src-tauri/capabilities/default.json"),
  );
  expect(capabilities.permissions.includes("core:window:allow-start-dragging"), "default capabilities must include core:window:allow-start-dragging").toBeTruthy();
  expect(capabilities.permissions.includes(
      "core:window:allow-start-resize-dragging",
    ), "default capabilities must include core:window:allow-start-resize-dragging").toBeTruthy();
});
