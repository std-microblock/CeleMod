import { useContext } from "react";
import _i18n from "src/i18n";
import {
  shouldWarnAndroidDiscouragedMod,
  type ModWarningAction,
} from "../modWarnings";
import { detectDesktopPlatform } from "../tauri/window";
import { PopupContext, createPopup } from "./Popup";

const AndroidModWarningDialog = ({
  action,
  onAnswer,
}: {
  action: ModWarningAction;
  onAnswer: (confirmed: boolean) => void;
}) => {
  const popup = useContext(PopupContext);
  const answer = (confirmed: boolean) => {
    popup.hide();
    onAnswer(confirmed);
  };

  return (
    <div className="popup-content android-mod-warning-popup">
      <div className="title">
        {action === "install"
          ? _i18n.t("安卓上不推荐安装 Motion Smoothing")
          : _i18n.t("安卓上不推荐启用 Motion Smoothing")}
      </div>
      <div className="content">
        <p>
          {_i18n.t(
            "Motion Smoothing 会把游戏内部的渲染分辨率提升到 1080p 并解锁帧率限制，在手机上会大幅降低帧率，导致明显掉帧和卡顿。",
          )}
        </p>
        <p>
          {action === "install"
            ? _i18n.t("建议保持不安装。仍要继续安装吗？")
            : _i18n.t("建议保持禁用，或者直接卸载。仍要继续启用吗？")}
        </p>
      </div>
      <div className="buttons">
        <button onClick={() => answer(false)}>{_i18n.t("取消")}</button>
        <button
          className="android-mod-warning-confirm"
          onClick={() => answer(true)}
        >
          {action === "install" ? _i18n.t("仍然安装") : _i18n.t("仍然启用")}
        </button>
      </div>
    </div>
  );
};

/**
 * Asks before installing or enabling a Mod that is discouraged on Android.
 * Resolves true when the action may go ahead (always true off Android or for
 * any other Mod).
 */
export const confirmAndroidDiscouragedMod = (
  names: string | readonly string[],
  action: ModWarningAction,
): Promise<boolean> => {
  if (!shouldWarnAndroidDiscouragedMod(names, detectDesktopPlatform())) {
    return Promise.resolve(true);
  }
  return new Promise<boolean>((resolve) => {
    createPopup(
      () => <AndroidModWarningDialog action={action} onAnswer={resolve} />,
      { cancelable: false },
    );
  });
};
