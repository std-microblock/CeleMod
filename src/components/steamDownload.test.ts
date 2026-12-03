import { expect, test } from "vitest";
import { SteamDownloadMeter, steamEta, steamSpeed } from "./steamDownload";
import { steamProgress, type SteamStatus } from "./steamState";

const base: SteamStatus = {
  account: "test",
  steamId: "1",
  busy: true,
  cloud: true,
  offline: false,
  pending: false,
  operation: "download",
  stage: "downloading",
  job: "one",
  done: 0,
  total: 1000,
  downloadedBytes: 0,
  transferredBytes: 0,
};
const advance = (done: number): SteamStatus => ({
  ...base,
  done,
  downloadedBytes: done,
  transferredBytes: done / 2,
});

test("compressed CDN speed and payload ETA use separate counters", () => {
  const meter = new SteamDownloadMeter();
  expect(meter.sample(base, 0)).toEqual({});
  expect(meter.sample(advance(100), 1000)).toEqual({
    bytesPerSecond: 50,
    secondsRemaining: 9,
  });
  expect(meter.sample(advance(300), 2000)).toEqual({
    bytesPerSecond: 75,
    secondsRemaining: 700 / 150,
  });
});
test("cache reuse advances the bar but never counts as downloaded bytes", () => {
  const meter = new SteamDownloadMeter();
  meter.sample(base, 0);
  expect(meter.sample({ ...base, done: 800 }, 1000)).toEqual({
    bytesPerSecond: 0,
    secondsRemaining: undefined,
  });
  expect(meter.sample({ ...advance(100), done: 900 }, 2000)).toEqual({
    bytesPerSecond: 25,
    secondsRemaining: 2,
  });
});
test("unchanged revisions age a stalled transfer to zero without a fake ETA", () => {
  const meter = new SteamDownloadMeter();
  meter.sample(base, 0);
  for (let time = 1000; time <= 10000; time += 1000)
    meter.sample(advance(100), time);
  expect(meter.sample(advance(100), 11000)).toEqual({
    bytesPerSecond: 0,
    secondsRemaining: undefined,
  });
});
test("job, counter, total and clock resets discard old estimates", () => {
  for (const [next, time] of [
    [{ ...advance(200), job: "two" }, 2000],
    [advance(50), 2000],
    [{ ...advance(200), total: 2000 }, 2000],
    [advance(200), 20000],
    [advance(200), 500],
  ] as const) {
    const meter = new SteamDownloadMeter();
    meter.sample(base, 0);
    meter.sample(advance(100), 1000);
    expect(meter.sample(next, time)).toEqual({});
  }
});
test("errors, completion, cloud sync, old hosts and malformed samples never retain speed", () => {
  for (const next of [
    undefined,
    { ...base, busy: false },
    { ...base, stage: "syncing" },
    { ...base, downloadedBytes: null },
    { ...base, transferredBytes: undefined },
    { ...base, done: NaN },
    { ...base, total: Infinity },
    { ...base, transferredBytes: -1 },
  ]) {
    const meter = new SteamDownloadMeter();
    meter.sample(base, 0);
    meter.sample(advance(100), 1000);
    expect(meter.sample(next, 2000)).toEqual({});
    expect(meter.sample(advance(200), 3000)).toEqual({});
  }
});
test("completion has zero remaining time, even with no new network data", () => {
  const meter = new SteamDownloadMeter();
  meter.sample(base, 0);
  expect(meter.sample({ ...base, done: 1000 }, 1000)).toEqual({
    bytesPerSecond: 0,
    secondsRemaining: 0,
  });
});
test("speed and ETA formatting covers unavailable, stall, seconds, minutes and hours", () => {
  expect(steamSpeed()).toBe("计算速度…");
  expect(steamSpeed(Infinity)).toBe("计算速度…");
  expect(steamSpeed(0)).toBe("0 B/s");
  expect(steamSpeed(512)).toBe("512 B/s");
  expect(steamSpeed(2048)).toBe("2.0 KiB/s");
  expect(steamSpeed(2621440)).toBe("2.5 MiB/s");
  expect(steamEta()).toBe("剩余时间待估算");
  expect(steamEta(Infinity)).toBe("剩余时间待估算");
  expect(steamEta(0)).toBe("下载已完成");
  expect(steamEta(0.1)).toBe("剩余约 1 秒");
  expect(steamEta(70)).toBe("剩余约 2 分钟");
  expect(steamEta(3660)).toBe("剩余约 1 小时 1 分钟");
  expect(steamProgress({ ...base, total: Infinity })).toBe(undefined);
  expect(steamProgress({ ...base, done: NaN })).toBe(undefined);
});
