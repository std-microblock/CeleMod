import { expect, test } from "vitest";
import { formatDisplayPath } from "./pathDisplay";

test("replaces the Windows local app data prefix", () => {
  expect(formatDisplayPath(
      "C:\\Users\\someone\\AppData\\Local\\CeleMod\\mod_list.json",
    )).toBe("%LOCALAPPDATA%\\CeleMod\\mod_list.json");
});

test("replaces the Windows roaming app data prefix", () => {
  expect(formatDisplayPath(
      "D:\\Users\\someone\\AppData\\Roaming\\CeleMod\\mod_list.json",
    )).toBe("%APPDATA%\\CeleMod\\mod_list.json");
});

test("falls back to a home placeholder for other Windows profiles", () => {
  expect(formatDisplayPath("C:\\Users\\someone\\CeleMod\\mod_list.json")).toBe("~\\CeleMod\\mod_list.json");
});

test("shortens POSIX home directories", () => {
  expect(formatDisplayPath("/home/someone/.cache/CeleMod/mod_list.json")).toBe("~/.cache/CeleMod/mod_list.json");
  expect(formatDisplayPath("/Users/someone/Library/Caches/CeleMod/mod_list.json")).toBe("~/Library/Caches/CeleMod/mod_list.json");
});

test("keeps unknown layouts untouched", () => {
  expect(formatDisplayPath("/var/cache/CeleMod/mod_list.json")).toBe("/var/cache/CeleMod/mod_list.json");
  expect(formatDisplayPath("mod_list.json")).toBe("mod_list.json");
  expect(formatDisplayPath("")).toBe("");
});
