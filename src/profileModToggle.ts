import type { Content } from "./api/wegfan";
import type { ModBlacklistProfile } from "./ipc/blacklist";
import { rpc } from "./rpc";
import { useAppStore, type BackendModInfo } from "./states";
import { selectRepresentativeInstalledMods } from "./stores/manage";

const normalizeModName = (name: string) => name.trim().toLowerCase();

/** Installed files declaring a Mod name (the backend compares names loosely). */
export const installedFilesOfMod = (
  installedMods: readonly BackendModInfo[],
  name: string,
): BackendModInfo[] => {
  const key = normalizeModName(name);
  if (!key) return [];
  return installedMods.filter((mod) => normalizeModName(mod.name) === key);
};

/**
 * Whether a Mod is enabled in a profile: its name is in `enabled_mods` and at
 * least one of its installed files is not held back by `disabled_files` (the
 * duplicate-Mod exclusions).
 */
export const isModEnabledInProfile = (
  profile: ModBlacklistProfile | null | undefined,
  installedMods: readonly BackendModInfo[],
  name: string,
): boolean => {
  if (!profile) return false;
  const key = normalizeModName(name);
  if (!profile.enabled_mods.some((mod) => normalizeModName(mod) === key)) {
    return false;
  }
  const disabledFiles = new Set(
    (profile.disabled_files ?? []).map((file) => file.toLowerCase()),
  );
  return installedFilesOfMod(installedMods, name).some(
    (mod) => !disabledFiles.has(mod.file.toLowerCase()),
  );
};

/** Always-on Mods are matched by file, so a renamed Mod stays always on. */
export const isAlwaysOnMod = (
  installedMods: readonly BackendModInfo[],
  alwaysOnMods: readonly string[],
  name: string,
): boolean => {
  const files = new Set(
    installedFilesOfMod(installedMods, name).map((mod) => mod.file),
  );
  if (files.size === 0) return false;
  return alwaysOnMods.some((alwaysOnName) =>
    installedFilesOfMod(installedMods, alwaysOnName).some((mod) =>
      files.has(mod.file),
    ),
  );
};

/**
 * Local profile state after toggling one Mod.  `switchedFiles` are the files
 * the switch RPC actually wrote:
 *  - profile mode: `switch_mod_profile_mods` lifts the duplicate exclusions
 *    only when the Mod has a single installed file, and never adds exclusions;
 *  - direct mode (`blacklist.txt`): enabling clears the switched files from
 *    `disabled_files`, disabling appends them.
 */
export const nextProfileAfterModToggle = ({
  profile,
  name,
  enabled,
  profileEnabled,
  switchedFiles,
}: {
  profile: ModBlacklistProfile;
  name: string;
  enabled: boolean;
  profileEnabled: boolean;
  switchedFiles: readonly string[];
}): ModBlacklistProfile => {
  const key = normalizeModName(name);
  const switchedKeys = new Set(
    switchedFiles.map((file) => file.toLowerCase()),
  );
  const disabledFiles = profile.disabled_files ?? [];
  if (enabled) {
    return {
      ...profile,
      enabled_mods: profile.enabled_mods.some(
        (mod) => normalizeModName(mod) === key,
      )
        ? [...profile.enabled_mods]
        : [...profile.enabled_mods, name],
      disabled_files: disabledFiles.filter(
        (file) => !switchedKeys.has(file.toLowerCase()),
      ),
    };
  }
  return {
    ...profile,
    enabled_mods: profile.enabled_mods.filter(
      (mod) => normalizeModName(mod) !== key,
    ),
    disabled_files: profileEnabled
      ? [...disabledFiles]
      : [...new Set([...disabledFiles, ...switchedFiles])],
  };
};

/** Installed Mod names a download/search submission would install. */
export const installedModNamesForContent = (
  content: Pick<Content, "gameBananaId" | "name" | "files">,
  installedMods: readonly { game_banana_id?: number; name: string }[],
): string[] => {
  const contentModNames = new Set<string>();
  for (const file of content.files ?? []) {
    for (const mod of file.mods ?? []) {
      const key = normalizeModName(mod.name);
      if (key) contentModNames.add(key);
    }
  }
  const names: string[] = [];
  for (const installed of installedMods) {
    const sameGameBananaId =
      typeof content.gameBananaId === "number" &&
      content.gameBananaId > 0 &&
      installed.game_banana_id === content.gameBananaId;
    if (
      sameGameBananaId ||
      contentModNames.has(normalizeModName(installed.name))
    ) {
      names.push(installed.name);
    }
  }
  return names;
};

let pendingToggle: Promise<void> = Promise.resolve();

/**
 * Toggles one installed Mod in the profile selected in Manage (`currentProfileName`
 * — the same selection the Manage page's switches act on, not the profiles
 * enabled on Home).  RPCs are queued so two quick clicks on different cards
 * cannot interleave their profile writes.
 */
export const setModEnabledInCurrentProfile = (
  name: string,
  enabled: boolean,
): Promise<void> => {
  const run = pendingToggle.then(
    () => applyModToggle(name, enabled),
    () => applyModToggle(name, enabled),
  );
  pendingToggle = run.catch(() => undefined);
  return run;
};

const applyModToggle = async (name: string, enabled: boolean) => {
  const state = useAppStore.getState();
  const gamePath = state.gamePath;
  if (!gamePath) throw new Error("game path not set");
  const installed = installedFilesOfMod(state.installedMods, name);
  if (installed.length === 0) return;
  const modName = installed[0].name;
  if (
    !enabled &&
    isAlwaysOnMod(state.installedMods, state.alwaysOnMods, modName)
  ) {
    return;
  }
  const profile = state.profiles.find(
    (item) => item.name === state.currentProfileName,
  );
  if (!profile) throw new Error("No CeleMod Profile is available");

  const installedFiles = [
    ...new Set(installed.map((mod) => mod.file)),
  ];
  const representative =
    selectRepresentativeInstalledMods({
      installedMods: state.installedMods,
      enabledNames: new Set(profile.enabled_mods ?? []),
      disabledFiles: profile.disabled_files ?? [],
    }).find((mod) => normalizeModName(mod.name) === normalizeModName(modName))
      ?.file ?? installed[0].file;

  let switchedFiles: string[];
  if (state.profileEnabled) {
    const result = (await rpc.invoke("switch_mod_profile_mods", {
      gamePath,
      profileName: profile.name,
      modNames: JSON.stringify([modName]),
      enabled,
    })) as string;
    if (result !== "Success") throw new Error(result);
    switchedFiles =
      enabled && installedFiles.length === 1 ? installedFiles : [];
  } else {
    switchedFiles = enabled ? [representative] : installedFiles;
    const result = (await rpc.invoke("switch_direct_blacklist", {
      gamePath,
      modFiles: JSON.stringify(switchedFiles),
      enabled,
    })) as string;
    if (result !== "Success") throw new Error(result);
  }

  const latest = useAppStore.getState();
  const latestProfile =
    latest.profiles.find((item) => item.name === profile.name) ?? profile;
  const nextProfile = nextProfileAfterModToggle({
    profile: latestProfile,
    name: modName,
    enabled,
    profileEnabled: latest.profileEnabled,
    switchedFiles,
  });
  latest.setCurrentProfile(nextProfile);
  latest.setProfilesCallback((profiles) =>
    profiles.map((item) =>
      item.name === nextProfile.name ? nextProfile : item,
    ),
  );

  if (latest.profileEnabled) {
    const profileNames = latest.activeProfileNames.length
      ? latest.activeProfileNames
      : [profile.name];
    const applyResult = (await rpc.invoke("apply_mod_profiles", {
      gamePath,
      profileNames: JSON.stringify(profileNames),
      alwaysOnMods: JSON.stringify(latest.alwaysOnMods),
    })) as string;
    if (applyResult !== "Success") throw new Error(applyResult);
  }
};
