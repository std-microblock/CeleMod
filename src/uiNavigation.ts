import { useEffect } from "react";

export type NavigationDirection = "up" | "down" | "left" | "right";

export const NAVIGATION_DIRECTIONS: NavigationDirection[] = [
  "up",
  "down",
  "left",
  "right",
];

/**
 * 列表里可以拿到焦点的东西都打上这个标记。
 * 手柄导航只在这些元素之间移动，不会跑去点侧边栏。
 */
export const NAV_ITEM_SELECTOR = "[data-nav-item]";

/** 这些键交给列表自己做光标移动，别拿去滚页面 */
export const NAVIGATION_KEYS = [
  "ArrowUp",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
  "Home",
  "End",
];

export const DIRECTION_KEYS: Record<NavigationDirection, string> = {
  up: "ArrowUp",
  down: "ArrowDown",
  left: "ArrowLeft",
  right: "ArrowRight",
};

/** 摇杆推到这个幅度才算方向，免得手搭在上面就乱跳 */
export const STICK_DEADZONE = 0.6;
/** 按住方向后，自动重复前的等待 */
export const REPEAT_DELAY = 320;
/** 自动重复的间隔 */
export const REPEAT_INTERVAL = 110;

const BUTTON_THRESHOLD = 0.5;

const STANDARD_DPAD: Record<number, NavigationDirection> = {
  12: "up",
  13: "down",
  14: "left",
  15: "right",
};

const ACTIVATE_BUTTON = 0;
const CANCEL_BUTTON = 1;

export interface GamepadSnapshot {
  directions: NavigationDirection[];
  activate: boolean;
  cancel: boolean;
}

export interface DirectionRepeatState {
  fired: NavigationDirection[];
  nextFire: Record<NavigationDirection, number>;
}

interface GamepadLike {
  buttons: ArrayLike<{ pressed?: boolean; value?: number }>;
  axes: ArrayLike<number>;
}

const isHeld = (gamepad: GamepadLike, index: number) => {
  const button = gamepad.buttons[index];
  if (!button) return false;
  return Boolean(button.pressed) || (button.value ?? 0) > BUTTON_THRESHOLD;
};

export const readGamepadSnapshot = (
  gamepad: GamepadLike,
): GamepadSnapshot => {
  const directions = new Set<NavigationDirection>();
  for (const [index, direction] of Object.entries(STANDARD_DPAD)) {
    if (isHeld(gamepad, Number(index))) directions.add(direction);
  }
  const axisX = gamepad.axes[0] ?? 0;
  const axisY = gamepad.axes[1] ?? 0;
  if (axisY <= -STICK_DEADZONE) directions.add("up");
  if (axisY >= STICK_DEADZONE) directions.add("down");
  if (axisX <= -STICK_DEADZONE) directions.add("left");
  if (axisX >= STICK_DEADZONE) directions.add("right");

  return {
    directions: NAVIGATION_DIRECTIONS.filter((direction) =>
      directions.has(direction),
    ),
    activate: isHeld(gamepad, ACTIVATE_BUTTON),
    cancel: isHeld(gamepad, CANCEL_BUTTON),
  };
};

export const emptyRepeatState = (): DirectionRepeatState => ({
  fired: [],
  nextFire: { up: 0, down: 0, left: 0, right: 0 },
});

/** 按下立刻走一步，按住才节流重复；松开会清掉计时 */
export const stepDirectionRepeat = (
  directions: NavigationDirection[],
  state: DirectionRepeatState,
  now: number,
): DirectionRepeatState => {
  const fired: NavigationDirection[] = [];
  const nextFire = { ...state.nextFire };
  for (const direction of directions) {
    const due = nextFire[direction];
    if (!due) {
      fired.push(direction);
      nextFire[direction] = now + REPEAT_DELAY;
    } else if (now >= due) {
      fired.push(direction);
      nextFire[direction] = now + REPEAT_INTERVAL;
    }
  }
  for (const direction of NAVIGATION_DIRECTIONS) {
    if (!directions.includes(direction)) nextFire[direction] = 0;
  }
  return { fired, nextFire };
};

let suspended = false;

/** 录键的时候要关掉导航，否则合成的方向键会被当成手柄按键记下来 */
export const suspendGamepadNavigation = (value: boolean) => {
  suspended = value;
};

const focusedElement = (): HTMLElement | null => {
  if (typeof document === "undefined") return null;
  const element = document.activeElement as HTMLElement | null;
  return element && element !== document.body ? element : null;
};

export const isNavigationItem = (element: Element | null): boolean =>
  Boolean(element?.closest(NAV_ITEM_SELECTOR));

/** 光标在行内输入框里时，方向键应该先走出输入框而不是挪光标 */
export const isTextEntryTarget = (target: EventTarget | null): boolean => {
  const element = target as HTMLElement | null;
  if (!element || element.nodeType !== 1) return false;
  if (element.isContentEditable) return true;
  if (element.tagName === "TEXTAREA") return true;
  if (element.tagName !== "INPUT") return false;
  const type = (element as HTMLInputElement).type;
  return !/^(button|checkbox|radio|range|color|file|submit|reset)$/i.test(type);
};

export const firstNavigationItem = (
  root?: Element | null,
): HTMLElement | null => {
  if (typeof document === "undefined") return null;
  const scope = root ?? document;
  const items = Array.from(
    scope.querySelectorAll<HTMLElement>(NAV_ITEM_SELECTOR),
  );
  for (const item of items) {
    if (item.offsetParent !== null || item === document.activeElement)
      return item;
  }
  return items[0] ?? null;
};

export const focusFirstNavigationItem = (root?: Element | null) => {
  firstNavigationItem(root)?.focus();
};

const dispatchKey = (key: string) => {
  const target = (focusedElement() ?? document.body) as HTMLElement;
  target.dispatchEvent(
    new KeyboardEvent("keydown", {
      key,
      code: key,
      bubbles: true,
      cancelable: true,
    }),
  );
};

export const sendNavigationDirection = (direction: NavigationDirection) => {
  const focus = focusedElement();
  if (!focus) focusFirstNavigationItem();
  else if (
    !isNavigationItem(focus) &&
    !isTextEntryTarget(focus) &&
    !focus.closest('.popup-container, [role="dialog"]')
  ) {
    // 刚切完页面时焦点还在侧边栏，先把它送进当前页的列表
    focusFirstNavigationItem(focus.closest("[data-nav-scope]"));
  }
  dispatchKey(DIRECTION_KEYS[direction]);
};

/**
 * 全局手柄导航：D-pad / 左摇杆 → 方向键，A → 点击当前焦点，B → Esc。
 * 只合成键盘事件，具体怎么动交给各个列表自己处理。
 */
export const useGamepadNavigation = () => {
  useEffect(() => {
    if (typeof navigator === "undefined" || !navigator.getGamepads) return;
    let frame = 0;
    let repeatState = emptyRepeatState();
    let activateHeld = false;
    let cancelHeld = false;

    const reset = () => {
      repeatState = emptyRepeatState();
      activateHeld = false;
      cancelHeld = false;
    };

    const poll = (time: number) => {
      frame = requestAnimationFrame(poll);
      if (suspended || document.hidden) {
        reset();
        return;
      }
      const gamepad = [...(navigator.getGamepads() ?? [])].find(Boolean);
      if (!gamepad) {
        reset();
        return;
      }

      const snapshot = readGamepadSnapshot(gamepad);
      repeatState = stepDirectionRepeat(snapshot.directions, repeatState, time);
      const direction = repeatState.fired.at(-1);
      if (direction) sendNavigationDirection(direction);

      if (snapshot.activate && !activateHeld)
        (focusedElement() ?? firstNavigationItem())?.click();
      if (snapshot.cancel && !cancelHeld) dispatchKey("Escape");
      activateHeld = snapshot.activate;
      cancelHeld = snapshot.cancel;
    };

    frame = requestAnimationFrame(poll);
    return () => cancelAnimationFrame(frame);
  }, []);
};
