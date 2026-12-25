import { expect, test } from "vitest";
import type { ModBlacklistProfile } from "./ipc/blacklist";
import {
  installedFilesOfMod,
  installedModNamesForContent,
  isAlwaysOnMod,
  isModEnabledInProfile,
  nextProfileAfterModToggle,
} from "./profileModToggle";
import type { BackendModInfo } from "./states";

const mod = (
  name: string,
  file: string,
  options: Partial<BackendModInfo> = {},
): BackendModInfo => ({
  game_banana_id: -1,
  name,
  deps: [],
  version: "1.0.0",
  file,
  size: 0,
  modified_at: 0,
  is_directory: false,
  ...options,
});

const profile = (
  overrides: Partial<ModBlacklistProfile> = {},
): ModBlacklistProfile => ({
  name: "Default",
  enabled_mods: [],
  disabled_files: [],
  ...overrides,
});

test("installed files of a Mod are matched without regard to name casing", () => {
  const installed = [mod("SpeedrunTool", "SpeedrunTool.zip"), mod("Other", "Other.zip")];
  expect(installedFilesOfMod(installed, "speedruntool")).toEqual([
    installed[0],
  ]);
  expect(installedFilesOfMod(installed, " ")).toEqual([]);
});

test("a Mod is enabled only when its name is on and its file is not excluded", () => {
  const installed = [mod("SpeedrunTool", "SpeedrunTool.zip")];
  expect(
    isModEnabledInProfile(
      profile({ enabled_mods: ["SpeedrunTool"] }),
      installed,
      "SpeedrunTool",
    ),
  ).toBe(true);
  expect(isModEnabledInProfile(profile(), installed, "SpeedrunTool")).toBe(
    false,
  );
  expect(
    isModEnabledInProfile(
      profile({
        enabled_mods: ["SpeedrunTool"],
        disabled_files: ["speedruntool.zip"],
      }),
      installed,
      "SpeedrunTool",
    ),
  ).toBe(false);
});

test("a duplicate Mod stays enabled while one of its files is still on", () => {
  const installed = [
    mod("SpeedrunTool", "SpeedrunTool.zip"),
    mod("SpeedrunTool", "SpeedrunTool-old.zip"),
  ];
  expect(
    isModEnabledInProfile(
      profile({
        enabled_mods: ["SpeedrunTool"],
        disabled_files: ["speedruntool-old.zip"],
      }),
      installed,
      "SpeedrunTool",
    ),
  ).toBe(true);
});

test("always-on is matched by file, not just by the stored name", () => {
  const installed = [
    mod("SpeedrunTool", "SpeedrunTool.zip"),
    mod("SameFileAlias", "SpeedrunTool.zip"),
    mod("Other", "Other.zip"),
  ];
  expect(isAlwaysOnMod(installed, ["SpeedrunTool"], "SpeedrunTool")).toBe(
    true,
  );
  expect(isAlwaysOnMod(installed, ["SpeedrunTool"], "SameFileAlias")).toBe(
    true,
  );
  expect(isAlwaysOnMod(installed, ["SpeedrunTool"], "Other")).toBe(false);
  expect(isAlwaysOnMod(installed, [], "SpeedrunTool")).toBe(false);
});

test("profile mode enabling lifts a single-file exclusion and adds the name", () => {
  const next = nextProfileAfterModToggle({
    profile: profile({
      enabled_mods: ["Other"],
      disabled_files: ["SpeedrunTool.zip"],
    }),
    name: "SpeedrunTool",
    enabled: true,
    profileEnabled: true,
    switchedFiles: ["SpeedrunTool.zip"],
  });
  expect(next.enabled_mods).toEqual(["Other", "SpeedrunTool"]);
  expect(next.disabled_files).toEqual([]);
});

test("profile mode keeps duplicate exclusions for a multi-file Mod", () => {
  const next = nextProfileAfterModToggle({
    profile: profile({ disabled_files: ["SpeedrunTool-old.zip"] }),
    name: "SpeedrunTool",
    enabled: true,
    profileEnabled: true,
    switchedFiles: [],
  });
  expect(next.enabled_mods).toEqual(["SpeedrunTool"]);
  expect(next.disabled_files).toEqual(["SpeedrunTool-old.zip"]);
});

test("profile mode disabling drops the name and leaves exclusions alone", () => {
  const next = nextProfileAfterModToggle({
    profile: profile({
      enabled_mods: ["SpeedrunTool", "Other"],
      disabled_files: ["SpeedrunTool-old.zip"],
    }),
    name: "SpeedrunTool",
    enabled: false,
    profileEnabled: true,
    switchedFiles: ["SpeedrunTool.zip"],
  });
  expect(next.enabled_mods).toEqual(["Other"]);
  expect(next.disabled_files).toEqual(["SpeedrunTool-old.zip"]);
});

test("direct blacklist mode mirrors the switched files", () => {
  const disabled = nextProfileAfterModToggle({
    profile: profile({ enabled_mods: ["SpeedrunTool", "Other"] }),
    name: "SpeedrunTool",
    enabled: false,
    profileEnabled: false,
    switchedFiles: ["SpeedrunTool.zip"],
  });
  expect(disabled.enabled_mods).toEqual(["Other"]);
  expect(disabled.disabled_files).toEqual(["SpeedrunTool.zip"]);

  const enabled = nextProfileAfterModToggle({
    profile: disabled,
    name: "SpeedrunTool",
    enabled: true,
    profileEnabled: false,
    switchedFiles: ["SpeedrunTool.zip"],
  });
  expect(enabled.enabled_mods).toEqual(["Other", "SpeedrunTool"]);
  expect(enabled.disabled_files).toEqual([]);
});

test("search results map to installed Mod names by GameBanana id or file Mods", () => {
  const installed = [
    { game_banana_id: 150603, name: "SpeedrunTool" },
    { game_banana_id: -1, name: "LocalThing" },
    { game_banana_id: 999, name: "Unrelated" },
  ];
  expect(
    installedModNamesForContent(
      { gameBananaId: 150603, name: "Speedrun Tool", files: [] },
      installed,
    ),
  ).toEqual(["SpeedrunTool"]);
  expect(
    installedModNamesForContent(
      {
        gameBananaId: -1,
        name: "Something",
        files: [{ mods: [{ name: "localthing" }] } as never],
      },
      installed,
    ),
  ).toEqual(["LocalThing"]);
  expect(
    installedModNamesForContent(
      { gameBananaId: -1, name: "Something", files: [] },
      installed,
    ),
  ).toEqual([]);
});
