import { expect, test } from "vitest";
import { resolveModRowMenuLayout } from "./modRowMenuPlacement";

test("opens downwards, uncapped, when the menu fits below the row", () => {
  expect(
    resolveModRowMenuLayout({
      anchorTop: 140,
      anchorBottom: 166,
      menuHeight: 140,
      boundsTop: 0,
      boundsBottom: 600,
    }),
  ).toEqual({ placement: "down", maxHeight: null });
});

test("flips upwards when the row is at the bottom edge of the list", () => {
  expect(
    resolveModRowMenuLayout({
      anchorTop: 370,
      anchorBottom: 396,
      menuHeight: 140,
      boundsTop: 0,
      boundsBottom: 400,
    }),
  ).toEqual({ placement: "up", maxHeight: null });
});

test("caps the height to the roomier side when neither side fits", () => {
  // Middle of a very short list: above has 123px, below 115px -> up, capped.
  expect(
    resolveModRowMenuLayout({
      anchorTop: 257,
      anchorBottom: 283,
      menuHeight: 140,
      boundsTop: 132,
      boundsBottom: 400,
    }),
  ).toEqual({ placement: "up", maxHeight: 123 });
  // Nothing below at all: stay downwards and cap instead of flipping.
  expect(
    resolveModRowMenuLayout({
      anchorTop: 120,
      anchorBottom: 146,
      menuHeight: 140,
      boundsTop: 100,
      boundsBottom: 250,
    }),
  ).toEqual({ placement: "down", maxHeight: 102 });
});

test("accounts for the gap between the trigger and the menu", () => {
  const base = {
    anchorTop: 250,
    anchorBottom: 276,
    boundsTop: 0,
    boundsBottom: 420,
  };
  // 142px below minus the 2px gap fits a 140px menu, not a 143px one.
  expect(resolveModRowMenuLayout({ ...base, menuHeight: 140 })).toEqual({
    placement: "down",
    maxHeight: null,
  });
  expect(resolveModRowMenuLayout({ ...base, menuHeight: 143 })).toEqual({
    placement: "up",
    maxHeight: null,
  });
});
