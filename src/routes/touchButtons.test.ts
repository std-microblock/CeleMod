import { expect, test } from "vitest";
import {
  actionKey,
  supportsTouch,
  toggleTouchAction,
  touchButtonError,
  TOUCH_ICONS,
} from "./touchButtons";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";
import { TouchButtonIcon } from "./TouchButtonIcon";

const chat = {
  source: "MiaoNet",
  actionPath: "/ChatButton",
  format: "standard",
};
const tool = { source: "Tools", actionPath: "/ChatButton", format: "standard" };
test("selection identifies source/path/format, supports multiple actions, and never changes the original", () => {
  const original = [chat];
  const combo = toggleTouchAction(original, tool);
  expect(combo.length).toBe(2);
  expect(original.length).toBe(1);
  expect(toggleTouchAction(combo, chat)).toEqual([tool]);
  expect(actionKey(chat)).not.toBe(actionKey(tool));
});
test("supported actions do not require physical key bindings", () => {
  expect(supportsTouch(chat)).toBeTruthy();
  expect(supportsTouch({
      source: "Celeste",
      actionPath: "/Jump",
      format: "vanilla",
    })).toBeTruthy();
  expect(!supportsTouch({ ...chat, format: "legacyChord" })).toBeTruthy();
  expect(!supportsTouch({
      source: "Celeste",
      actionPath: "/Left",
      format: "vanilla",
    })).toBeTruthy();
});
test("button validation rejects empty labels/actions and excessive groups", () => {
  const button = { id: "one", label: "聊天", enabled: true, actions: [chat] };
  expect(touchButtonError(button)).toBe("");
  for (const change of [
    { label: " " },
    { label: "a".repeat(17) },
    { label: "bad\nname" },
    { actions: [] },
    { actions: Array(17).fill(chat) },
  ])
    expect(touchButtonError({ ...button, ...change })).toBeTruthy();
});
test("all selectable icons render a preview, with backwards-compatible text fallback", () => {
  for (const [icon] of TOUCH_ICONS) {
    const html = renderToStaticMarkup(
      createElement(TouchButtonIcon, { icon, label: "Test" }),
    );
    expect(html.includes(icon === "NONE" ? "Test" : "<svg"), icon).toBeTruthy();
  }
  expect(renderToStaticMarkup(
      createElement(TouchButtonIcon, { label: "Old" }),
    ).includes("Old")).toBeTruthy();
});
