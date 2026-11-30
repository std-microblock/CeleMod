import { expect, test } from "vitest";
import { waitForCatalogDownload } from "./catalogDownload";

const never = () => Promise.resolve(false);
const always = () => Promise.resolve(true);
const noop = () => Promise.resolve();

test("returns immediately when no catalog download is running", async () => {
  let waits = 0;
  const settled = await waitForCatalogDownload(never, () => {
    waits += 1;
    return Promise.resolve();
  });
  expect(settled).toBe(true);
  expect(waits).toBe(0);
});

test("waits for a slow download to settle", async () => {
  let polls = 0;
  let waits = 0;
  const downloading = () => {
    polls += 1;
    return Promise.resolve(polls < 3);
  };
  const settled = await waitForCatalogDownload(downloading, () => {
    waits += 1;
    return Promise.resolve();
  });
  expect(settled).toBe(true);
  expect(polls).toBe(3);
  expect(waits).toBe(2);
});

test("gives up after the polling budget instead of hanging", async () => {
  let waits = 0;
  const settled = await waitForCatalogDownload(
    always,
    () => {
      waits += 1;
      return Promise.resolve();
    },
    4,
    25,
  );
  expect(settled).toBe(false);
  expect(waits).toBe(4);
});
