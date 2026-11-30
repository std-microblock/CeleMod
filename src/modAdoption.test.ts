import { expect, test } from "vitest";
import { selectAdoptableModNames } from "./modAdoption";

const settings = {
  installed: [
    { name: "Enabled", file: "Enabled.zip" },
    { name: "Copied", file: "Copied.zip" },
  ],
  profileEnabledNames: ["Enabled"],
  allProfileEnabledNames: ["Enabled"],
  blacklistEnabledNames: ["Enabled", "Copied"],
  knownNames: ["Enabled"],
  alwaysOnNames: [],
  enableNewMods: true,
};

test("adopts a Mod that was copied into the Mods folder", () => {
  expect(selectAdoptableModNames(settings)).toEqual(["Copied"]);
});

test("adopts a known Mod that was enabled outside CeleMod", () => {
  // The game's "Toggle Mods" menu only edits blacklist.txt, so a Mod CeleMod
  // already knows can still be enabled while no profile enables it.  Applying
  // the profiles must not turn it off again.
  expect(selectAdoptableModNames({
      ...settings,
      knownNames: ["Enabled", "Copied"],
    })).toEqual(["Copied"]);
});

test("adopts a known Mod enabled outside CeleMod whatever the download default is", () => {
  expect(selectAdoptableModNames({
      ...settings,
      knownNames: ["Enabled", "Copied"],
      enableNewMods: false,
    })).toEqual(["Copied"]);
});

test("keeps a known Mod another profile enables out of the adoption", () => {
  expect(selectAdoptableModNames({
      ...settings,
      knownNames: ["Enabled", "Copied"],
      allProfileEnabledNames: ["Enabled", "Copied"],
    })).toEqual([]);
});

test("leaves new Mods disabled when the default says so", () => {
  expect(selectAdoptableModNames({ ...settings, enableNewMods: false })).toEqual([]);
});

test("does not adopt Mods that CeleMod disabled on purpose", () => {
  expect(selectAdoptableModNames({
      ...settings,
      blacklistEnabledNames: ["Enabled"],
    })).toEqual([]);
});

test("ignores always-on Mods and duplicate files", () => {
  expect(selectAdoptableModNames({
      ...settings,
      installed: [
        { name: "Copied", file: "Copied.zip" },
        { name: "copied", file: "Copied (old).zip" },
        { name: "Always", file: "Always.zip" },
      ],
      blacklistEnabledNames: ["Enabled", "Copied", "Always"],
      alwaysOnNames: ["Always"],
    })).toEqual(["Copied"]);
});
