import { expect, test } from "vitest";
import {
  canUseSavedSteamPassword,
  steamActivity,
  steamIssue,
  steamProgress,
  steamScreen,
  type SteamStatus,
} from "./steamState";

const idle: SteamStatus = {
  account: "",
  steamId: "",
  busy: false,
  cloud: true,
  offline: false,
  pending: false,
};
test("logged-out entry opens login, not settings or a fake connected state", () => {
  expect(steamScreen(undefined, "main")).toBe("loading");
  expect(steamScreen(idle, "main")).toBe("login");
  expect(steamScreen({ ...idle, stage: "signed-out" }, "main")).toBe("login");
  expect(steamScreen(idle, "settings")).toBe("login");
});
test("Steam Guard and transfers replace forms, even for recovered jobs", () => {
  for (const panel of ["main", "login", "settings"] as const) {
    expect(steamScreen({ ...idle, busy: true, stage: "guard-confirm" }, panel)).toBe("approval");
    for (const stage of ["guard-device", "guard-email"])
      expect(steamScreen({ ...idle, busy: true, stage }, panel)).toBe("code");
    for (const stage of [
      "connecting",
      "authenticating",
      "manifest",
      "downloading",
      "syncing",
    ])
      expect(steamScreen({ ...idle, busy: true, stage }, panel)).toBe("progress");
  }
});
test("conflict is persistent but allows explicit confirmation and account settings", () => {
  const conflict = { ...idle, account: "test", stage: "conflict" };
  expect(steamScreen(conflict, "main")).toBe("conflict");
  expect(steamScreen(conflict, "local")).toBe("local");
  expect(steamScreen(conflict, "cloud")).toBe("cloud");
  expect(steamScreen(conflict, "settings")).toBe("settings");
});
test("cancelled/interrupted jobs do not leave a disabled busy form", () => {
  for (const stage of ["cancelled", "interrupted", "error"])
    expect(steamScreen({ ...idle, stage }, "main")).toBe("login");
  expect(steamScreen({ ...idle, account: "test", stage: "cancelled" }, "main")).toBe("overview");
  for (const stage of ["error", "cancelled", "interrupted", "complete"])
    expect(steamScreen(
        { ...idle, account: "test", operation: "login", stage },
        "main",
      )).toBe("overview");
});
test("saved passwords are available only for the matching account", () => {
  const saved = { ...idle, account: "MyAccount", hasSavedPassword: true };
  expect(canUseSavedSteamPassword(saved, " myaccount ")).toBe(true);
  expect(canUseSavedSteamPassword(saved, "another_account")).toBe(false);
  expect(canUseSavedSteamPassword(saved, "")).toBe(false);
  expect(canUseSavedSteamPassword(undefined, "MyAccount")).toBe(false);
  expect(canUseSavedSteamPassword(
      { ...saved, hasSavedPassword: false },
      "MyAccount",
    )).toBe(false);
  expect(canUseSavedSteamPassword({ ...saved, account: "" }, "")).toBe(false);
});
test("progress is indeterminate without a total, and bounded when measured", () => {
  expect(steamProgress(undefined)).toBe(undefined);
  expect(steamProgress({ ...idle, total: 0 })).toBe(undefined);
  expect(steamProgress({ ...idle, total: -1 })).toBe(undefined);
  expect(steamProgress({ ...idle, total: 100, done: -10 })).toBe(0);
  expect(steamProgress({ ...idle, total: 100, done: 40 })).toBe(40);
  expect(steamProgress({ ...idle, total: 100, done: 110 })).toBe(100);
});
test("activity and errors describe actionable steps rather than raw backend stages", () => {
  expect(steamActivity({ ...idle, operation: "download" })).toMatch(/下载/);
  expect(steamActivity({ ...idle, operation: "sync" })).toMatch(/云/);
  expect(steamIssue("Steam 验证失败：InvalidPassword").hint).toMatch(/昵称/);
  expect(steamIssue("TimeoutException").hint).toMatch(/网络/);
  expect(steamIssue("RateLimitExceeded").hint).toMatch(/稍等/);
  expect(steamIssue("其他账号还有待同步存档").hint).toMatch(/绑定/);
});
