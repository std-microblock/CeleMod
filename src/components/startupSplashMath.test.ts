import { describe, expect, it } from "vitest";
import {
  SPLASH_ROLL_DURATION_MS,
  SPLASH_SPIN_SPEED_DEG_PER_SEC,
  computeNextFrontAngleY,
  computeRollFrame,
  computeSpinState,
} from "./startupSplashMath";

describe("startupSplashMath", () => {
  it("preserves exact continuity at progress = 0", () => {
    const start = computeSpinState(0.73);
    const targetAngleY = computeNextFrontAngleY(start.angleY);
    const frame = computeRollFrame({
      progress: 0,
      start,
      targetAngleY,
      dx: -320,
      dy: -210,
      targetScale: 0.8,
    });

    expect(frame.x).toBe(0);
    expect(frame.y).toBe(start.bobY);
    expect(frame.scale).toBe(1);
    expect(frame.angleY).toBe(start.angleY);
    expect(frame.tiltX).toBe(start.tiltX);
    expect(frame.rollZ).toBe(0);
    expect(frame.depth).toBe(1);
    expect(frame.backdropOpacity).toBe(1);
    expect(frame.chromeOpacity).toBe(1);
    expect(frame.shadowOpacity).toBe(start.shadowOpacity);
  });

  it("lands cleanly on target rect, upright and front-facing at progress = 1", () => {
    const start = computeSpinState(1.42);
    const targetAngleY = computeNextFrontAngleY(start.angleY);
    const frame = computeRollFrame({
      progress: 1,
      start,
      targetAngleY,
      dx: -280,
      dy: -195,
      targetScale: 0.8,
    });

    expect(Math.abs(frame.x - -280) < 1e-6).toBeTruthy();
    expect(Math.abs(frame.y - -195) < 1e-6).toBeTruthy();
    expect(Math.abs(frame.scale - 0.8) < 1e-6).toBeTruthy();
    expect(frame.angleY % 360).toBe(0);
    expect(frame.tiltX).toBe(0);
    expect(frame.rollZ).toBe(-360);
    expect(frame.depth).toBe(0);
    expect(frame.backdropOpacity).toBe(0);
    expect(frame.chromeOpacity).toBe(0);
    expect(frame.shadowOpacity).toBe(0);
  });

  it("keeps Y-rotation monotonic with C1 angular velocity continuity across all start phases", () => {
    const durationSec = SPLASH_ROLL_DURATION_MS / 1000;
    const eps = 1e-4;

    for (let deg = 0; deg < 720; deg += 37) {
      const start = computeSpinState(deg / SPLASH_SPIN_SPEED_DEG_PER_SEC);
      const targetAngleY = computeNextFrontAngleY(start.angleY);

      const f0 = computeRollFrame({
        progress: 0,
        start,
        targetAngleY,
        dx: -240,
        dy: -180,
        targetScale: 0.8,
        durationSec,
      });
      const fEps = computeRollFrame({
        progress: eps,
        start,
        targetAngleY,
        dx: -240,
        dy: -180,
        targetScale: 0.8,
        durationSec,
      });
      const initialAngularVel = (fEps.angleY - f0.angleY) / (eps * durationSec);
      expect(Math.abs(initialAngularVel - SPLASH_SPIN_SPEED_DEG_PER_SEC) < 1.5, `expected initial angular velocity ~${SPLASH_SPIN_SPEED_DEG_PER_SEC}, got ${initialAngularVel}`).toBeTruthy();

      let prevAngle = f0.angleY;
      for (let i = 1; i <= 50; i++) {
        const frame = computeRollFrame({
          progress: i / 50,
          start,
          targetAngleY,
          dx: -240,
          dy: -180,
          targetScale: 0.8,
          durationSec,
        });
        expect(frame.angleY >= prevAngle - 1e-9, `angleY reversed at step ${i} for start ${deg}`).toBeTruthy();
        prevAngle = frame.angleY;
      }
      expect(prevAngle).toBe(targetAngleY);
    }
  });

  it("keeps trajectory within the bounding box between start and target (never clips above header)", () => {
    const start = computeSpinState(0.5);
    const targetAngleY = computeNextFrontAngleY(start.angleY);
    const dx = -300;
    const dy = -220;
    const minY = Math.min(start.bobY, dy);
    const maxY = Math.max(start.bobY, dy);
    const minX = Math.min(0, dx);
    const maxX = Math.max(0, dx);

    for (let i = 0; i <= 40; i++) {
      const frame = computeRollFrame({
        progress: i / 40,
        start,
        targetAngleY,
        dx,
        dy,
        targetScale: 0.8,
      });
      expect(frame.x >= minX - 1e-6 && frame.x <= maxX + 1e-6).toBeTruthy();
      expect(frame.y >= minY - 1e-6 && frame.y <= maxY + 1e-6).toBeTruthy();
    }
  });

  it("rolls clockwise when target is to the right", () => {
    const start = computeSpinState(0.2);
    const targetAngleY = computeNextFrontAngleY(start.angleY);
    const frame = computeRollFrame({
      progress: 1,
      start,
      targetAngleY,
      dx: 120,
      dy: -100,
      targetScale: 0.8,
    });
    expect(frame.rollZ).toBe(360);
  });
});
