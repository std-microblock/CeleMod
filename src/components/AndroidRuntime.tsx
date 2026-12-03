import { useEffect, useState } from "react";
import {
  useAutoDisableNewMods,
  useGamePath,
  reloadBlacklistState,
} from "../states";
import { useGlobalContext } from "../App";
import { showLocalPackageInstaller } from "./DropInstaller";
import { Icon } from "./Icon";
import { SteamAccount } from "./SteamAccount";
import { AndroidLogs } from "./AndroidLogs";
import { selectGamePath } from "../utils";
import { rpc } from "../rpc";

type RuntimeSettings = {
  gameRoot: string;
  runtime: string;
  joystick: boolean;
  gameRumble: boolean;
};

export function AndroidRuntime() {
  const [gamePath, setGamePath] = useGamePath();
  const [autoDisable] = useAutoDisableNewMods();
  const ctx = useGlobalContext();
  const [settings, setSettings] = useState<RuntimeSettings>();
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    (rpc.invoke("android_runtime_settings") as Promise<RuntimeSettings>)
      .then(setSettings)
      .catch((e) => setError(String(e)));
  }, []);
  async function update(key: "joystick" | "gameRumble", value: boolean) {
    if (!settings) return;
    setSaving(true);
    setError("");
    try {
      setSettings(
        await (rpc.invoke("android_runtime_settings", {
          [key]: value,
        }) as Promise<RuntimeSettings>),
      );
    } catch (e) {
      setError(String(e));
    } finally {
      setSaving(false);
    }
  }
  async function importGameDirectory() {
    setSaving(true);
    setError("");
    try {
      await selectGamePath(setGamePath);
    } catch (e) {
      setError(String(e));
    } finally {
      setSaving(false);
    }
  }
  async function importPackage() {
    setSaving(true);
    setError("");
    try {
      const selected = await (rpc.invoke("android_pick_package") as Promise<{ path: string } | null>);
      if (selected)
        showLocalPackageInstaller(
          [selected.path],
          gamePath,
          autoDisable,
          () => {
            void ctx.modManage.reloadMods().catch(console.error);
            void reloadBlacklistState(gamePath).catch(console.error);
            ctx.everest.updateEverestVersion();
          },
        );
    } catch (e) {
      setError(String(e));
    } finally {
      setSaving(false);
    }
  }
  return (
    <>
      <SteamAccount />
      <section className="settings-section android-runtime">
        <div className="settings-section-title">
          <Icon name="settings" />
          <span>Android 游戏运行时</span>
        </div>
        <div className="settings-card">
          <AndroidLogs />
          <div className="theme-setting">
            <div className="setting-description">
              <strong>{settings?.runtime ?? "正在读取运行时…"}</strong>
              <small>
                应用不含游戏资源。可直接从本地文件导入 Celeste
                游戏目录，或将游戏放入下方目录的子文件夹后返回主页选择。
              </small>
              <code>{settings?.gameRoot}</code>
            </div>
            <button
              disabled={saving}
              onClick={() => void importGameDirectory()}
            >
              导入游戏目录
            </button>
            <button
              disabled={!gamePath || saving}
              onClick={() => void importPackage()}
            >
              导入 Mod / Everest ZIP
            </button>
          </div>
          <label className="setting-toggle-row">
            <span>
              <strong>显示虚拟按键</strong>
            </span>
            <input
              type="checkbox"
              checked={settings?.joystick ?? true}
              disabled={!settings || saving}
              onChange={(e) => void update("joystick", e.target.checked)}
            />
          </label>
          <div className="theme-setting">
            <div className="setting-description">
              <small>
                设置在下次启动游戏时生效。关闭虚拟按键时可使用实体手柄或键盘。游戏内安卓返回键
                / 返回手势等同
                Esc；左上角退出图标可返回管理器，启动过程中返回键可取消启动。
              </small>
              <small>
                游戏内点左上角「编辑」，再轻点摇杆 /
                方向键切换模式，轻点各按钮设置进入 /
                离开震动、独立震动强度和不透明度（Opacity）；保存后生效，横竖屏分别记忆。
              </small>
              {error && <p role="alert">{error}</p>}
            </div>
          </div>
          <label className="setting-toggle-row">
            <span>
              <strong>跟随游戏震动</strong>
              <small>
                将原游戏的手柄震动输出转为手机震动，无需连接手柄，默认关闭。保留游戏内震动强弱设置；游戏内关闭震动时不触发。与按键进入
                / 离开震动独立，切后台或退出会停止。
              </small>
            </span>
            <input
              type="checkbox"
              checked={settings?.gameRumble ?? false}
              disabled={!settings || saving}
              onChange={(e) => void update("gameRumble", e.target.checked)}
            />
          </label>
        </div>
      </section>
    </>
  );
}
