import { expect, test } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { SteamLaunchProgress } from "./SteamLaunchProgress";
import type { SteamStatus } from "./steamState";

const status: SteamStatus = {
  account: "test",
  steamId: "",
  busy: false,
  cloud: true,
  offline: false,
  pending: false,
  operation: "sync",
  stage: "complete",
  done: 750,
  total: 750,
};

test("launch feedback renders before the first status response without a fake percentage", () => {
  const html = renderToStaticMarkup(<SteamLaunchProgress />);
  expect(html).toMatch(/role="status"/);
  expect(html).toMatch(/steam-spinner/);
  expect(html).toMatch(/正在准备游戏运行时/);
  expect(html).toMatch(/收起面板继续使用管理器/);
  expect(html).not.toMatch(/\d+%/);
});

test("queued and launch-time sync explain that the game will wait for verification", () => {
  for (const launchStage of ["waiting-sync", "syncing"] as const) {
    const html = renderToStaticMarkup(
      <SteamLaunchProgress status={{ ...status, busy: true, launchStage }} />,
    );
    expect(html).toMatch(/正在等待 Steam 云存档同步/);
    expect(html).toMatch(/校验通过后自动进入游戏/);
    expect(html).not.toMatch(/100%/);
  }
});

test("runtime preparation and activity handoff do not claim cloud sync is still running", () => {
  const preparing = renderToStaticMarkup(
    <SteamLaunchProgress
      status={{ ...status, launchStage: "preparing", offline: true }}
    />,
  );
  expect(preparing).toMatch(/正在准备游戏运行时/);
  expect(preparing).not.toMatch(/正在等待 Steam/);
  const starting = renderToStaticMarkup(
    <SteamLaunchProgress status={{ ...status, launchStage: "starting" }} />,
  );
  expect(starting).toMatch(/正在进入游戏/);
});
