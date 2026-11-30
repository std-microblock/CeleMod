import { expect, test } from "vitest";
import { readFileSync } from "node:fs";

const read = path => readFileSync(new URL(path, import.meta.url), "utf8");
const backend = read("../src-tauri/src/backend.rs");

// run_mobile_plugin uses a blocking channel receive. Even when Kotlin uses a
// worker, a synchronous Tauri command prevents the WebView from polling/cancelling.
for (const name of ["start_game", "start_game_directly", "restart_game_with_loader"]) {
  test(`${name} leaves the IPC thread and waits on the blocking worker`, () => {
    const declaration = backend.match(new RegExp(`#\\[tauri::command\\]\\s+(async\\s+)?fn ${name}\\([^]*?\\n\\}`))?.[0];
    expect(declaration, `${name} command must exist`).toBeTruthy();
    expect(declaration).toMatch(new RegExp(`async fn ${name}\\(`));
    expect(declaration).toMatch(/tauri::async_runtime::spawn_blocking\(move \|\|/);
    expect(declaration).toMatch(/\.await/);
  });
}

test("launch sync clears stale progress before runtime startup and propagates failure", () => {
  const bridge = read("../android/runtime/src/com/celemod/runtime/SteamBridge.kt");
  const exclusive = bridge.slice(bridge.indexOf("private fun exclusive("), bridge.indexOf("fun command("));
  expect(exclusive).toMatch(/JSONObject\(\)\.put\("stage", "connecting"\)/);
  expect(exclusive.indexOf('"connecting"') < exclusive.indexOf("block()")).toBeTruthy();
  expect(exclusive).toMatch(/throw e/);
  expect(exclusive).toMatch(/finally \{ active.set\(false\) \}/);
});
