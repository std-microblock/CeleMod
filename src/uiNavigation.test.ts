import { expect, test } from "vitest";
import {
  REPEAT_DELAY,
  REPEAT_INTERVAL,
  STICK_DEADZONE,
  emptyRepeatState,
  readGamepadSnapshot,
  stepDirectionRepeat,
} from "./uiNavigation";

const gamepad = ({
  buttons = {},
  axes = [0, 0, 0, 0],
}: {
  buttons?: Record<number, boolean>;
  axes?: number[];
}) => ({
  buttons: Array.from({ length: 17 }, (_, index) => ({
    pressed: Boolean(buttons[index]),
    value: buttons[index] ? 1 : 0,
  })),
  axes,
});

test("reads the D-pad as directions", () => {
  expect(readGamepadSnapshot(gamepad({ buttons: { 13: true } })).directions).toEqual([
    "down",
  ]);
  expect(
    readGamepadSnapshot(gamepad({ buttons: { 12: true, 14: true } })).directions,
  ).toEqual(["up", "left"]);
});

test("reads the left stick past the deadzone as directions", () => {
  const snapshot = readGamepadSnapshot(
    gamepad({ axes: [STICK_DEADZONE + 0.1, -(STICK_DEADZONE + 0.1), 0, 0] }),
  );
  expect(snapshot.directions).toEqual(["up", "right"]);
});

test("ignores stick noise inside the deadzone", () => {
  const snapshot = readGamepadSnapshot(
    gamepad({ axes: [STICK_DEADZONE - 0.1, 0.2, 0, 0] }),
  );
  expect(snapshot.directions).toEqual([]);
});

test("maps A to activate and B to cancel", () => {
  expect(readGamepadSnapshot(gamepad({ buttons: { 0: true } })).activate).toBe(
    true,
  );
  expect(readGamepadSnapshot(gamepad({ buttons: { 1: true } })).cancel).toBe(
    true,
  );
});

test("fires once on press, then repeats after the delay and interval", () => {
  const pressed = stepDirectionRepeat(["down"], emptyRepeatState(), 1000);
  expect(pressed.fired).toEqual(["down"]);

  const tooSoon = stepDirectionRepeat(["down"], pressed, 1000 + REPEAT_DELAY - 1);
  expect(tooSoon.fired).toEqual([]);

  const repeated = stepDirectionRepeat(["down"], tooSoon, 1000 + REPEAT_DELAY);
  expect(repeated.fired).toEqual(["down"]);

  const next = stepDirectionRepeat(
    ["down"],
    repeated,
    1000 + REPEAT_DELAY + REPEAT_INTERVAL,
  );
  expect(next.fired).toEqual(["down"]);
});

test("releasing a direction clears its timer so the next press fires at once", () => {
  const held = stepDirectionRepeat(["up"], emptyRepeatState(), 500);
  const released = stepDirectionRepeat([], held, 520);
  expect(released.fired).toEqual([]);
  expect(released.nextFire.up).toBe(0);

  const again = stepDirectionRepeat(["up"], released, 530);
  expect(again.fired).toEqual(["up"]);
});
