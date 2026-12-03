import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, test } from "vitest";
import {
  createMockRpcTransport,
  getRpcTransport,
  resetRpcTransport,
  rpc,
  setRpcTransport,
} from "../src/rpc";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));

function walkFiles(dir: string, exts: string[]): string[] {
  const results: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkFiles(full, exts));
    } else if (exts.some((ext) => entry.name.endsWith(ext))) {
      results.push(full);
    }
  }
  return results;
}

describe("RPC non-blocking & transport isolation invariants", () => {
  test("every #[tauri::command] in src-tauri/src is strictly async", () => {
    const rustFiles = walkFiles(join(repoRoot, "src-tauri/src"), [".rs"]);
    const syncCommands: string[] = [];
    let totalCommands = 0;

    for (const file of rustFiles) {
      const lines = readFileSync(file, "utf8").split(/\r?\n/);
      for (let i = 0; i < lines.length; i += 1) {
        if (!lines[i].includes("#[tauri::command")) continue;
        totalCommands += 1;
        const sigLines: string[] = [];
        for (let j = i + 1; j < Math.min(i + 15, lines.length); j += 1) {
          const trimmed = lines[j].trim();
          if (trimmed.startsWith("#[")) continue;
          sigLines.push(trimmed);
          if (trimmed.includes("{")) break;
        }
        const signature = sigLines.join(" ");
        if (!/\basync\s+fn\b/.test(signature)) {
          syncCommands.push(`${relative(repoRoot, file)}:${i + 1} ${signature}`);
        }
      }
    }

    expect(totalCommands).toBeGreaterThan(50);
    expect(syncCommands).toEqual([]);
  });

  test("no frontend source outside src/rpc imports @tauri-apps/* or touches __TAURI_INTERNALS__", () => {
    const tsFiles = walkFiles(join(repoRoot, "src"), [".ts", ".tsx"]).filter(
      (file) => {
        const rel = relative(repoRoot, file).replace(/\\/g, "/");
        return !rel.startsWith("src/rpc/") && !rel.includes(".test.");
      },
    );

    const violations: string[] = [];
    for (const file of tsFiles) {
      const content = readFileSync(file, "utf8");
      const rel = relative(repoRoot, file).replace(/\\/g, "/");
      if (/@tauri-apps\//.test(content)) {
        violations.push(`${rel}: direct @tauri-apps/* import`);
      }
      if (/__TAURI_INTERNALS__/.test(content)) {
        violations.push(`${rel}: direct __TAURI_INTERNALS__ access`);
      }
    }

    expect(violations).toEqual([]);
  });
});

describe("MockRpcTransport", () => {
  afterEach(() => {
    resetRpcTransport();
  });

  test("defaults to mock transport outside Tauri runtime and executes asynchronously", async () => {
    expect(getRpcTransport().kind).toBe("mock");
    const dirs = await rpc.invoke("get_celeste_dirs");
    expect(dirs).toContain("Celeste");

    const installedRaw = await rpc.invoke("get_installed_mods", {
      modsFolderPath: `${dirs}/Mods`,
    });
    const installed = JSON.parse(installedRaw) as Array<{ name: string }>;
    expect(installed.length).toBeGreaterThan(0);
    expect(installed.some((mod) => mod.name === "StrawberryJam2021")).toBe(
      true,
    );
  });

  test("supports stateful profile mutations, streaming downloads, and event listeners", async () => {
    const mock = createMockRpcTransport({ systemAccentColor: "#ff6699" });
    setRpcTransport(mock);

    const accent = await rpc.invoke("get_system_accent_color");
    expect(accent).toBe("#ff6699");

    const receivedEvents: Array<string | null> = [];
    const unlisten = await rpc.listen(
      "celemod://system-accent-changed",
      (color) => {
        receivedEvents.push(color);
      },
    );
    mock.controller.setSystemAccentColor("#33ccff");
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(receivedEvents).toEqual(["#33ccff"]);
    unlisten();

    const created = await rpc.invoke("new_mod_blacklist_profile", {
      gamePath: "C:/Celeste",
      profileName: "Showcase",
    });
    expect(created).toBe("Success");
    const profiles = JSON.parse(
      await rpc.invoke("get_blacklist_profiles", { gamePath: "C:/Celeste" }),
    ) as Array<{ name: string }>;
    expect(profiles.some((p) => p.name === "Showcase")).toBe(true);

    const streamStates: string[] = [];
    await rpc.stream(
      "download_mod_batch",
      {
        roots: JSON.stringify([["TestMod", "https://example.invalid/test.zip"]]),
        modsDir: "C:/Celeste/Mods/",
        downloadTypeDefaults: "{}",
        profileEnabled: true,
        currentProfileName: "Default",
        alwaysOnMods: "[]",
        useCnProxy: false,
        multiThread: true,
        mirror: "wegfan",
      },
      (_rawTasks: string, state: string) => {
        streamStates.push(state);
      },
    );
    expect(streamStates.at(-1)).toBe("finished");
  });
});
