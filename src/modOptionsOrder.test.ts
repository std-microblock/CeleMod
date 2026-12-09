import { expect, test } from "vitest";
import { isPinnedToModOptions, toggleModOptionsPin } from "./modOptionsOrder";

test("pins a Mod file at the end of the Mod Options order", () => {
  expect(toggleModOptionsPin([], "StrawberryJam2021")).toEqual([
    "StrawberryJam2021",
  ]);
  expect(
    toggleModOptionsPin(["StrawberryJam2021"], "SpeedrunTool.zip"),
  ).toEqual(["StrawberryJam2021", "SpeedrunTool.zip"]);
});

test("unpins a Mod file and keeps the other pins in order", () => {
  expect(
    toggleModOptionsPin(["First", "Second", "Third"], "Second"),
  ).toEqual(["First", "Third"]);
});

test("matches pinned entries case-insensitively", () => {
  expect(isPinnedToModOptions(["SpeedrunTool.zip"], "speedruntool.ZIP")).toBe(
    true,
  );
  expect(toggleModOptionsPin(["SpeedrunTool.zip"], "speedruntool.ZIP")).toEqual(
    [],
  );
});

test("treats a Mod without a file or an empty order as not pinned", () => {
  expect(isPinnedToModOptions([], "SpeedrunTool.zip")).toBe(false);
  expect(isPinnedToModOptions(["SpeedrunTool.zip"], undefined)).toBe(false);
  expect(isPinnedToModOptions(["SpeedrunTool.zip"], null)).toBe(false);
});
