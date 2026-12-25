import { useState } from "react";
import _i18n from "src/i18n";
import {
  installedFilesOfMod,
  isAlwaysOnMod,
  isModEnabledInProfile,
  setModEnabledInCurrentProfile,
} from "../profileModToggle";
import {
  useAlwaysOnMods,
  useCurrentBlacklistProfile,
  useInstalledMods,
} from "../states";
import { confirmAndroidDiscouragedMod } from "./ModWarningPopup";
import "./ProfileModSwitch.scss";

/**
 * Shows whether an installed Mod is on in the profile selected in Manage and
 * toggles it right there (`currentProfileName`), so the download pages do not
 * need a detour through the Manage list.
 */
export const ProfileModSwitch = ({
  modName,
  className,
}: {
  modName: string;
  className?: string;
}) => {
  const { installedMods } = useInstalledMods();
  const [alwaysOnMods] = useAlwaysOnMods();
  const { currentProfile } = useCurrentBlacklistProfile();
  const [busy, setBusy] = useState(false);

  if (!currentProfile) return null;
  if (installedFilesOfMod(installedMods, modName).length === 0) return null;

  const alwaysOn = isAlwaysOnMod(installedMods, alwaysOnMods, modName);
  const enabled = isModEnabledInProfile(currentProfile, installedMods, modName);
  const label = alwaysOn
    ? _i18n.t("始终开启")
    : enabled
      ? _i18n.t("已启用")
      : _i18n.t("已禁用");
  const title = alwaysOn
    ? _i18n.t("始终开启的 Mod 不会被状态开关关掉")
    : enabled
      ? _i18n.t("点击在当前预设中禁用")
      : _i18n.t("点击在当前预设中启用");

  return (
    <button
      type="button"
      role="switch"
      aria-checked={enabled}
      aria-label={`${modName} ${label}`}
      title={title}
      disabled={busy || alwaysOn}
      className={`profile-mod-switch${
        alwaysOn ? " always" : enabled ? " enabled" : ""
      }${className ? ` ${className}` : ""}`}
      onClick={(event) => {
        event.stopPropagation();
        if (busy || alwaysOn) return;
        const nextEnabled = !enabled;
        setBusy(true);
        void (async () => {
          if (
            nextEnabled &&
            !(await confirmAndroidDiscouragedMod(modName, "enable"))
          ) {
            return;
          }
          await setModEnabledInCurrentProfile(modName, nextEnabled);
        })()
          .catch(console.error)
          .finally(() => setBusy(false));
      }}
    >
      {label}
    </button>
  );
};
