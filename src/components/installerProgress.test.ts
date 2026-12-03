import { expect, test } from "vitest";
import {
  determinateInstallProgress,
  formatInstallerElapsed,
  parseAndroidInstallerProgress,
} from "./installerProgress";

test("installer stages parse for downloads and local packages", () => {
  const progress = {
    stage: 5,
    total: 7,
    elapsed: 125,
    detail: "[MonoMod] Patch pass",
  };
  for (const step of ["[3/3]", "[2/2]"]) {
    expect(parseAndroidInstallerProgress(
        `${step} Run MiniInstaller: Android installer: ${JSON.stringify(progress)}`,
      )).toEqual(progress);
  }
  expect(formatInstallerElapsed(125)).toBe("2:05");
  expect(formatInstallerElapsed(0)).toBe("0:00");
});
test("malformed progress and unknown stages do not crash the installer view", () => {
  for (const value of [
    null,
    "Run MiniInstaller",
    "Android installer: {",
    "Android installer: null",
    'Android installer: {"stage":8,"total":7,"elapsed":1,"detail":""}',
  ]) {
    expect(parseAndroidInstallerProgress(value)).toBe(null);
  }
});
test("indeterminate native work is not displayed as a stuck zero percent", () => {
  for (const value of [-1, NaN, Infinity, null, undefined, "50"])
    expect(determinateInstallProgress(value)).toBe(null);
  expect(determinateInstallProgress(0)).toBe(0);
  expect(determinateInstallProgress(42)).toBe(42);
  expect(determinateInstallProgress(110)).toBe(100);
});
