import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import test from "node:test";
import * as sass from "sass";

const readRepoFile = (relativePath) =>
  readFileSync(fileURLToPath(new URL(relativePath, import.meta.url)), "utf8");

test("index.html enables deep window dragging and an inline spinning strawberry boot splash before React mounts", () => {
  const html = readRepoFile("../index.html");
  assert.match(html, /<html\b[^>]*data-tauri-drag-region="deep"/);
  assert.match(html, /<html\b[^>]*class="[^"]*\bis-booting\b/);
  assert.match(html, /<script\s+src="\.\/startup-boot\.js"><\/script>/);
  assert.match(html, /class="boot-splash-strawberry"/);
  assert.match(html, /__BOOT_SPLASH_LOGO__/);
  assert.match(html, /#131313/);
  assert.match(html, /#202020/);
  assert.match(html, /#141218/);

  const bootScript = readRepoFile("../public/startup-boot.js");
  assert.match(bootScript, /celemod-preferences/);
  assert.match(bootScript, /data-theme/);
  assert.match(bootScript, /show_main_window/);
  assert.match(bootScript, /__CELEMOD_BOOT_SPIN_START__/);
});

test("desktop Tauri configs keep the main window hidden until the boot splash paints and never allocate a Windows console", () => {
  for (const configPath of [
    "../../../src-tauri/tauri.conf.json",
    "../../../src-tauri/tauri.windows.conf.json",
    "../../../src-tauri/tauri.macos.conf.json",
  ]) {
    const config = JSON.parse(readRepoFile(configPath));
    assert.equal(
      config.app.windows[0].visible,
      false,
      `${configPath} should start hidden to avoid blank/transparent startup flashes`,
    );
  }

  const androidConfig = JSON.parse(
    readRepoFile("../../../src-tauri/tauri.android.conf.json"),
  );
  assert.notEqual(androidConfig.app.windows[0].visible, false);

  const backendRs = readRepoFile("../../../src-tauri/src/backend.rs");
  assert.doesNotMatch(
    backendRs,
    /\bAllocConsole\b/,
    "release startup must not allocate a black Windows console window",
  );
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
    assert.ok(match, `compiled CSS must include ${selector}`);
    assert.match(match[1], new RegExp(`cursor:\\s*${cursor}`));
  }
});

test("Tauri default capabilities permit both dragging and resize-dragging", () => {
  const capabilities = JSON.parse(
    readRepoFile("../../../src-tauri/capabilities/default.json"),
  );
  assert.ok(
    capabilities.permissions.includes("core:window:allow-start-dragging"),
    "default capabilities must include core:window:allow-start-dragging",
  );
  assert.ok(
    capabilities.permissions.includes(
      "core:window:allow-start-resize-dragging",
    ),
    "default capabilities must include core:window:allow-start-resize-dragging",
  );
});
