import _i18n from "src/i18n";
import { useEffect, useRef, useState } from "react";
import celemodLogo from "../resources/Celemod.png";
import { callRemote, invokeCommand } from "../tauri/commands";
import { detectDesktopPlatform } from "../tauri/window";

export function WindowTitlebar({
  showBrand = false,
  splashCovering = false,
}: {
  showBrand?: boolean;
  splashCovering?: boolean;
}) {
  const titlebarRef = useRef<HTMLElement>(null);
  const controlsEnabledRef = useRef(false);
  const splashCoveringRef = useRef(splashCovering);
  splashCoveringRef.current = splashCovering;
  const [version, setVersion] = useState("");
  const [hash, setHash] = useState("");
  const platform = detectDesktopPlatform();

  useEffect(() => {
    if (platform !== "windows") return;

    void Promise.all([
      callRemote<string>("celemod_version"),
      callRemote<string>("celemod_hash"),
    ])
      .then(([nextVersion, nextHash]) => {
        setVersion(nextVersion);
        setHash(nextHash.slice(0, 6));
      })
      .catch(console.error);
  }, [platform]);

  useEffect(() => {
    if (platform !== "windows") return;

    let disposed = false;
    let observer: MutationObserver | undefined;
    let timeoutId = 0;

    const attachControls = () => {
      if (disposed) return true;
      const controls = document.getElementById("tbo-controls");
      const titlebar = titlebarRef.current;
      if (!controls || !titlebar) return false;
      if (controls.parentElement !== titlebar) titlebar.appendChild(controls);
      return true;
    };

    if (splashCovering) {
      if (controlsEnabledRef.current) {
        void invokeCommand("set_window_controls_overlay_visible", {
          visible: false,
        }).catch(console.error);
      }
      return;
    }

    if (controlsEnabledRef.current) {
      attachControls();
      void invokeCommand("set_window_controls_overlay_visible", {
        visible: true,
      }).catch(console.error);
      return;
    }

    controlsEnabledRef.current = true;
    void callRemote("enable_window_controls")
      .then(() => {
        if (splashCoveringRef.current) {
          void invokeCommand("set_window_controls_overlay_visible", {
            visible: false,
          }).catch(console.error);
        }
        if (attachControls()) return;
        observer = new MutationObserver(() => {
          if (attachControls()) observer?.disconnect();
        });
        observer.observe(document.body, { childList: true });
        timeoutId = window.setTimeout(() => observer?.disconnect(), 3000);
      })
      .catch((error) => {
        controlsEnabledRef.current = false;
        console.error(error);
      });

    return () => {
      disposed = true;
      observer?.disconnect();
      if (timeoutId) window.clearTimeout(timeoutId);
    };
  }, [platform, splashCovering]);

  if (platform === "macos") {
    // macOS keeps the native traffic lights via `titleBarStyle: "Overlay"`.
    // This empty strip fills the reserved title bar area and makes the whole
    // band draggable (Tauri handles dragging and double-click zoom; the native
    // traffic lights stay clickable above the webview).
    return <div className="macos-titlebar" data-tauri-drag-region />;
  }

  if (platform !== "windows") return null;

  return (
    <header
      ref={titlebarRef}
      className="window-titlebar"
      data-tauri-drag-region="deep"
    >
      {showBrand && (
        <div className="window-brand" aria-label="CeleMod">
          <img src={celemodLogo} alt="CeleMod" />
        </div>
      )}
      <div className="window-caption">CeleMod</div>
      <button
        className="celemod-version"
        title={_i18n.t(
          "左键检查更新，右键打开日志 / Left click to check updates, right click to open the log",
        )}
        onClick={(event) => {
          if (event.shiftKey)
            void callRemote("show_log_window").catch(console.error);
          else void window._checkUpdate?.(true).catch(console.error);
        }}
        onContextMenu={(event) => {
          event.preventDefault();
          void callRemote("show_log_window").catch(console.error);
        }}
      >
        <span className="caption-hash">{hash}</span>
        <span className="caption-version">{version}</span>
      </button>
    </header>
  );
}
