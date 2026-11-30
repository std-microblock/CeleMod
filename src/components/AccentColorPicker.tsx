import { useEffect, useState } from "react";
import _i18n from "../i18n";
import {
  ACCENT_PRESETS,
  normalizeHexColor,
  type AccentColorMode,
} from "../themes/accent";
import { Icon } from "./Icon";
import "./AccentColorPicker.scss";

export interface AccentColorPickerProps {
  mode: AccentColorMode;
  onModeChange: (mode: AccentColorMode) => void;
  customColor: string;
  onCustomColorChange: (hex: string) => void;
  systemColor: string | null;
  resolvedColor: string;
}

export const AccentColorPicker = ({
  mode,
  onModeChange,
  customColor,
  onCustomColorChange,
  systemColor,
  resolvedColor,
}: AccentColorPickerProps) => {
  const [hexDraft, setHexDraft] = useState(customColor.toUpperCase());

  useEffect(() => {
    setHexDraft(customColor.toUpperCase());
  }, [customColor]);

  const selectCustomHex = (raw: string) => {
    const normalized = normalizeHexColor(raw);
    if (!normalized) return;
    if (mode !== "custom") onModeChange("custom");
    onCustomColorChange(normalized);
  };

  const commitHexInput = (raw: string) => {
    const normalized = normalizeHexColor(raw);
    if (normalized) {
      selectCustomHex(normalized);
      setHexDraft(normalized.toUpperCase());
    } else {
      setHexDraft(customColor.toUpperCase());
    }
  };

  const displaySystemColor = systemColor ?? resolvedColor;

  return (
    <div className="accent-color-setting">
      <div className="accent-color-head">
        <span>
          <strong>{_i18n.t("主题色")}</strong>
          <small>
            {mode === "system"
              ? systemColor
                ? _i18n.t("正在跟随系统主题色 ({color})", {
                    color: systemColor.toUpperCase(),
                  })
                : _i18n.t("默认跟随系统主题色，系统未提供时使用主题默认色")
              : _i18n.t("已启用自定义主题色 ({color})", {
                  color: customColor.toUpperCase(),
                })}
          </small>
        </span>

        <div className="segmented-setting accent-mode-segments">
          <button
            type="button"
            className={mode === "system" ? "selected" : ""}
            onClick={() => onModeChange("system")}
          >
            <span
              className="accent-mode-dot"
              style={{ background: displaySystemColor }}
              aria-hidden="true"
            />
            <span>{_i18n.t("跟随系统")}</span>
          </button>
          <button
            type="button"
            className={mode === "custom" ? "selected" : ""}
            onClick={() => onModeChange("custom")}
          >
            {_i18n.t("自定义")}
          </button>
        </div>
      </div>

      <div
        className="accent-swatch-bar"
        role="radiogroup"
        aria-label={_i18n.t("主题色")}
      >
        {ACCENT_PRESETS.map((preset) => {
          const selected =
            mode === "custom" &&
            customColor.toLowerCase() === preset.hex.toLowerCase();
          return (
            <button
              key={preset.id}
              type="button"
              role="radio"
              aria-checked={selected}
              aria-label={_i18n.t(preset.labelKey)}
              title={`${_i18n.t(preset.labelKey)} (${preset.hex.toUpperCase()})`}
              className={`accent-swatch${selected ? " selected" : ""}`}
              style={{ "--swatch-color": preset.hex } as React.CSSProperties}
              onClick={() => selectCustomHex(preset.hex)}
            >
              {selected && <Icon name="i-tick" />}
            </button>
          );
        })}

        <div className="accent-custom-controls">
          <label
            className={`accent-native-picker${
              mode === "custom" &&
              !ACCENT_PRESETS.some(
                (p) => p.hex.toLowerCase() === customColor.toLowerCase(),
              )
                ? " selected"
                : ""
            }`}
            title={_i18n.t("选择自定义颜色")}
          >
            <span
              className="accent-native-swatch"
              style={{
                background: mode === "custom" ? customColor : resolvedColor,
              }}
              aria-hidden="true"
            />
            <input
              type="color"
              value={mode === "custom" ? customColor : resolvedColor}
              aria-label={_i18n.t("选择自定义颜色")}
              onChange={(event) => selectCustomHex(event.target.value)}
            />
          </label>

          <input
            type="text"
            className="accent-hex-input"
            value={
              mode === "system" ? displaySystemColor.toUpperCase() : hexDraft
            }
            maxLength={7}
            spellCheck={false}
            aria-label={_i18n.t("十六进制颜色值")}
            onFocus={() => {
              if (mode === "system") {
                setHexDraft(displaySystemColor.toUpperCase());
              }
            }}
            onChange={(event) => {
              const next = event.target.value;
              setHexDraft(next);
              const normalized = normalizeHexColor(next);
              if (normalized) {
                selectCustomHex(normalized);
              }
            }}
            onBlur={(event) => commitHexInput(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                commitHexInput((event.target as HTMLInputElement).value);
              }
            }}
          />
        </div>
      </div>
    </div>
  );
};
