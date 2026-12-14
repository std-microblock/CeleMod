import type { DesktopPlatform } from "./tauri/window";

export type ModWarningAction = "install" | "enable";

/**
 * Mods the recommended list points out on Android. They are fine on desktop
 * but known to hurt frame rate on phones (Motion Smoothing lifts the internal
 * render target to 1080p and uncaps the frame rate).
 *
 * Keys are normalized with `normalizeModLookupName`.
 */
const ANDROID_DISCOURAGED_MODS = ["motionsmoothing"];

/** Folder, zip and package names all reach this check, so normalize loosely. */
export const normalizeModLookupName = (name: string) =>
  name
    .trim()
    .toLocaleLowerCase()
    .replace(/\.zip$/, "")
    .replace(/[\s_-]+/g, "");

export const isAndroidDiscouragedMod = (name: string) =>
  ANDROID_DISCOURAGED_MODS.includes(normalizeModLookupName(name));

/** Whether acting on any of these Mods needs the Android warning dialog. */
export const shouldWarnAndroidDiscouragedMod = (
  names: string | readonly string[],
  platform: DesktopPlatform,
) => {
  if (platform !== "android") return false;
  const list = typeof names === "string" ? [names] : names;
  return list.some(isAndroidDiscouragedMod);
};
