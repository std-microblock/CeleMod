import { expect, test } from "vitest";
import { readFileSync } from "node:fs";
const read = path => readFileSync(new URL(path, import.meta.url), "utf8");
const backend = read("../src-tauri/src/backend.rs");

for (const name of ["start_miaonet_oauth", "save_miaonet_settings", "logout_miaonet"]) {
  test(`${name} keeps blocking Android plugin calls off the WebView thread`, () => {
    const command = backend.match(new RegExp(`#\\[tauri::command\\]\\s+async fn ${name}\\([^]*?\\n\\}`))?.[0];
    expect(command).toBeTruthy();
    expect(command).toMatch(/tauri::async_runtime::spawn_blocking/);
    expect(command).toMatch(/\.await/);
  });
}
test("native game status covers both running and queued launches", () => {
  const plugin = read("../android/runtime/src/com/celemod/runtime/RuntimePlugin.kt");
  expect(plugin).toMatch(/fun gameState[^]*?gameRunning\(\) \|\| SteamBridge.launching/);
  expect(plugin).toMatch(/processName == activity.packageName \+ ":game"/);
});
test("authorization rechecks the game before saving and binds both loopbacks", () => {
  expect(backend).toMatch(/ensure_miaonet_game_stopped\(game_path\)\?;\s*miaonet_oauth_event\(game_path, on_event, "saving_token"/);
  expect(backend).toMatch(/TcpListener::bind\(\("127\.0\.0\.1", 21472\)\)/);
  expect(backend).toMatch(/TcpListener::bind\(\("::1", 21472\)\)/);
});

test("Android authorization starts a bounded foreground service before opening the browser", () => {
  const plugin = read("../android/runtime/src/com/celemod/runtime/RuntimePlugin.kt");
  const command = plugin.slice(plugin.indexOf("@Command fun openMiaoNetAuth"), plugin.indexOf("@Command fun finishMiaoNetAuth"));
  expect(command.indexOf("startForegroundService") < command.indexOf("activity.startActivity")).toBeTruthy();
  const service = read("../android/runtime/src/com/celemod/runtime/MiaoNetAuthService.kt");
  expect(service).toMatch(/startForeground\(21472/);
  expect(service).toMatch(/postDelayed\(expire, 360_000\)/);
  expect(backend).toMatch(/impl Drop for MiaoNetOauthGuard[^]*?finish_miaonet_auth/);
});
