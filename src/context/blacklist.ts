import {
  adoptUntrackedMods,
  initAlwaysOnMods,
  reloadBlacklistState,
  useAlwaysOnMods,
  useAppStore,
  useCurrentBlacklistProfile,
  useGamePath,
} from "src/states";
import { rpc } from "../rpc";

export const createBlacklistContext = () => {
  const {
    setProfiles,
    setCurrentProfileName,
    setCurrentProfile,
    setActiveProfileNames,
  } = useCurrentBlacklistProfile();

  initAlwaysOnMods();
  const [alwaysOnMods] = useAlwaysOnMods();
  const [gamePath] = useGamePath();

  const ctx = {
    switchProfile: async (name: string) => {
      // Adopt Mods that arrived while CeleMod was not looking, otherwise
      // applying the profile would disable them.
      await adoptUntrackedMods(gamePath, useAppStore.getState().profiles, [
        name,
      ]);
      const result = await (rpc.invoke("apply_mod_profiles", { gamePath, profileNames: JSON.stringify([name]), alwaysOnMods: JSON.stringify(alwaysOnMods) }) as Promise<string>);
      if (result !== "Success") throw new Error(result);
      await reloadBlacklistState(gamePath);
    },
    setActiveProfiles: async (names: string[]) => {
      await adoptUntrackedMods(
        gamePath,
        useAppStore.getState().profiles,
        names,
      );
      const result = await (rpc.invoke("apply_mod_profiles", { gamePath, profileNames: JSON.stringify(names), alwaysOnMods: JSON.stringify(alwaysOnMods) }) as Promise<string>);
      if (result !== "Success") throw new Error(result);
      setActiveProfileNames(names);
      await reloadBlacklistState(gamePath);
    },
    setModsEnabled: async (
      mods: { name: string; file: string }[],
      enabled: boolean,
    ) => {
      if (mods.length === 0) return;
      const state = useAppStore.getState();
      const targetGamePath = state.gamePath || gamePath;
      const targetAlwaysOnMods = state.alwaysOnMods;
      const effectiveMods = enabled
        ? mods
        : mods.filter((mod) => !targetAlwaysOnMods.includes(mod.name));
      if (effectiveMods.length === 0) return;

      if (!state.profileEnabled) {
        const result = await (rpc.invoke("switch_direct_blacklist", { gamePath: targetGamePath, modFiles: JSON.stringify(effectiveMods.map((mod) => mod.file)), enabled }) as Promise<string>);
        if (result !== "Success") throw new Error(result);
        const directProfile = state.currentProfile ?? {
          name: "blacklist.txt",
          enabled_mods: [],
        };
        const names = new Set(effectiveMods.map((mod) => mod.name));
        const files = effectiveMods.map((mod) => mod.file);
        const fileKeys = new Set(files.map((file) => file.toLocaleLowerCase()));
        const nextProfile = {
          ...directProfile,
          enabled_mods: enabled
            ? [...new Set([...directProfile.enabled_mods, ...names])]
            : directProfile.enabled_mods.filter((name) => !names.has(name)),
          disabled_files: enabled
            ? (directProfile.disabled_files ?? []).filter(
                (file) => !fileKeys.has(file.toLocaleLowerCase()),
              )
            : [...new Set([...(directProfile.disabled_files ?? []), ...files])],
        };
        setCurrentProfileName(nextProfile.name);
        setCurrentProfile(nextProfile);
        setProfiles([nextProfile]);
        return;
      }

      const targetProfile =
        state.profiles.find(
          (profile) => profile.name === state.currentProfileName,
        ) ?? state.profiles[0];
      if (!targetProfile) throw new Error("No CeleMod Profile is available");
      await adoptUntrackedMods(targetGamePath, state.profiles, [
        targetProfile.name,
      ]);
      const result = await (rpc.invoke("switch_mod_profile_mods", { gamePath: targetGamePath, profileName: targetProfile.name, modNames: JSON.stringify(effectiveMods.map((mod) => mod.name)), enabled }) as Promise<string>);
      if (result !== "Success") throw new Error(result);

      const activeNames = state.activeProfileNames.length
        ? state.activeProfileNames
        : [targetProfile.name];
      const applyResult = await (rpc.invoke("apply_mod_profiles", { gamePath: targetGamePath, profileNames: JSON.stringify(activeNames), alwaysOnMods: JSON.stringify(targetAlwaysOnMods) }) as Promise<string>);
      if (applyResult !== "Success") throw new Error(applyResult);
      await reloadBlacklistState(targetGamePath);
    },
  };

  return ctx;
};
