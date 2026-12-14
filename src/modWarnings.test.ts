import { expect, test } from "vitest";
import {
  isAndroidDiscouragedMod,
  normalizeModLookupName,
  shouldWarnAndroidDiscouragedMod,
} from "./modWarnings";

test("recognizes Motion Smoothing under its package, zip and display names", () => {
  for (const name of [
    "MotionSmoothing",
    "MotionSmoothing.zip",
    "Motion Smoothing",
    "motion_smoothing",
    "  MOTIONSMOOTHING  ",
  ]) {
    expect(isAndroidDiscouragedMod(name), name).toBe(true);
  }
  expect(isAndroidDiscouragedMod("SpeedrunTool")).toBe(false);
  expect(isAndroidDiscouragedMod("MotionSmoothingExtra")).toBe(false);
});

test("only asks for confirmation on Android", () => {
  expect(shouldWarnAndroidDiscouragedMod("MotionSmoothing", "android")).toBe(
    true,
  );
  expect(
    shouldWarnAndroidDiscouragedMod(
      ["SpeedrunTool", "MotionSmoothing"],
      "android",
    ),
  ).toBe(true);
  expect(shouldWarnAndroidDiscouragedMod("SpeedrunTool", "android")).toBe(false);
  expect(shouldWarnAndroidDiscouragedMod([], "android")).toBe(false);
  for (const platform of ["windows", "macos", "linux"] as const) {
    expect(shouldWarnAndroidDiscouragedMod("MotionSmoothing", platform)).toBe(
      false,
    );
  }
});

test("normalizes folder and zip lookup names", () => {
  expect(normalizeModLookupName(" Motion Smoothing.zip ")).toBe(
    "motionsmoothing",
  );
  expect(normalizeModLookupName("Motion-Smoothing")).toBe("motionsmoothing");
});
