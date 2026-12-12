import _i18n from "src/i18n";
import {
  type CSSProperties,
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import "./Manage.scss";
import {
  MOD_TYPE_OPTIONS,
  currentMirror,
  reloadBlacklistState,
  reloadInstalledMods,
  useAlwaysOnMods,
  useAppStore,
  useCurrentBlacklistProfile,
  useCurrentEverestVersion,
  useGamePath,
  useInstalledMods,
  useModComments,
} from "../states";
import { useGlobalContext } from "../App";
import { useEverestInstallState } from "../context/everest";
import {
  findRequiredEverestVersion,
  useEverestUpdate,
} from "../api/everestUpdate";
import { compareVersion } from "../utils";
import {
  installOlympusProfiles,
  installProfileFile,
  installProfileModList,
} from "../profileInstall";
import { Icon } from "../components/Icon";
import { Button } from "../components/Button";
import { Collapse, useAnimatedPresence } from "../components/Motion";
import { enforceEverest } from "../components/EnforceEverestPage";
import { useDownloadStore } from "../stores/download";
import { createPopup, PopupContext } from "../components/Popup";
import { ProgressIndicator } from "../components/Progress";
import { CatalogMod, loadModCatalog } from "../api/modCatalog";
import { openManageModDetail } from "../components/ModDetailModal";
import {
  collectModUpdates,
  type LatestModInfo,
  type LatestModTuple,
} from "../modUpdates";
import {
  ManageCatalogMeta,
  ManageNode,
  collectSwitchNames,
  isAlwaysOnPackage,
  splitAlwaysOnNames,
  switchBlacklistFiles,
  collectDuplicateFixTargets,
  profileDisabledFilesAfterSwitch,
  type DuplicateFixTarget,
  excludedDependencyNames,
  getDependencyHealth,
  normalizeManageDependencies,
  selectVisibleRootNames,
  resolveManageDisplayNames,
  useManageStore,
  selectDefaultOrphanNames,
  collectOrphanDependencyNames,
} from "../stores/manage";
import {
  isPinnedToModOptions,
  toggleModOptionsPin,
} from "../modOptionsOrder";
import { rpc } from "../rpc";
import { focusFirstNavigationItem, isTextEntryTarget } from "../uiNavigation";

type ModListCheck = {
  raw: string;
  name: string;
  operator: "@" | ">=" | "==" | "";
  requestedVersion: string;
  catalogVersion: string;
  status: "found" | "missing" | "version-mismatch";
};

const parseModListLine = (line: string) => {
  const raw = line.trim();
  if (!raw || raw.startsWith("#")) return null;
  const match = raw.match(/^(.+?)\s*(?:(@|>=|==)\s*([^\s]+))?$/);
  return {
    raw,
    name: match?.[1]?.trim() || raw,
    operator: (match?.[2] || "") as ModListCheck["operator"],
    requestedVersion: match?.[3]?.trim() || "",
  };
};

const ProfileModListImportPopup = ({
  gamePath,
  catalog,
  onImported,
}: {
  gamePath: string;
  catalog: CatalogMod[];
  onImported: () => void;
}) => {
  const popup = useContext(PopupContext);
  const [name, setName] = useState(_i18n.t("导入列表"));
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [autoDeps, setAutoDeps] = useState(true);
  const editorRef = useRef<HTMLTextAreaElement>(null);
  const inlineChecksRef = useRef<HTMLDivElement>(null);

  const catalogByName = useMemo(
    () => new Map(catalog.map((mod) => [mod.name.toLocaleLowerCase(), mod])),
    [catalog],
  );
  const lineChecks = useMemo<(ModListCheck | null)[]>(
    () =>
      text.split(/\r?\n/).map((line) => {
        const item = parseModListLine(line);
        if (!item) return null;
        const mod = catalogByName.get(item.name.toLocaleLowerCase());
        const versionOrder = mod
          ? compareVersion(mod.version, item.requestedVersion)
          : -1;
        const versionMatches =
          !item.requestedVersion ||
          (item.operator === ">=" ? versionOrder >= 0 : versionOrder === 0);
        return {
          ...item,
          catalogVersion: mod?.version || "",
          status: !mod
            ? "missing"
            : versionMatches
              ? "found"
              : "version-mismatch",
        };
      }),
    [catalogByName, text],
  );
  const syncInlineChecks = useCallback(() => {
    const textarea = editorRef.current;
    const overlay = inlineChecksRef.current;
    if (!textarea || !overlay) return;
    const style = window.getComputedStyle(textarea);
    const measure = document.createElement("canvas").getContext("2d");
    if (!measure) return;
    measure.font = style.font;
    const paddingLeft = Number.parseFloat(style.paddingLeft) || 0;
    for (const child of Array.from(overlay.children)) {
      const index = Number((child as HTMLElement).dataset.lineIndex);
      const line = text.split(/\r?\n/)[index] ?? "";
      const width = measure.measureText(line).width;
      (child as HTMLElement).style.left = `${paddingLeft + width + 7}px`;
    }
  }, [text]);

  useEffect(() => syncInlineChecks(), [lineChecks, syncInlineChecks]);
  const checks = lineChecks.filter(
    (item): item is ModListCheck => item !== null,
  );
  const invalidCount = checks.filter((item) => item.status !== "found").length;

  return (
    <div className="popup-content profile-mod-list-popup">
      <div className="title">{_i18n.t("从 Mod 列表导入 Profile")}</div>
      <div className="content">
        <div className="profile-editor-field">
          <label>{_i18n.t("Profile 名称")}</label>
          <input
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </div>
        <div className="profile-editor-field profile-list-editor-field">
          <div className="profile-editor-label-row">
            <label>{_i18n.t("Mod 列表")}</label>
            <span>
              {checks.length} {_i18n.t("个 Mod")}
              {invalidCount ? ` · ${invalidCount} ${_i18n.t("项有问题")}` : ""}
            </span>
          </div>
          <div className="profile-inline-editor">
            <textarea
              ref={editorRef}
              wrap="off"
              value={text}
              placeholder={_i18n.t("每行一个 Mod，可写 FrostHelper @ 1.68.0")}
              onChange={(event) => setText(event.target.value)}
              onScroll={(event) => {
                if (inlineChecksRef.current) {
                  inlineChecksRef.current.style.transform = `translate(${-event
                    .currentTarget.scrollLeft}px, ${-event.currentTarget
                    .scrollTop}px)`;
                }
              }}
            />
            <div className="profile-inline-checks" ref={inlineChecksRef}>
              {lineChecks.map((item, index) =>
                item ? (
                  <div
                    data-line-index={index}
                    style={{ "--line-index": index } as CSSProperties}
                    className={`profile-inline-check ${item.status}`}
                    key={`${item.raw}-${index}`}
                    title={
                      item.status === "missing"
                        ? _i18n.t("目录中未找到")
                        : item.requestedVersion
                          ? `${item.catalogVersion} / ${item.operator || "=="} ${
                              item.requestedVersion
                            }`
                          : item.catalogVersion
                    }
                  >
                    <Icon
                      name={
                        item.status === "found"
                          ? "i-tick"
                          : item.status === "missing"
                            ? "fail"
                            : "warn"
                      }
                    />
                    <span>
                      {item.status === "missing"
                        ? _i18n.t("未找到")
                        : item.status === "version-mismatch"
                          ? _i18n.t("版本不匹配")
                          : item.catalogVersion}
                    </span>
                  </div>
                ) : null,
              )}
            </div>
          </div>
          {!checks.length && (
            <div className="profile-editor-hint">
              {_i18n.t("输入后会在每一行右侧实时显示 Mod 和版本检查结果")}
            </div>
          )}
          <label className="profile-inline-option">
            <input
              type="checkbox"
              checked={autoDeps}
              onChange={(event) => setAutoDeps(event.target.checked)}
            />
            <span>
              <strong>{_i18n.t("自动补全依赖")}</strong>
              <small>{_i18n.t("导入后安装并启用列表内 Mod 的必需依赖")}</small>
            </span>
          </label>
        </div>
      </div>
      <div className="buttons">
        <button onClick={popup.hide}>{_i18n.t("取消")}</button>
        <button
          disabled={
            busy || !name.trim() || checks.length === 0 || invalidCount > 0
          }
          onClick={() => {
            setBusy(true);
            void installProfileModList(
              gamePath,
              name.trim(),
              checks.map((item) => item.name),
              autoDeps,
              onImported,
            )
              .then((started) => {
                if (started) popup.hide();
              })
              .catch(console.error)
              .finally(() => setBusy(false));
          }}
        >
          {_i18n.t("导入")}
        </button>
      </div>
    </div>
  );
};

type ProfileExportFormat = "json" | "text" | "link";

const ProfileExportPopup = ({
  profile,
  nodes,
}: {
  profile: { name: string; enabled_mods: string[] };
  nodes: Record<string, ManageNode>;
}) => {
  const popup = useContext(PopupContext);
  const [format, setFormat] = useState<ProfileExportFormat>("json");
  const [autoDeps, setAutoDeps] = useState(false);
  const [includeVersions, setIncludeVersions] = useState(false);
  const [copied, setCopied] = useState("");
  const topLevelMods = profile.enabled_mods.filter((name) => {
    const node = nodes[name];
    if (!node) return true;
    return !node.dependedBy.some((dependent) =>
      profile.enabled_mods.includes(dependent),
    );
  });
  const modNames = autoDeps ? topLevelMods : profile.enabled_mods;
  const profileValue = {
    format: "celemod-profile",
    version: 2,
    ...(autoDeps ? { auto_deps: true } : {}),
    name: profile.name,
    enabled_mods: modNames,
  };
  const json = JSON.stringify(profileValue, null, 2);
  const text = modNames
    .map((name) =>
      includeVersions && nodes[name]?.version
        ? `${name} >= ${nodes[name].version}`
        : name,
    )
    .join("\n");
  const link = `celemod://add_profile/${encodeURIComponent(
    JSON.stringify(profileValue),
  )}`;
  const preview = format === "json" ? json : format === "text" ? text : link;
  const markdown = `[安装 ${profile.name} Profile](${link})`;
  const html = `<a href="${link}">安装 ${profile.name} Profile</a>`;

  const copy = (value: string, type: string) => {
    void navigator.clipboard.writeText(value).then(() => {
      setCopied(type);
      window.setTimeout(() => setCopied(""), 1200);
    });
  };

  const saveExport = async () => {
    const extension = format === "json" ? "json" : "txt";
    const destination = await rpc.saveDialog({
      title: _i18n.t("导出预设"),
      defaultPath: `${profile.name}.${
        format === "json"
          ? "celemod-profile.json"
          : format === "link"
            ? "celemod-link.txt"
            : "txt"
      }`,
      filters: [
        {
          name: format === "json" ? "CeleMod Profile" : "Text",
          extensions: [extension],
        },
      ],
    });
    if (typeof destination !== "string") return;
    await rpc.invoke("write_text_file", { path: destination, contents: preview });
    popup.hide();
  };

  return (
    <div className="popup-content profile-export-popup">
      <header className="profile-export-header">
        <div>
          <div className="title">{_i18n.t("导出 Profile")}</div>
          <span>{profile.name}</span>
        </div>
        <div className="profile-export-count">
          <strong>{modNames.length}</strong>
          <span>Mods</span>
        </div>
      </header>
      <div className="content">
        <div className="profile-export-tabs">
          {(
            [
              ["json", "JSON"],
              ["text", _i18n.t("Mod 列表")],
              ["link", "安装链接"],
            ] as const
          ).map(([value, label]) => (
            <button
              className={format === value ? "selected" : ""}
              key={value}
              onClick={() => setFormat(value)}
            >
              {label}
            </button>
          ))}
        </div>
        <div className="profile-export-options">
          <label>
            <input
              type="checkbox"
              checked={autoDeps}
              onChange={(event) => setAutoDeps(event.target.checked)}
            />
            <span>{_i18n.t("只保存顶层 Mod")}</span>
          </label>
          {format === "text" && (
            <label>
              <input
                type="checkbox"
                checked={includeVersions}
                onChange={(event) => setIncludeVersions(event.target.checked)}
              />
              <span>{_i18n.t("携带版本要求")}</span>
            </label>
          )}
        </div>
        <div className="profile-export-preview">
          <div className="profile-export-preview-bar">
            <span>
              {format === "json"
                ? "profile.json"
                : format === "text"
                  ? "mods.txt"
                  : "celemod://add_profile"}
            </span>
            <button onClick={() => copy(preview, "preview")}>
              {copied === "preview" ? _i18n.t("已复制") : _i18n.t("复制")}
            </button>
          </div>
          <textarea readOnly value={preview} />
        </div>
        {format === "link" && (
          <div className="profile-link-copy-row">
            <button onClick={() => copy(markdown, "markdown")}>
              {copied === "markdown" ? _i18n.t("已复制") : "Markdown"}
            </button>
            <button onClick={() => copy(html, "html")}>
              {copied === "html" ? _i18n.t("已复制") : "HTML"}
            </button>
          </div>
        )}
      </div>
      <div className="buttons profile-export-actions">
        <button onClick={popup.hide}>{_i18n.t("取消")}</button>
        <button className="primary" onClick={() => void saveExport()}>
          {_i18n.t("保存文件")}
        </button>
      </div>
    </div>
  );
};

type FullModCheckProgress = {
  current: number;
  total: number;
  file: string;
  done: boolean;
  issues: { file: string; error: string }[];
};

type BatchUpdateProgress = {
  completed: number;
  total: number;
};

const formatSize = (size: number) => {
  if (!Number.isFinite(size) || size <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const index = Math.min(
    units.length - 1,
    Math.floor(Math.log(size) / Math.log(1024)),
  );
  return `${(size / 1024 ** index).toFixed(index === 0 ? 0 : 2)} ${
    units[index]
  }`;
};

const formatModifiedAt = (modifiedAt: number) => {
  if (!Number.isFinite(modifiedAt) || modifiedAt <= 0) return "--";
  const date = new Date(modifiedAt);
  return Number.isNaN(date.getTime()) ? "--" : date.toLocaleString();
};

const Badge = ({
  children,
  tone = "neutral",
  title,
  onClick,
  onContextMenu,
}: {
  children: React.ReactNode;
  tone?: "neutral" | "success" | "warning" | "danger" | "info" | "accent";
  title?: string;
  onClick?: () => void;
  onContextMenu?: (event: React.MouseEvent) => void;
}) => (
  <span
    className={`manage-badge tone-${tone} ${onClick ? "clickable" : ""}`}
    title={title}
    onClick={(event) => {
      event.stopPropagation();
      onClick?.();
    }}
    onContextMenu={(event) => {
      event.preventDefault();
      event.stopPropagation();
      onContextMenu?.(event);
    }}
  >
    {children}
  </span>
);

const catalogMaps = (mods: CatalogMod[]) => {
  const metaByName: Record<string, ManageCatalogMeta> = {};
  const fullByName = new Map<string, CatalogMod>();
  for (const mod of mods) {
    const key = mod.name.trim().toLocaleLowerCase();
    const submission = mod.submissionFile.submission;
    const current = fullByName.get(key);
    if (!current || Date.parse(mod.updateTime) > Date.parse(current.updateTime))
      fullByName.set(key, mod);
    metaByName[key] = {
      submissionId: submission.id,
      category: submission.categoryName,
      subCategory: submission.subCategoryName,
      submitter: submission.submitter,
      submissionName: submission.name,
      pageUrl: submission.pageUrl,
      downloads: mod.submissionFile.downloads,
      catalogSize: mod.submissionFile.size,
      updatedAt: submission.updateTime,
      gameBananaId: submission.gameBananaId,
    };
  }
  return { metaByName, fullByName };
};

const showProfileRename = (
  gamePath: string,
  oldName: string,
  onRenamed: () => Promise<void>,
) => {
  createPopup(() => {
    const popup = useContext(PopupContext);
    const [name, setName] = useState(oldName);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState("");
    const submit = async () => {
      const newName = name.trim();
      if (!newName || saving) return;
      if (newName === oldName) {
        popup.hide();
        return;
      }
      setSaving(true);
      setError("");
      try {
        const result = await rpc.invoke("rename_mod_blacklist_profile", { gamePath, oldName, newName });
        if (String(result) !== "Success") throw new Error(String(result));
        await onRenamed();
        popup.hide();
      } catch (renameError) {
        setError(String(renameError));
        setSaving(false);
      }
    };
    return (
      <form
        className="popup-content profile-rename-popup"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <div className="title">{_i18n.t("重命名预设")}</div>
        <div className="content">
          <input
            autoFocus
            value={name}
            maxLength={30}
            onChange={(event) => setName(event.target.value)}
            placeholder={_i18n.t("新 Profile 名称")}
          />
          {error && <small>{error}</small>}
        </div>
        <div className="buttons">
          <button type="button" onClick={popup.hide}>
            {_i18n.t("取消")}
          </button>
          <button type="submit" disabled={!name.trim() || saving}>
            {_i18n.t("确认")}
          </button>
        </div>
      </form>
    );
  });
};

interface ManageActions {
  switchNodes: (
    names: string | string[],
    enabled: boolean,
    recursive?: boolean,
  ) => void;
  deleteNode: (name: string) => void;
  showDuplicates: (name: string) => void;
  updateNode: (name: string) => Promise<boolean>;
  downloadMissing: (name: string) => Promise<boolean>;
  showDetails: (name: string) => void;
  toggleAlwaysOn: (name: string) => void;
  updateNames: Set<string>;
  updateVersions: Record<string, string>;
  updateStates: Record<string, string>;
  alwaysOnMods: string[];
  comments: Record<string, string>;
  autoUseSubmissionNameAsComment: boolean;
  setComment: (name: string, comment: string) => void;
  isPinned: (name: string) => boolean;
  togglePinned: (name: string) => void;
  checkOptional: boolean;
  fullTree: boolean;
  showDetailed: boolean;
  currentEverestVersion: string;
}

const ManageActionsContext = createContext<ManageActions | null>(null);

const MissingDependencyRow = ({
  dependency,
  depth,
}: {
  dependency: { name: string; version: string; optional: boolean };
  depth: number;
}) => {
  const actions = useContext(ManageActionsContext)!;
  const [downloading, setDownloading] = useState(false);
  const [failed, setFailed] = useState(false);
  return (
    <div
      className="manage-tree-row missing"
      style={{ "--tree-depth": depth } as React.CSSProperties}
    >
      <span className="tree-connector" />
      <span className="tree-expander leaf">
        <Icon name="warn" />
      </span>
      <div className="tree-row-main missing-main">
        <div className="tree-primary-line">
          <strong>{dependency.name}</strong>
          <span className="tree-version">≥ {dependency.version}</span>
        </div>
        <div className="tree-secondary-line">
          <Badge tone={dependency.optional ? "warning" : "danger"}>
            {dependency.optional ? _i18n.t("可选依赖") : _i18n.t("缺失依赖")}
          </Badge>
        </div>
      </div>
      <button
        type="button"
        className="missing-download-button"
        disabled={downloading}
        onClick={() => {
          setDownloading(true);
          setFailed(false);
          void actions.downloadMissing(dependency.name).then((success) => {
            setDownloading(false);
            setFailed(!success);
          });
        }}
      >
        <Icon name="download" />
        {downloading
          ? _i18n.t("下载中…")
          : failed
            ? _i18n.t("重试")
            : _i18n.t("下载")}
      </button>
    </div>
  );
};

const collectTreeRows = (row: HTMLElement): HTMLElement[] => {
  const scroll = row.closest(".manage-tree-scroll");
  if (!scroll) return [];
  return Array.from(
    scroll.querySelectorAll<HTMLElement>("[data-nav-tree-row]"),
  ).filter((item) => item.offsetParent !== null);
};

const focusTreeRowAt = (row: HTMLElement, index: number) => {
  const rows = collectTreeRows(row);
  const target = rows[Math.max(0, Math.min(rows.length - 1, index))];
  target?.focus();
};

const focusParentTreeRow = (row: HTMLElement) => {
  const rows = collectTreeRows(row);
  const depth = Number(row.dataset.treeDepth ?? 0);
  const index = rows.indexOf(row);
  for (let cursor = index - 1; cursor >= 0; cursor -= 1) {
    if (Number(rows[cursor].dataset.treeDepth ?? 0) < depth) {
      rows[cursor].focus();
      return;
    }
  }
};

const ManageTreeNode = ({
  name,
  depth = 0,
  path = [],
  optional = false,
}: {
  name: string;
  depth?: number;
  path?: string[];
  optional?: boolean;
}) => {
  const actions = useContext(ManageActionsContext)!;
  const node = useManageStore((state) => state.nodes[name]);
  const nodes = useManageStore((state) => state.nodes);
  const expanded = useManageStore((state) => Boolean(state.expanded[name]));
  const setExpanded = useManageStore((state) => state.setExpanded);
  const openMenuName = useManageStore((state) => state.openMenuName);
  const setOpenMenuName = useManageStore((state) => state.setOpenMenuName);
  const [editingComment, setEditingComment] = useState(false);
  const [commentDraft, setCommentDraft] = useState("");
  const menuRef = useRef<HTMLDivElement>(null);
  const instanceId = JSON.stringify([...path, name]);
  const menuOpen =
    Boolean(node) &&
    !excludedDependencyNames.has(name) &&
    openMenuName === instanceId;
  const { mounted: menuMounted, closing: menuClosing } = useAnimatedPresence(
    menuOpen,
    120,
  );

  useEffect(() => {
    if (!menuOpen) return;
    const close = (event: PointerEvent) => {
      if (!menuRef.current?.contains(event.target as Node))
        setOpenMenuName(null);
    };
    document.addEventListener("pointerdown", close);
    return () => document.removeEventListener("pointerdown", close);
  }, [menuOpen, setOpenMenuName]);

  if (!node || excludedDependencyNames.has(name)) return null;
  const visibleDependencies = normalizeManageDependencies(
    node.dependencies,
  ).filter(
    (dependency) =>
      !excludedDependencyNames.has(dependency.name) &&
      (actions.checkOptional || !dependency.optional),
  );
  const hasDependencies = visibleDependencies.length > 0;
  const cycle = path.includes(name);
  const health = getDependencyHealth(
    name,
    nodes,
    actions.checkOptional,
    actions.currentEverestVersion,
  );
  const isAlwaysOn = isAlwaysOnPackage(name, nodes, actions.alwaysOnMods);
  const isPinned = actions.isPinned(name);
  const hasUpdate = actions.updateNames.has(name);
  const displayNames = resolveManageDisplayNames(
    name,
    actions.comments[name],
    node.meta?.submissionName,
    actions.autoUseSubmissionNameAsComment,
  );
  const startEditingComment = () => {
    setCommentDraft(actions.comments[name] ?? "");
    setEditingComment(true);
  };
  const finishEditingComment = (save: boolean) => {
    if (save && commentDraft !== (actions.comments[name] ?? ""))
      actions.setComment(name, commentDraft);
    setEditingComment(false);
  };

  const handleRowKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const row = event.currentTarget;
    const fromRowItself = event.target === row;
    // 备注输入框里方向键是挪光标，别拿来切行
    if (isTextEntryTarget(event.target)) return;
    // 行里的按钮自己处理回车/空格，别抢
    if (!fromRowItself && (event.key === "Enter" || event.key === " ")) return;
    const rows = collectTreeRows(row);
    const index = rows.indexOf(row);
    switch (event.key) {
      case "ArrowDown":
        event.preventDefault();
        focusTreeRowAt(row, index + 1);
        break;
      case "ArrowUp":
        event.preventDefault();
        focusTreeRowAt(row, index - 1);
        break;
      case "Home":
        event.preventDefault();
        focusTreeRowAt(row, 0);
        break;
      case "End":
        event.preventDefault();
        focusTreeRowAt(row, rows.length - 1);
        break;
      case "ArrowRight":
        event.preventDefault();
        if (hasDependencies && !expanded) setExpanded(name, true);
        else focusTreeRowAt(row, index + 1);
        break;
      case "ArrowLeft":
        event.preventDefault();
        if (expanded) setExpanded(name, false);
        else focusParentTreeRow(row);
        break;
      case "Enter":
      case " ":
        event.preventDefault();
        actions.switchNodes(name, !node.enabled);
        break;
      default:
        break;
    }
  };

  return (
    <div className="manage-tree-node">
      <div
        className={`manage-tree-row ${node.enabled ? "enabled" : "disabled"} ${
          menuOpen ? "menu-open" : menuClosing ? "menu-closing" : ""
        }`}
        style={{ "--tree-depth": depth } as React.CSSProperties}
        tabIndex={0}
        data-nav-item
        data-nav-tree-row
        data-tree-depth={depth}
        aria-expanded={hasDependencies ? expanded : undefined}
        onKeyDown={(event) => handleRowKeyDown(event)}
      >
        <span className="tree-connector" />
        <button
          className={`tree-expander ${
            hasDependencies ? (expanded ? "expanded" : "") : "leaf"
          }`}
          onClick={() => hasDependencies && setExpanded(name, !expanded)}
          title={
            hasDependencies ? _i18n.t(expanded ? "收起依赖" : "展开依赖") : ""
          }
        >
          <Icon name={hasDependencies ? "i-right" : "i-asterisk"} />
        </button>
        <div
          className={`tree-row-main ${
            actions.showDetailed ? "detailed" : "compact"
          }`}
        >
          <div className="tree-primary-line">
            <button
              className={`state-switch ${
                isAlwaysOn ? "always" : node.enabled ? "enabled" : ""
              }`}
              onClick={() => actions.switchNodes(name, !node.enabled)}
              onContextMenu={(event) => {
                event.preventDefault();
                actions.toggleAlwaysOn(name);
              }}
              title={_i18n.t("点击切换；右键设为始终开启")}
            >
              {isAlwaysOn
                ? _i18n.t("始终开启")
                : node.enabled
                  ? _i18n.t("已启用")
                  : _i18n.t("已禁用")}
            </button>
            {editingComment ? (
              <input
                autoFocus
                className="tree-comment-input ui-fade-enter"
                value={commentDraft}
                onChange={(event) => setCommentDraft(event.target.value)}
                onBlur={() => finishEditingComment(true)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    finishEditingComment(true);
                  } else if (event.key === "Escape") {
                    event.preventDefault();
                    finishEditingComment(false);
                  }
                }}
              />
            ) : (
              <button
                className="tree-name"
                onClick={startEditingComment}
                title={_i18n.t("点击编辑备注")}
              >
                {displayNames.primaryName}
              </button>
            )}
            <span className="tree-version">{node.version}</span>
            {displayNames.secondaryName && !editingComment && (
              <span className="tree-mod-name" title={name}>
                {displayNames.secondaryName}
              </span>
            )}
          </div>
          <div className="tree-secondary-line">
            {node.meta?.category && (
              <Badge tone="neutral">{node.meta.category}</Badge>
            )}
            {node.isDirectory && <Badge tone="info">{_i18n.t("文件夹")}</Badge>}
            {optional && <Badge tone="warning">{_i18n.t("可选依赖")}</Badge>}
            {health.status === "missing" && (
              <Badge tone="danger" title={health.messages.join("\n")}>
                {_i18n.t("依赖缺失")}
              </Badge>
            )}
            {health.status === "disabled" && (
              <Badge tone="warning" title={health.messages.join("\n")}>
                {_i18n.t("依赖未启用")}
              </Badge>
            )}
            {health.status === "version" && (
              <Badge tone="warning" title={health.messages.join("\n")}>
                {_i18n.t("版本不匹配")}
              </Badge>
            )}
            {cycle && <Badge tone="accent">{_i18n.t("循环依赖")}</Badge>}
            {node.dependedBy.filter((dependent) => nodes[dependent]?.enabled)
              .length > 0 && (
              <Badge tone="info" title={node.dependedBy.join(", ")}>
                {_i18n.t("{count} 个启用项依赖", {
                  count: node.dependedBy.filter(
                    (dependent) => nodes[dependent]?.enabled,
                  ).length,
                })}
              </Badge>
            )}
            {isPinned && (
              <Badge
                tone="info"
                title={_i18n.t("取消在 Mod 设置内置顶")}
                onClick={() => actions.togglePinned(name)}
              >
                <Icon name="flag" />
                {_i18n.t("已置顶")}
              </Badge>
            )}
            {node.duplicateFiles.length > 1 && (
              <button
                type="button"
                className={`duplicate-badge ${
                  node.duplicateFiles.filter((item) => item.enabled).length ===
                  1
                    ? "resolved"
                    : ""
                }`}
                title={[
                  _i18n.t("同名 Mod 只能启用一个文件，点击选择保留或删除"),
                  ...node.duplicateFiles.map(
                    (item) => `${item.enabled ? "✓" : "✕"} ${item.file}`,
                  ),
                ].join("\n")}
                onClick={(event) => {
                  event.stopPropagation();
                  actions.showDuplicates(name);
                }}
              >
                <Icon name="warn" />
                {_i18n.t("重复")}
                <b>× {node.duplicateFiles.length}</b>
                <Icon name="i-right" />
              </button>
            )}
            {hasUpdate && (
              <Badge tone="warning" onClick={() => actions.updateNode(name)}>
                {actions.updateStates[name] ||
                  _i18n.t("更新到 {version}", {
                    version: actions.updateVersions[name],
                  })}
              </Badge>
            )}
            {actions.showDetailed && (
              <span className="tree-file-detail">
                {formatSize(node.size)} · {_i18n.t("上次修改")}{" "}
                {formatModifiedAt(node.modifiedAt)} · {node.file}
              </span>
            )}
          </div>
        </div>
        <div
          className={`tree-row-actions ${
            menuOpen ? "menu-open" : menuClosing ? "menu-closing" : ""
          }`}
          ref={menuRef}
        >
          <button
            className={menuOpen ? "active" : ""}
            onClick={() => setOpenMenuName(menuOpen ? null : instanceId)}
            title={_i18n.t("更多操作")}
          >
            <Icon name="opts-h" />
          </button>
          {menuMounted && (
            <div
              className={`mod-row-menu ${
                menuClosing ? "ui-popover-exit" : "ui-popover-enter"
              }`}
            >
              <button
                onClick={() => {
                  setOpenMenuName(null);
                  actions.showDetails(name);
                }}
              >
                <Icon name="opts-h" />
                {_i18n.t("查看详情")}
              </button>
              <button
                onClick={() => {
                  actions.togglePinned(name);
                  setOpenMenuName(null);
                }}
              >
                <Icon name="flag" />
                {actions.isPinned(name)
                  ? _i18n.t("取消在 Mod 设置内置顶")
                  : _i18n.t("在 Mod 设置内置顶")}
              </button>
              <button
                onClick={() => {
                  setOpenMenuName(null);
                  actions.toggleAlwaysOn(name);
                }}
              >
                <Icon name="i-asterisk" />
                {_i18n.t(isAlwaysOn ? "取消始终开启" : "设为始终开启")}
              </button>
              <button
                className="danger"
                onClick={() => {
                  setOpenMenuName(null);
                  actions.deleteNode(name);
                }}
              >
                <Icon name="delete" />
                {_i18n.t("删除 Mod")}
              </button>
            </div>
          )}
        </div>
      </div>
      <Collapse
        open={
          expanded &&
          !cycle &&
          (!optional || actions.fullTree) &&
          visibleDependencies.length > 0
        }
        unmountOnExit
        className="tree-children-collapse"
      >
        <div className="tree-children">
          {visibleDependencies.map((dependency) =>
            nodes[dependency.name] ? (
              <ManageTreeNode
                key={`${name}-${dependency.name}`}
                name={dependency.name}
                depth={depth + 1}
                path={[...path, name]}
                optional={dependency.optional}
              />
            ) : (
              <MissingDependencyRow
                key={`${name}-${dependency.name}`}
                dependency={dependency}
                depth={depth + 1}
              />
            ),
          )}
        </div>
      </Collapse>
    </div>
  );
};

let lastApplyRequest = 0;

export const Manage = () => {
  const ctx = useGlobalContext();
  const [mobileProfilesOpen, setMobileProfilesOpen] = useState(false);
  const noEverest = enforceEverest();
  const [gamePath] = useGamePath();
  const { currentEverestVersion } = useCurrentEverestVersion();
  const everestInstallState = useEverestInstallState(
    (state) => state.everestInstallState,
  );
  const {
    installedBuild,
    target: everestTarget,
    hasUpdate: hasEverestUpdate,
  } = useEverestUpdate();
  const modPath = `${gamePath}/Mods`;
  const { installedMods } = useInstalledMods();
  const {
    profiles,
    setProfilesCallback,
    currentProfileName,
    activeProfileNames,
    setCurrentProfileName,
    currentProfile,
    setCurrentProfile,
  } = useCurrentBlacklistProfile();
  const [alwaysOnMods, setAlwaysOnMods] = useAlwaysOnMods();
  const [modOptionsOrder, setModOptionsOrder] = useState<string[]>([]);
  const [comments, setComments] = useModComments();
  const downloadMod = useDownloadStore((state) => state.downloadMod);
  const downloadMods = useDownloadStore((state) => state.downloadMods);
  const [catalog, setCatalog] = useState<CatalogMod[]>([]);
  const [latestRaw, setLatestRaw] = useState<LatestModTuple[]>([]);
  const [archiveHashes, setArchiveHashes] = useState<Record<string, string>>(
    {},
  );
  const [updateStates, setUpdateStates] = useState<Record<string, string>>({});
  const [batchUpdateProgress, setBatchUpdateProgress] =
    useState<BatchUpdateProgress | null>(null);
  const activeUpdates = useRef(new Set<string>());
  const [fullCheckRunning, setFullCheckRunning] = useState(false);
  const [fixingDependencies, setFixingDependencies] = useState(false);
  const [olympusProfiles, setOlympusProfiles] = useState<string[]>([]);
  const [profileImportOpen, setProfileImportOpen] = useState(false);
  const [filtersSuspended, setFiltersSuspended] = useState(false);
  const [profileNameInput, setProfileNameInput] = useState("");
  const filterWrapRef = useRef<HTMLDivElement>(null);
  const actionsWrapRef = useRef<HTMLDivElement>(null);

  const nodes = useManageStore((state) => state.nodes);
  const filters = useManageStore((state) => state.filters);
  const hydrate = useManageStore((state) => state.hydrate);
  const setNodesEnabled = useManageStore((state) => state.setNodesEnabled);
  const filterOpen = useManageStore((state) => state.filterOpen);
  const setFilterOpen = useManageStore((state) => state.setFilterOpen);
  const actionMenuOpen = useManageStore((state) => state.actionMenuOpen);
  const setActionMenuOpen = useManageStore((state) => state.setActionMenuOpen);
  const { mounted: filterMounted, closing: filterClosing } =
    useAnimatedPresence(filterOpen, 120);
  const { mounted: actionMenuMounted, closing: actionMenuClosing } =
    useAnimatedPresence(actionMenuOpen, 120);
  const { mounted: profileImportMounted, closing: profileImportClosing } =
    useAnimatedPresence(profileImportOpen, 120);
  const setQuery = useManageStore((state) => state.setQuery);
  const setEnabledFilter = useManageStore((state) => state.setEnabledFilter);
  const setHealthFilter = useManageStore((state) => state.setHealthFilter);
  const toggleType = useManageStore((state) => state.toggleType);
  const setUpdateOnly = useManageStore((state) => state.setUpdateOnly);
  const setDuplicateOnly = useManageStore((state) => state.setDuplicateOnly);
  const setShowHiddenTypes = useManageStore(
    (state) => state.setShowHiddenTypes,
  );
  const resetFilters = useManageStore((state) => state.resetFilters);
  const collapseAll = useManageStore((state) => state.collapseAll);
  const expandAll = useManageStore((state) => state.expandAll);

  const rootOnly = useAppStore((state) => state.excludeDependents);
  const setRootOnly = useAppStore((state) => state.setExcludeDependents);
  const checkOptional = useAppStore((state) => state.checkOptionalDep);
  const fullTree = useAppStore((state) => state.fullTree);
  const setFullTree = useAppStore((state) => state.setFullTree);
  const showUpdate = useAppStore((state) => state.showUpdate);
  const showDetailed = useAppStore((state) => state.showDetailed);
  const autoUseSubmissionNameAsComment = useAppStore(
    (state) => state.autoUseSubmissionNameAsComment,
  );
  const autoToggleDependencies = useAppStore(
    (state) => state.autoToggleDependencies,
  );
  const autoToggleOptionalDependencies = useAppStore(
    (state) => state.autoToggleOptionalDependencies,
  );
  const deleteOrphansByDefault = useAppStore(
    (state) => state.deleteOrphansByDefault,
  );
  const orphanActionTypes = useAppStore((state) => state.orphanActionTypes);
  const hiddenModTypes = useAppStore((state) => state.hiddenModTypes);
  const cacheTtl = useAppStore((state) => state.modCacheTtlHours);
  const profileEnabled = useAppStore((state) => state.profileEnabled);

  const { metaByName, fullByName } = useMemo(
    () => catalogMaps(catalog),
    [catalog],
  );
  const displayNamesByMod = useMemo(
    () =>
      Object.fromEntries(
        Object.values(nodes).map((node) => [
          node.name,
          resolveManageDisplayNames(
            node.name,
            comments[node.name],
            node.meta?.submissionName,
            autoUseSubmissionNameAsComment,
          ),
        ]),
      ),
    [autoUseSubmissionNameAsComment, comments, nodes],
  );

  useEffect(() => {
    if (!gamePath) return;
    void reloadBlacklistState(gamePath).catch(console.error);
  }, [gamePath, profileEnabled]);

  /* Pinned Mods live in Everest's own Mods/modoptionsorder.txt, so the game and
     CeleMod always agree on the order shown in the Mod Options menu. */
  useEffect(() => {
    if (!gamePath) {
      setModOptionsOrder([]);
      return;
    }
    let canceled = false;
    rpc
      .invoke("get_mod_options_order", { gamePath })
      .then((data: string) => {
        if (!canceled) setModOptionsOrder(JSON.parse(data));
      })
      .catch((error) =>
        console.error("Failed to read the Mod Options order", error),
      );
    return () => {
      canceled = true;
    };
  }, [gamePath]);

  useEffect(() => {
    loadModCatalog(cacheTtl).then(setCatalog).catch(console.error);
    rpc.invoke("get_mod_latest_info").then((data: string) =>
      setLatestRaw(JSON.parse(data)));
  }, [cacheTtl]);

  /* Archive hashes decide whether an installed Mod still matches the newest
     released file, the way Everest and Olympus check for updates.  They are
     only needed here and are cached per file by the backend, so the Mod list
     itself keeps loading without reading every archive. */
  useEffect(() => {
    if (!gamePath) {
      setArchiveHashes({});
      return;
    }
    let canceled = false;
    rpc.invoke("get_mod_archive_hashes", { modsFolderPath: `${gamePath}/Mods` }).then((data: string) => {
      if (!canceled) setArchiveHashes(JSON.parse(data));
    }).catch((error) => console.error("Failed to hash installed Mods", error));
    return () => {
      canceled = true;
    };
  }, [gamePath, installedMods]);

  useEffect(() => {
    if (!gamePath || !profileEnabled) {
      setOlympusProfiles([]);
      return;
    }
    void (rpc.invoke("get_olympus_presets", { gamePath }) as Promise<string>)
      .then((data) =>
        setOlympusProfiles(
          (JSON.parse(data) as { name: string }[]).map(
            (profile) => profile.name,
          ),
        ),
      )
      .catch(console.error);
  }, [gamePath, profileEnabled]);

  /* Files that the active profile(s) blacklist individually.  Without them
     same-name Mod files cannot be told apart from the enabled one. */
  const activeDisabledFiles = useMemo(() => {
    const active = profileEnabled
      ? profiles.filter((profile) => activeProfileNames.includes(profile.name))
      : [];
    const source =
      active.length > 0 ? active : currentProfile ? [currentProfile] : [];
    return source.flatMap((profile) => profile.disabled_files ?? []);
  }, [activeProfileNames, currentProfile, profileEnabled, profiles]);

  useEffect(() => {
    const enabledNames = new Set(currentProfile?.enabled_mods ?? []);
    hydrate({
      installedMods,
      disabledNames: installedMods
        .filter((mod) => !enabledNames.has(mod.name))
        .map((mod) => mod.name),
      disabledFiles: activeDisabledFiles,
      catalogByName: metaByName,
    });
  }, [installedMods, currentProfile, metaByName, activeDisabledFiles]);

  /* Two installed files declaring the same Mod name clash in game, so keep a
     single file enabled and blacklist the rest as soon as they are detected. */
  const duplicateFixAttempts = useRef(new Set<string>());
  const [duplicateFixRunning, setDuplicateFixRunning] = useState(false);
  useEffect(() => {
    if (!gamePath || duplicateFixRunning) return;
    if (profileEnabled && !currentProfileName) return;
    const fingerprint = (target: DuplicateFixTarget) =>
      [target.name, target.keepFile, ...target.disabledFiles].join("|");
    const target = collectDuplicateFixTargets(nodes).find(
      (item) => !duplicateFixAttempts.current.has(fingerprint(item)),
    );
    if (!target) return;
    duplicateFixAttempts.current.add(fingerprint(target));
    setDuplicateFixRunning(true);
    void (rpc.invoke("resolve_duplicate_mod_files", { gamePath, modName: target.name, keepFile: target.keepFile, disabledFiles: JSON.stringify(target.disabledFiles), profileEnabled, profileName: currentProfileName }) as Promise<string>)
      .then(async (result) => {
        if (result !== "Success") throw new Error(result);
        await reloadBlacklistState(gamePath);
      })
      .catch((error) =>
        console.error("Failed to resolve duplicate Mod files", error),
      )
      .finally(() => setDuplicateFixRunning(false));
  }, [
    currentProfileName,
    duplicateFixRunning,
    gamePath,
    nodes,
    profileEnabled,
  ]);

  useEffect(() => {
    const close = (event: PointerEvent) => {
      if (filterOpen && !filterWrapRef.current?.contains(event.target as Node))
        setFilterOpen(false);
      if (
        actionMenuOpen &&
        !actionsWrapRef.current?.contains(event.target as Node)
      )
        setActionMenuOpen(false);
    };
    document.addEventListener("pointerdown", close);
    return () => document.removeEventListener("pointerdown", close);
  }, [actionMenuOpen, filterOpen]);

  const updates = useMemo<LatestModInfo[]>(
    () =>
      collectModUpdates(
        Object.values(nodes).map((node) => ({
          name: node.name,
          version: node.version,
          file: node.file,
          isDirectory: node.isDirectory,
        })),
        archiveHashes,
        latestRaw,
      ),
    [nodes, archiveHashes, latestRaw],
  );
  const updateNames = useMemo(
    () => new Set(updates.map((update) => update.name)),
    [updates],
  );
  const updateVersions = useMemo(
    () =>
      Object.fromEntries(
        updates.map((update) => [
          update.name,
          // A release that keeps the old version number only differs by archive.
          compareVersion(update.version, update.current) > 0
            ? update.version
            : _i18n.t("最新版"),
        ]),
      ),
    [updates],
  );

  const filteredRoots = useMemo(
    () =>
      selectVisibleRootNames({
        nodes,
        filters,
        rootOnly,
        includeOptional: checkOptional,
        hiddenTypes: hiddenModTypes,
        updateNames,
        displayNames: displayNamesByMod,
        currentEverestVersion,
      }),
    [
      nodes,
      filters,
      rootOnly,
      checkOptional,
      hiddenModTypes,
      updateNames,
      displayNamesByMod,
      currentEverestVersion,
    ],
  );

  const keywordOnlyFilters = useMemo(
    () => ({
      ...filters,
      enabled: "all" as const,
      health: "all" as const,
      types: [],
      updateOnly: false,
      duplicateOnly: false,
      showHiddenTypes: true,
    }),
    [filters],
  );
  const keywordRoots = useMemo(
    () =>
      selectVisibleRootNames({
        nodes,
        filters: keywordOnlyFilters,
        rootOnly: false,
        includeOptional: checkOptional,
        hiddenTypes: hiddenModTypes,
        updateNames,
        displayNames: displayNamesByMod,
        currentEverestVersion,
      }),
    [
      nodes,
      keywordOnlyFilters,
      checkOptional,
      hiddenModTypes,
      updateNames,
      displayNamesByMod,
      currentEverestVersion,
    ],
  );
  const hasSearchQuery = filters.query.trim().length > 0;
  const hiddenKeywordMatchCount = hasSearchQuery
    ? keywordRoots.filter((name) => !filteredRoots.includes(name)).length
    : 0;
  const visibleRoots =
    filtersSuspended && hasSearchQuery ? keywordRoots : filteredRoots;

  const missingDependencies = useMemo(() => {
    const missing = new Map<string, string>();
    for (const node of Object.values(nodes)) {
      for (const dependency of node.dependencies) {
        if (excludedDependencyNames.has(dependency.name) || dependency.optional)
          continue;
        if (!nodes[dependency.name])
          missing.set(dependency.name, dependency.version);
      }
    }
    return [...missing.entries()].map(([name, version]) => ({ name, version }));
  }, [nodes]);

  const applyProfileSoon = useCallback(
    (alwaysOnOverride?: readonly string[]) => {
      const request = Date.now();
      lastApplyRequest = request;
      window.setTimeout(() => {
        const names = activeProfileNames.length
          ? activeProfileNames
          : currentProfileName
            ? [currentProfileName]
            : [];
        if (lastApplyRequest !== request || names.length === 0) return;
        void rpc.invoke("apply_mod_profiles", { gamePath, profileNames: JSON.stringify(names), alwaysOnMods: JSON.stringify(alwaysOnOverride ?? alwaysOnMods) });
      }, 350);
    },
    [activeProfileNames, alwaysOnMods, currentProfileName, gamePath],
  );

  const batchSwitch = useCallback(
    (
      names: string[],
      enabled: boolean,
      alwaysOnOverride?: readonly string[],
    ) => {
      if (!currentProfile || names.length === 0) return;
      // Clearing always-on re-enables the Mod in the same click, so the caller
      // can hand over the always-on list it is about to store.
      const activeAlwaysOn = alwaysOnOverride ?? alwaysOnMods;
      const requestedNames = new Set(names);
      const packageNames = Object.values(nodes)
        .filter((node) => requestedNames.has(node.name))
        .map((node) => node.name);
      const effectiveNames = enabled
        ? packageNames
        : splitAlwaysOnNames({
            names: packageNames,
            nodes,
            alwaysOnMods: activeAlwaysOn,
          }).switchable;
      const files = switchBlacklistFiles({
        names: effectiveNames,
        nodes,
        enabled,
      });
      if (effectiveNames.length === 0) return;
      if (profileEnabled) {
        void rpc.invoke("switch_mod_profile_mods", { gamePath, profileName: currentProfileName, modNames: JSON.stringify(effectiveNames), enabled });
      } else {
        void rpc.invoke("switch_direct_blacklist", { gamePath, modFiles: JSON.stringify(files), enabled });
      }
      const switchedNames = new Set(effectiveNames);
      const switchedFiles = new Set(
        files.map((file) => file.toLocaleLowerCase()),
      );
      const nextProfile = {
        ...currentProfile,
        enabled_mods: enabled
          ? [...new Set([...currentProfile.enabled_mods, ...effectiveNames])]
          : currentProfile.enabled_mods.filter(
              (name) => !switchedNames.has(name),
            ),
        // blacklist.txt tracks files, so mirror the switch locally as well.
        ...(profileEnabled
          ? {
              disabled_files: profileDisabledFilesAfterSwitch(
                nodes,
                effectiveNames,
                currentProfile.disabled_files ?? [],
                enabled,
              ),
            }
          : {
              disabled_files: enabled
                ? (currentProfile.disabled_files ?? []).filter(
                    (file) => !switchedFiles.has(file.toLocaleLowerCase()),
                  )
                : [
                    ...new Set([
                      ...(currentProfile.disabled_files ?? []),
                      ...files,
                    ]),
                  ],
            }),
      };
      setCurrentProfile(nextProfile);
      setProfilesCallback((items) =>
        items.map((profile) =>
          profile.name === currentProfile.name ? nextProfile : profile,
        ),
      );
      setNodesEnabled(effectiveNames, enabled);
      if (profileEnabled) applyProfileSoon(activeAlwaysOn);
    },
    [
      alwaysOnMods,
      applyProfileSoon,
      currentProfile,
      currentProfileName,
      gamePath,
      profileEnabled,
      nodes,
      setCurrentProfile,
      setProfilesCallback,
      setNodesEnabled,
    ],
  );

  const promptAlwaysOnDisable = useCallback(
    (names: string[]) => {
      createPopup(() => {
        const popup = useContext(PopupContext);
        return (
          <div className="popup-content">
            <div className="title">{_i18n.t("该 Mod 已设为始终开启")}</div>
            <div className="content">
              <p>
                {_i18n.t(
                  "始终开启的 Mod 不会被状态开关关掉。要继续禁用，请同时取消始终开启：",
                )}
              </p>
              <p>{names.join(", ")}</p>
            </div>
            <div className="buttons">
              <button onClick={popup.hide}>{_i18n.t("取消")}</button>
              <button
                onClick={() => {
                  popup.hide();
                  const blockedFiles = new Set(
                    names
                      .map((name) => nodes[name]?.file)
                      .filter((file): file is string => Boolean(file)),
                  );
                  const nextAlwaysOn = alwaysOnMods.filter(
                    (value) => !blockedFiles.has(nodes[value]?.file),
                  );
                  setAlwaysOnMods(nextAlwaysOn);
                  batchSwitch(names, false, nextAlwaysOn);
                }}
              >
                {_i18n.t("取消始终开启并禁用")}
              </button>
            </div>
          </div>
        );
      });
    },
    [alwaysOnMods, batchSwitch, nodes, setAlwaysOnMods],
  );

  const switchNodes = useCallback(
    (input: string | string[], enabled: boolean, recursive = true) => {
      const names = Array.isArray(input) ? input : [input];
      const collected = collectSwitchNames({
        names,
        enabled,
        nodes,
        includeDependencies: recursive && autoToggleDependencies,
        includeOptional: autoToggleOptionalDependencies,
        autoDisableTypes: orphanActionTypes,
      });
      if (!enabled) {
        // An always-on Mod in the set must not swallow the whole click: the
        // rest still switches, and the blocked names get their own prompt.
        const { switchable, blocked } = splitAlwaysOnNames({
          names: collected,
          nodes,
          alwaysOnMods,
        });
        if (switchable.length > 0) batchSwitch(switchable, enabled);
        if (blocked.length > 0) promptAlwaysOnDisable(blocked);
        return;
      }
      batchSwitch(collected, enabled);
    },
    [
      orphanActionTypes,
      alwaysOnMods,
      autoToggleDependencies,
      autoToggleOptionalDependencies,
      batchSwitch,
      nodes,
      promptAlwaysOnDisable,
    ],
  );

  const confirmBatchSwitch = useCallback(
    (enabled: boolean) => {
      setActionMenuOpen(false);
      createPopup(() => {
        const popup = useContext(PopupContext);
        return (
          <div className="popup-content delete-mod-popup">
            <div className="title">
              {_i18n.t(enabled ? "确认启用全部 Mod" : "确认禁用全部 Mod")}
            </div>
            <p>
              {_i18n.t(
                enabled
                  ? "将启用当前 Profile 中的全部 Mod，是否继续？"
                  : "将禁用当前 Profile 中除始终开启项外的全部 Mod，是否继续？",
              )}
            </p>
            <div className="buttons">
              <button onClick={popup.hide}>{_i18n.t("取消")}</button>
              <button
                className={enabled ? "" : "delete-confirm"}
                onClick={() => {
                  batchSwitch(Object.keys(nodes), enabled);
                  popup.hide();
                }}
              >
                {_i18n.t(enabled ? "启用全部" : "禁用全部")}
              </button>
            </div>
          </div>
        );
      });
    },
    [batchSwitch, nodes, setActionMenuOpen],
  );

  const reloadMods = useCallback(
    () => reloadInstalledMods(gamePath),
    [gamePath],
  );

  const downloadMissing = useCallback(
    (name: string): Promise<boolean> => {
      return new Promise((resolve) => {
        rpc.invoke("get_mod_update", { name }).then((data: string) => {
          if (!data) {
            resolve(false);
            return;
          }
          const [fileId] = JSON.parse(data);
          downloadMod(name, fileId, {
            onFinished: () => resolve(true),
            onFailed: () => resolve(false),
          });
        }).catch(() => resolve(false));
      });
    },
    [downloadMod],
  );

  const downloadMissingBatch = useCallback(
    async (names: string[]) => {
      const items = await Promise.all(
        names.map(
          (name) =>
            new Promise<{ name: string; source: string } | null>((resolve) => {
              rpc.invoke("get_mod_update", { name }).then((data: string) => {
                if (!data) return resolve(null);
                const [fileId, , url] = JSON.parse(data);
                resolve({
                  name,
                  source: fileId === "-1" ? String(url || "") : String(fileId),
                });
              }).catch(() => resolve(null));
            }),
        ),
      );
      const valid = items.filter(
        (item): item is { name: string; source: string } =>
          Boolean(item?.source),
      );
      if (valid.length !== names.length) return false;
      try {
        await downloadMods(valid, { autoDisableNewMods: false });
        return true;
      } catch {
        return false;
      }
    },
    [downloadMods],
  );

  /* A mirror may serve an archive the catalog does not know (for example an
     old build stored under the new file id), which would leave the Mod
     outdated while looking updated.  Updates are therefore verified against
     the catalog hash the way Everest does it, and another source is tried
     when the download does not match. */
  const updateSources = useCallback((update: LatestModInfo): string[] => {
    if (update.gbFile === "-1") return update.url ? [update.url] : [];
    const urlFor = (mirror: string) =>
      mirror === "wegfan"
        ? `https://celeste.weg.fan/api/v2/download/gamebanana-files/${update.gbFile}`
        : mirror === "0x0ade"
          ? `https://celestemodupdater.0x0a.de/banana-mirror/${update.gbFile}.zip`
          : `https://gamebanana.com/dl/${update.gbFile}`;
    return [...new Set([currentMirror(), "0x0ade", "gamebanana"].map(urlFor))];
  }, []);

  const downloadUpdate = useCallback(
    (name: string, source: string): Promise<boolean> =>
      new Promise((resolve) => {
        downloadMod(name, source, {
          force: true,
          onProgress: (_task, progress) =>
            setUpdateStates((state) => ({
              ...state,
              [name]: `${progress.toFixed(0)}%`,
            })),
          onFinished: () => resolve(true),
          onFailed: () => resolve(false),
        });
      }),
    [downloadMod],
  );

  const installedArchiveMatches = useCallback(
    async (name: string, update: LatestModInfo) => {
      if (update.xxHash.length === 0) return true;
      const hashes = await new Promise<Record<string, string>>((resolve) => {
        void rpc.invoke("get_mod_archive_hashes", { modsFolderPath: `${gamePath}/Mods` }).then((data: string) => {
            try {
              resolve(JSON.parse(data) as Record<string, string>);
            } catch (error) {
              console.error("Failed to parse mod hashes", error);
              resolve({});
            }
          }).catch((error) => {
          console.error("Failed to hash installed Mods", error);
          resolve({});
        });
      });
      const installed = (await reloadInstalledMods(gamePath)).find(
        (mod) => mod.name === name,
      );
      const hash = installed ? hashes[installed.file] : undefined;
      // Unpacked Mods cannot be compared, and neither can a failed hash.
      return !hash || update.xxHash.includes(hash);
    },
    [gamePath],
  );

  const updateNode = useCallback(
    (name: string): Promise<boolean> => {
      const update = updates.find((item) => item.name === name);
      if (!update || activeUpdates.current.has(name))
        return Promise.resolve(false);
      activeUpdates.current.add(name);
      setUpdateStates((state) => ({ ...state, [name]: _i18n.t("更新中…") }));
      const attempt = async () => {
        for (const source of updateSources(update)) {
          if (!(await downloadUpdate(name, source))) continue;
          if (await installedArchiveMatches(name, update)) return true;
        }
        return false;
      };
      return attempt().then(
        (updated) => {
          activeUpdates.current.delete(name);
          setUpdateStates((state) => ({
            ...state,
            [name]: _i18n.t(updated ? "已更新" : "更新失败"),
          }));
          return updated;
        },
        (error) => {
          console.error("Failed to update Mod", name, error);
          activeUpdates.current.delete(name);
          setUpdateStates((state) => ({
            ...state,
            [name]: _i18n.t("更新失败"),
          }));
          return false;
        },
      );
    },
    [downloadUpdate, installedArchiveMatches, updateSources, updates],
  );

  const everestRequirement = useMemo(
    () => findRequiredEverestVersion(nodes),
    [nodes],
  );
  const everestTooOld = Boolean(
    everestRequirement &&
    installedBuild > 0 &&
    everestRequirement.build > installedBuild,
  );
  const everestInstalling =
    everestInstallState.installingUrl !== null &&
    everestInstallState.status !== "Success" &&
    everestInstallState.status !== "Failed";
  const canUpdateEverest = Boolean(
    hasEverestUpdate && everestTarget && !everestInstalling,
  );
  const totalUpdateCount =
    updates.length + (hasEverestUpdate && everestTarget ? 1 : 0);

  const startEverestUpdate = useCallback(() => {
    if (!everestTarget || everestInstalling) return;
    if (everestInstallState.installingUrl !== null) {
      ctx.everest.clearInstallState();
    }
    ctx.everest.downloadAndInstallEverest(
      everestTarget.url,
      everestTarget.postInstallFixes,
    );
  }, [
    ctx.everest,
    everestInstallState.installingUrl,
    everestInstalling,
    everestTarget,
  ]);

  const updateAll = useCallback(() => {
    if (batchUpdateProgress) return;
    if (updates.length === 0 && !canUpdateEverest) return;

    if (canUpdateEverest && everestTarget) {
      startEverestUpdate();
    }

    if (updates.length === 0) return;

    const names = updates.map((update) => update.name);
    setBatchUpdateProgress({ completed: 0, total: names.length });

    let completed = 0;
    const markCompleted = () => {
      completed += 1;
      setBatchUpdateProgress({ completed, total: names.length });
    };

    void Promise.all(
      names.map((name) => updateNode(name).then(markCompleted, markCompleted)),
    )
      .then(() => reloadMods())
      .then(() =>
        setUpdateStates((state) =>
          Object.fromEntries(
            Object.entries(state).filter(([name]) => !names.includes(name)),
          ),
        ),
      )
      .catch(console.error)
      .finally(() => setBatchUpdateProgress(null));
  }, [
    batchUpdateProgress,
    canUpdateEverest,
    everestTarget,
    reloadMods,
    startEverestUpdate,
    updateNode,
    updates,
  ]);

  const deleteNode = useCallback(
    (name: string) => {
      const node = nodes[name];
      if (!node) return;
      const nodeIsAlwaysOn = alwaysOnMods.some(
        (alwaysOnName) => nodes[alwaysOnName]?.file === node.file,
      );
      const orphaned = collectOrphanDependencyNames({ name, nodes });
      createPopup(() => {
        const popup = useContext(PopupContext);
        // Deleting an enabled orphan is usually surprising (for example, an
        // independently installed map pack may also be a dependency). Keep
        // this safeguard enabled by default, while still allowing advanced
        // users to opt out explicitly.
        const [excludeEnabled, setExcludeEnabled] = useState(true);
        const [selected, setSelected] = useState<string[]>(() => {
          const defaults = deleteOrphansByDefault
            ? selectDefaultOrphanNames({
                names: orphaned,
                nodes,
                allowedTypes: orphanActionTypes,
                alwaysOnMods,
              })
            : [];
          return defaults.filter(
            (orphan) => !excludeEnabled || !nodes[orphan]?.enabled,
          );
        });
        const selectableOrphans = orphaned.filter(
          (orphan) => !excludeEnabled || !nodes[orphan]?.enabled,
        );
        return (
          <div className="popup-content delete-mod-popup">
            <div className="title">{_i18n.t("删除 Mod")}</div>
            <div className="delete-target">
              <strong>{name}</strong>
              <span>
                {node.version} · {node.file}
                {node.isDirectory && (
                  <b className="folder-kind-badge">{_i18n.t("文件夹")}</b>
                )}
                {` · ${formatSize(node.size)} · ${_i18n.t("上次修改")} ${formatModifiedAt(node.modifiedAt)} · `}
                {node.meta?.category ?? _i18n.t("未知类型")} ·{" "}
                {_i18n.t(node.enabled ? "已启用" : "已禁用")}
                {` · ${_i18n.t(nodeIsAlwaysOn ? "始终开启" : "非始终开启")}`}
              </span>
            </div>
            {node.dependedBy.length > 0 && (
              <div className="warning-section">
                <strong>{_i18n.t("以下 Mod 依赖此项目")}</strong>
                <span>{node.dependedBy.join(", ")}</span>
              </div>
            )}
            {orphaned.length > 0 && (
              <div className="orphan-section">
                <div className="orphan-heading">
                  <strong>{_i18n.t("同时删除不再被依赖的 Mod")}</strong>
                  <div className="orphan-actions">
                    <button
                      type="button"
                      onClick={() => setSelected(selectableOrphans)}
                    >
                      {_i18n.t("全选")}
                    </button>
                    <button type="button" onClick={() => setSelected([])}>
                      {_i18n.t("全不选")}
                    </button>
                  </div>
                </div>
                <label className="orphan-option">
                  <input
                    type="checkbox"
                    checked={excludeEnabled}
                    onChange={(event) => {
                      const next = event.target.checked;
                      setExcludeEnabled(next);
                      if (next) {
                        setSelected((current) =>
                          current.filter((orphan) => !nodes[orphan]?.enabled),
                        );
                      }
                    }}
                  />
                  <span>{_i18n.t("不删除已启用的 Mod")}</span>
                </label>
                <div className="orphan-list">
                  {orphaned.map((orphan) => {
                    const orphanNode = nodes[orphan];
                    const orphanIsAlwaysOn = alwaysOnMods.some(
                      (alwaysOnName) =>
                        nodes[alwaysOnName]?.file === orphanNode?.file,
                    );
                    return (
                      <label key={orphan}>
                        <input
                          type="checkbox"
                          checked={selected.includes(orphan)}
                          disabled={
                            excludeEnabled && Boolean(orphanNode?.enabled)
                          }
                          onChange={(event) =>
                            setSelected(
                              event.target.checked
                                ? [...selected, orphan]
                                : selected.filter((value) => value !== orphan),
                            )
                          }
                        />
                        <span className="orphan-mod-info">
                          <strong>{orphan}</strong>
                          <small>
                            <span>
                              {orphanNode?.meta?.category ??
                                _i18n.t("未知类型")}
                            </span>
                            <span
                              className={
                                orphanNode?.enabled ? "enabled" : "disabled"
                              }
                            >
                              {_i18n.t(
                                orphanNode?.enabled ? "已启用" : "已禁用",
                              )}
                            </span>
                            <span
                              className={orphanIsAlwaysOn ? "always-on" : ""}
                            >
                              {_i18n.t(
                                orphanIsAlwaysOn ? "始终开启" : "非始终开启",
                              )}
                            </span>
                          </small>
                        </span>
                      </label>
                    );
                  })}
                </div>
              </div>
            )}
            <div className="buttons">
              <button onClick={popup.hide}>{_i18n.t("取消")}</button>
              <button
                className="delete-confirm"
                onClick={() => {
                  const files = [name, ...selected].flatMap(
                    (selectedName) =>
                      nodes[selectedName]?.duplicateFiles.map(
                        (item) => item.file,
                      ) ?? [],
                  );
                  rpc.invoke("delete_mod_files", { modsFolderPath: modPath, fileNames: JSON.stringify(files) }).then(() => {
                      reloadMods();
                      popup.hide();
                    });
                }}
              >
                {_i18n.t("确认删除")}
              </button>
            </div>
          </div>
        );
      });
    },
    [
      alwaysOnMods,
      orphanActionTypes,
      deleteOrphansByDefault,
      modPath,
      nodes,
      reloadMods,
    ],
  );

  const showDuplicates = useCallback(
    (name: string) => {
      const node = nodes[name];
      if (!node || node.duplicateFiles.length < 2) return;
      const files = [...node.duplicateFiles].sort((left, right) => {
        const versionOrder = compareVersion(right.version, left.version);
        return versionOrder || right.modifiedAt - left.modifiedAt;
      });
      const defaultKeepFile = node.file;
      createPopup(() => {
        const popup = useContext(PopupContext);
        const [keepFile, setKeepFile] = useState(defaultKeepFile);
        const [deleteFiles, setDeleteFiles] = useState<string[]>([]);
        const [busy, setBusy] = useState(false);
        const [error, setError] = useState("");
        const enabledCount = files.filter((item) => item.enabled).length;
        const toggleDelete = (file: string) => {
          const next = deleteFiles.includes(file)
            ? deleteFiles.filter((value) => value !== file)
            : [...deleteFiles, file];
          setDeleteFiles(next);
          setError("");
          if (next.includes(keepFile)) {
            setKeepFile(
              files
                .map((item) => item.file)
                .find((value) => !next.includes(value)) ?? "",
            );
          }
        };
        const keepSelected = () => {
          if (!keepFile || busy) return;
          setBusy(true);
          setError("");
          const disabled = files
            .map((item) => item.file)
            .filter((file) => file !== keepFile);
          void (rpc.invoke("resolve_duplicate_mod_files", { gamePath, modName: name, keepFile, disabledFiles: JSON.stringify(disabled), profileEnabled, profileName: currentProfileName }) as Promise<string>)
            .then(async (result) => {
              if (result !== "Success") throw new Error(result);
              await reloadBlacklistState(gamePath);
              popup.hide();
            })
            .catch((reason) => {
              console.error("Failed to keep duplicate Mod file", reason);
              setError(_i18n.t("操作失败，请重试"));
            })
            .finally(() => setBusy(false));
        };
        return (
          <div className="popup-content duplicate-mod-popup">
            <div className="duplicate-header">
              <span className="duplicate-header-icon">
                <Icon name="warn" />
              </span>
              <div className="duplicate-header-text">
                <div className="title">
                  {_i18n.t("重复 Mod ·")} {name}
                </div>
                <p>
                  {_i18n.t("同名 Mod 只能启用一个文件，其余文件已自动禁用。")}
                </p>
              </div>
              <b className="duplicate-count">{files.length}</b>
            </div>
            <div className="duplicate-file-list">
              {files.map((item) => {
                const kept = item.file === keepFile;
                const marked = deleteFiles.includes(item.file);
                return (
                  <div
                    key={item.file}
                    className={`duplicate-file ${kept ? "kept" : ""} ${
                      marked ? "marked" : ""
                    }`}
                  >
                    <button
                      type="button"
                      className="duplicate-file-pick"
                      role="radio"
                      aria-checked={kept}
                      onClick={() => setKeepFile(item.file)}
                      title={_i18n.t("保留此文件")}
                    >
                      <span className="duplicate-radio" />
                      <span className="duplicate-file-info">
                        <strong>{item.file}</strong>
                        <small>
                          {item.version} · {formatSize(item.size)} ·{" "}
                          {_i18n.t("上次修改")}{" "}
                          {formatModifiedAt(item.modifiedAt)}
                          {item.isDirectory && (
                            <b className="folder-kind-badge">
                              {_i18n.t("文件夹")}
                            </b>
                          )}
                        </small>
                      </span>
                    </button>
                    <span
                      className={`duplicate-state ${
                        kept === item.enabled
                          ? item.enabled
                            ? "on"
                            : "off"
                          : "pending"
                      }`}
                    >
                      {_i18n.t(
                        kept
                          ? item.enabled
                            ? "已启用"
                            : "将启用"
                          : item.enabled
                            ? "将禁用"
                            : "已禁用",
                      )}
                    </span>
                    <button
                      type="button"
                      className={`duplicate-delete-toggle ${
                        marked ? "active" : ""
                      }`}
                      aria-pressed={marked}
                      onClick={() => toggleDelete(item.file)}
                      title={_i18n.t(marked ? "取消删除" : "标记删除")}
                    >
                      <Icon name="delete" />
                    </button>
                  </div>
                );
              })}
            </div>
            {error && <div className="duplicate-error">{error}</div>}
            <div className="buttons">
              <span className="duplicate-summary">
                {_i18n.t("已启用 {enabled} / {total} 个文件", {
                  enabled: enabledCount,
                  total: files.length,
                })}
              </span>
              <button onClick={popup.hide} disabled={busy}>
                {_i18n.t("取消")}
              </button>
              <button
                className="delete-confirm"
                disabled={deleteFiles.length === 0 || busy}
                onClick={() => {
                  setBusy(true);
                  setError("");
                  void rpc.invoke("delete_mod_files", { modsFolderPath: modPath, fileNames: JSON.stringify(deleteFiles) }).then(() => {
                      reloadMods();
                      popup.hide();
                    }).catch((reason) => {
                    console.error(
                      "Failed to delete duplicate Mod files",
                      reason,
                    );
                    setError(_i18n.t("操作失败，请重试"));
                    setBusy(false);
                  });
                }}
              >
                {_i18n.t("删除选中")} ({deleteFiles.length})
              </button>
              <button
                className="duplicate-keep-confirm"
                disabled={!keepFile || busy}
                onClick={keepSelected}
              >
                {_i18n.t("保留此文件")}
              </button>
            </div>
          </div>
        );
      });
    },
    [currentProfileName, gamePath, modPath, nodes, profileEnabled, reloadMods],
  );

  const startFullCheck = () => {
    if (fullCheckRunning) return;
    setFullCheckRunning(true);
    createPopup(
      () => {
        const popup = useContext(PopupContext);
        const [progress, setProgress] = useState<FullModCheckProgress>({
          current: 0,
          total: 0,
          file: "",
          done: false,
          issues: [],
        });
        useEffect(() => {
          rpc.stream("check_all_mod_contents", { modsFolderPath: modPath }, (data: string) => {
            const next = JSON.parse(data);
            setProgress(next);
            if (next.done) setFullCheckRunning(false);
          });
        }, []);
        return (
          <div className="popup-content full-mod-check-popup">
            <div className="title">{_i18n.t("检查 Mod 压缩包")}</div>
            {!progress.done ? (
              <div className="check-progress">
                <ProgressIndicator
                  value={progress.current}
                  max={progress.total || 1}
                  size={76}
                />
                <span>
                  {progress.current}/{progress.total}
                </span>
                <small>{progress.file}</small>
              </div>
            ) : progress.issues.length === 0 ? (
              <div className="check-result success">
                <Icon name="i-tick" />
                <span>{_i18n.t("全部 Mod 压缩包均可正常读取")}</span>
              </div>
            ) : (
              <div className="check-result">
                <strong>
                  {_i18n.t("发现 {count} 个问题", {
                    count: progress.issues.length,
                  })}
                </strong>
                <div className="issue-list">
                  {progress.issues.map((issue) => (
                    <div key={issue.file}>
                      <b>{issue.file}</b>
                      <span>{issue.error}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}
            <div className="buttons">
              {progress.done && progress.issues.length > 0 && (
                <button
                  onClick={() =>
                    rpc.invoke("delete_mod_files", { modsFolderPath: modPath, fileNames: JSON.stringify(
                        progress.issues.map((issue) => issue.file),
                      ) }).then(() => {
                        reloadMods();
                        popup.hide();
                      })
                  }
                >
                  {_i18n.t("删除损坏文件")}
                </button>
              )}
              <button disabled={!progress.done} onClick={popup.hide}>
                {progress.done ? _i18n.t("完成") : _i18n.t("检查中…")}
              </button>
            </div>
          </div>
        );
      },
      { cancelable: false, className: "full-mod-check-overlay" },
    );
  };

  const detailBridgeRef = useRef({
    switchNodes,
    deleteNode,
    showDuplicates,
    updateNode,
    downloadMissing,
    fullByName,
    updateNames,
    updateVersions,
    updateStates,
    showUpdate,
  });
  detailBridgeRef.current = {
    switchNodes,
    deleteNode,
    showDuplicates,
    updateNode,
    downloadMissing,
    fullByName,
    updateNames,
    updateVersions,
    updateStates,
    showUpdate,
  };

  const actions = useMemo<ManageActions>(
    () => ({
      switchNodes,
      deleteNode,
      showDuplicates,
      updateNode,
      downloadMissing,
      showDetails(name) {
        const node = useManageStore.getState().nodes[name];
        if (!node) return;
        openManageModDetail({
          modName: name,
          getCatalogMod: (targetName) =>
            detailBridgeRef.current.fullByName.get(
              targetName.trim().toLocaleLowerCase(),
            ),
          modPath,
          currentEverestVersion,
          checkOptional,
          autoUseSubmissionNameAsComment,
          getUpdateInfo: (targetName) => {
            const bridge = detailBridgeRef.current;
            return {
              hasUpdate:
                bridge.showUpdate && bridge.updateNames.has(targetName),
              version: bridge.updateVersions[targetName],
              state: bridge.updateStates[targetName],
            };
          },
          actions: {
            switchNodes: (names, enabled, recursive) =>
              detailBridgeRef.current.switchNodes(names, enabled, recursive),
            updateNode: (targetName) =>
              detailBridgeRef.current.updateNode(targetName),
            downloadMissing: (targetName) =>
              detailBridgeRef.current.downloadMissing(targetName),
            showDuplicates: (targetName) =>
              detailBridgeRef.current.showDuplicates(targetName),
            deleteNode: (targetName) =>
              detailBridgeRef.current.deleteNode(targetName),
            toggleAlwaysOn: (targetName) => {
              const liveNodes = useManageStore.getState().nodes;
              const liveAlwaysOn = useAppStore.getState().alwaysOnMods;
              const file = liveNodes[targetName]?.file;
              if (!file) return;
              const packageIsAlwaysOn = liveAlwaysOn.some(
                (value) => liveNodes[value]?.file === file,
              );
              setAlwaysOnMods(
                packageIsAlwaysOn
                  ? liveAlwaysOn.filter(
                      (value) => liveNodes[value]?.file !== file,
                    )
                  : [...liveAlwaysOn, targetName],
              );
            },
            setComment: (targetName, comment) => {
              const liveComments = useAppStore.getState().modComments;
              setComments({ ...liveComments, [targetName]: comment });
            },
          },
        });
      },
      toggleAlwaysOn(name) {
        const file = nodes[name]?.file;
        if (!file) return;
        const packageIsAlwaysOn = alwaysOnMods.some(
          (value) => nodes[value]?.file === file,
        );
        setAlwaysOnMods(
          packageIsAlwaysOn
            ? alwaysOnMods.filter((value) => nodes[value]?.file !== file)
            : [...alwaysOnMods, name],
        );
      },
      updateNames: showUpdate ? updateNames : new Set<string>(),
      updateVersions,
      updateStates,
      alwaysOnMods,
      comments,
      autoUseSubmissionNameAsComment,
      setComment(name, comment) {
        setComments({ ...comments, [name]: comment });
      },
      isPinned(name) {
        return isPinnedToModOptions(modOptionsOrder, nodes[name]?.file);
      },
      togglePinned(name) {
        const file = nodes[name]?.file;
        if (!file || !gamePath) return;
        const next = toggleModOptionsPin(modOptionsOrder, file);
        setModOptionsOrder(next);
        rpc
          .invoke("set_mod_options_order", {
            gamePath,
            order: JSON.stringify(next),
          })
          .then((result: string) => {
            if (result !== "Success") throw new Error(result);
          })
          .catch((error) => {
            console.error("Failed to write the Mod Options order", error);
            setModOptionsOrder(modOptionsOrder);
          });
      },
      checkOptional,
      fullTree,
      showDetailed,
      currentEverestVersion,
    }),
    [
      autoUseSubmissionNameAsComment,
      alwaysOnMods,
      checkOptional,
      comments,
      currentEverestVersion,
      currentProfile,
      currentProfileName,
      deleteNode,
      downloadMissing,
      fullByName,
      fullTree,
      gamePath,
      modOptionsOrder,
      profileEnabled,
      nodes,
      setAlwaysOnMods,
      setComments,
      setCurrentProfile,
      setProfilesCallback,
      showDetailed,
      showDuplicates,
      showUpdate,
      switchNodes,
      updateNames,
      updateNode,
      updateStates,
      updateVersions,
    ],
  );

  const activeFilterCount =
    filters.types.length +
    Number(filters.enabled !== "all") +
    Number(filters.health !== "all") +
    Number(filters.updateOnly) +
    Number(filters.duplicateOnly) +
    Number(filters.showHiddenTypes) +
    Number(rootOnly) +
    Number(fullTree);
  const resetManageFilters = () => {
    resetFilters();
    setRootOnly(false);
    setFullTree(false);
    setFiltersSuspended(false);
  };

  if (noEverest) return noEverest;

  return (
    <div
      className={`manage-page${profileEnabled ? "" : " profiles-disabled"}${mobileProfilesOpen ? " mobile-profiles-open" : ""}`}
      data-nav-scope
      onKeyDown={(event) => {
        // 在搜索框里按 ↓ 应该走进列表，而不是挪光标
        if (event.key !== "ArrowDown" || !isTextEntryTarget(event.target)) return;
        if ((event.target as HTMLElement).closest('[role="dialog"], .popup-container'))
          return;
        event.preventDefault();
        focusFirstNavigationItem(event.currentTarget);
      }}
    >
      <ManageActionsContext.Provider value={actions}>
        {profileEnabled && (
          <div className="mobile-manage-tabs centered-tab-buttons">
            <button
              type="button"
              aria-pressed={!mobileProfilesOpen}
              className={!mobileProfilesOpen ? "selected" : ""}
              onClick={() => setMobileProfilesOpen(false)}
            >
              {_i18n.t("Mod 管理")}
            </button>
            <button
              type="button"
              aria-pressed={mobileProfilesOpen}
              className={mobileProfilesOpen ? "selected" : ""}
              onClick={() => setMobileProfilesOpen(true)}
            >
              {_i18n.t("Profile 选择")} ({profiles.length})
            </button>
          </div>
        )}
        <section className="manage-main">
          <header className="manage-toolbar">
            <div className="manage-title-block">
              <h1>{_i18n.t("Mod 管理")}</h1>
              <span>
                {_i18n.t("{visible} / {total} 个 Mod", {
                  visible: visibleRoots.length,
                  total: Object.keys(nodes).length,
                })}
              </span>
            </div>
            <div className="manage-search">
              <Icon name="search" />
              <input
                type="search"
                value={filters.query}
                onChange={(event) => setQuery(event.target.value)}
                aria-label={_i18n.t("搜索")}
                placeholder={_i18n.t("搜索名称、备注、作者或文件…")}
              />
              {filters.query && (
                <button className="ui-fade-enter" onClick={() => setQuery("")}>
                  <Icon name="i-cross" />
                </button>
              )}
            </div>
            <div className="toolbar-menu-wrap" ref={filterWrapRef}>
              <Button
                className={`toolbar-icon-button ${filterOpen ? "active" : ""}`}
                onClick={() => setFilterOpen(!filterOpen)}
              >
                <Icon name="filter" />
                {activeFilterCount > 0 && (
                  <span className="toolbar-count ui-pop-enter">
                    {activeFilterCount}
                  </span>
                )}
              </Button>
              {filterMounted && (
                <div
                  className={`manage-filter-popup ${
                    filterClosing ? "ui-popover-exit" : "ui-popover-enter"
                  }`}
                >
                  <div className="popup-heading">
                    <strong>{_i18n.t("筛选已下载 Mod")}</strong>
                    <button onClick={resetManageFilters}>
                      {_i18n.t("重置")}
                    </button>
                  </div>
                  <label>
                    <span>{_i18n.t("启用状态")}</span>
                    <select
                      value={filters.enabled}
                      onChange={(event) =>
                        setEnabledFilter(
                          event.target.value as typeof filters.enabled,
                        )
                      }
                    >
                      <option value="all">{_i18n.t("全部")}</option>
                      <option value="enabled">{_i18n.t("已启用")}</option>
                      <option value="disabled">{_i18n.t("已禁用")}</option>
                    </select>
                  </label>
                  <label>
                    <span>{_i18n.t("依赖状态")}</span>
                    <select
                      value={filters.health}
                      onChange={(event) =>
                        setHealthFilter(
                          event.target.value as typeof filters.health,
                        )
                      }
                    >
                      <option value="all">{_i18n.t("全部")}</option>
                      <option value="healthy">{_i18n.t("正常")}</option>
                      <option value="issues">{_i18n.t("有问题")}</option>
                      <option value="missing">{_i18n.t("缺失依赖")}</option>
                    </select>
                  </label>
                  <div className="filter-checks">
                    <label>
                      <input
                        type="checkbox"
                        checked={filters.updateOnly}
                        onChange={(event) =>
                          setUpdateOnly(event.target.checked)
                        }
                      />
                      {_i18n.t("仅显示可更新")}
                    </label>
                    <label>
                      <input
                        type="checkbox"
                        checked={filters.duplicateOnly}
                        onChange={(event) =>
                          setDuplicateOnly(event.target.checked)
                        }
                      />
                      {_i18n.t("仅显示重复 Mod")}
                    </label>
                    <label>
                      <input
                        type="checkbox"
                        checked={rootOnly}
                        onChange={(event) => setRootOnly(event.target.checked)}
                      />
                      {_i18n.t("只显示不被依赖的Mod")}
                    </label>
                    <label>
                      <input
                        type="checkbox"
                        checked={filters.showHiddenTypes}
                        onChange={(event) =>
                          setShowHiddenTypes(event.target.checked)
                        }
                      />
                      {_i18n.t("显示设置中隐藏的类型")}
                    </label>
                  </div>
                  <div className="filter-type-title">{_i18n.t("类型")}</div>
                  <div className="filter-type-list">
                    {MOD_TYPE_OPTIONS.map((type) => (
                      <label key={type}>
                        <input
                          type="checkbox"
                          checked={filters.types.includes(type)}
                          onChange={() => toggleType(type)}
                        />
                        <span>{type}</span>
                      </label>
                    ))}
                  </div>
                </div>
              )}
            </div>
            <div className="toolbar-menu-wrap" ref={actionsWrapRef}>
              <Button
                className={`toolbar-action-button ${
                  actionMenuOpen ? "active" : ""
                }`}
                onClick={() => setActionMenuOpen(!actionMenuOpen)}
              >
                {_i18n.t("操作")} <Icon name="i-down" />
              </Button>
              {actionMenuMounted && (
                <div
                  className={`manage-action-menu ${
                    actionMenuClosing ? "ui-popover-exit" : "ui-popover-enter"
                  }`}
                >
                  <button onClick={() => rpc.invoke("open_url", { url: modPath })}>
                    <Icon name="file" />
                    {_i18n.t("打开 Mods 文件夹")}
                  </button>
                  <button onClick={() => confirmBatchSwitch(true)}>
                    <Icon name="i-tick" />
                    {_i18n.t("启用全部")}
                  </button>
                  <button onClick={() => confirmBatchSwitch(false)}>
                    <Icon name="i-cross" />
                    {_i18n.t("禁用全部")}
                  </button>
                  <button
                    onClick={() =>
                      switchNodes(
                        Object.values(nodes)
                          .filter((node) => node.enabled)
                          .map((node) => node.name),
                        true,
                      )
                    }
                  >
                    <Icon name="replay" />
                    {_i18n.t("启用全部依赖")}
                  </button>
                  <button onClick={expandAll}>
                    <Icon name="i-down" />
                    {_i18n.t("展开全部")}
                  </button>
                  <button onClick={collapseAll}>
                    <Icon name="i-right" />
                    {_i18n.t("收起全部")}
                  </button>
                  <button onClick={startFullCheck}>
                    <Icon name="warn" />
                    {fullCheckRunning
                      ? _i18n.t("检查中…")
                      : _i18n.t("检查 Mod 压缩包")}
                  </button>
                </div>
              )}
            </div>
          </header>
          <Collapse
            open={
              (showUpdate && totalUpdateCount > 0) ||
              missingDependencies.length > 0 ||
              everestTooOld ||
              everestInstalling
            }
            appear
          >
            <div className="manage-notice-bar">
              {showUpdate && updates.length > 0 && (
                <button
                  type="button"
                  disabled={batchUpdateProgress !== null}
                  onClick={updateAll}
                >
                  {batchUpdateProgress
                    ? `${_i18n.t("更新中…")} (${Math.max(
                        0,
                        batchUpdateProgress.total -
                          batchUpdateProgress.completed,
                      )} / ${batchUpdateProgress.total})`
                    : hasEverestUpdate && everestTarget
                      ? _i18n.t("更新全部 ({count} Mod + Everest)", {
                          count: updates.length,
                        })
                      : _i18n.t("更新全部 ({count})", {
                          count: updates.length,
                        })}
                </button>
              )}
              {everestInstalling ? (
                <button
                  type="button"
                  title={everestInstallState.status ?? undefined}
                  onClick={() => ctx.pageController.setPage("Everest")}
                >
                  {_i18n.t("Everest 更新中…")}
                </button>
              ) : (showUpdate || everestTooOld) &&
                hasEverestUpdate &&
                everestTarget ? (
                <button
                  type="button"
                  title={
                    everestTooOld && everestRequirement
                      ? everestRequirement.requiredBy.join(", ")
                      : undefined
                  }
                  onClick={startEverestUpdate}
                >
                  {everestTooOld
                    ? _i18n.t("需更新 Everest → {version}", {
                        version: everestTarget.version,
                      })
                    : _i18n.t("Everest 可更新至 {version}", {
                        version: everestTarget.version,
                      })}
                </button>
              ) : everestTooOld && everestRequirement ? (
                <button
                  type="button"
                  title={everestRequirement.requiredBy.join(", ")}
                  onClick={() => ctx.pageController.setPage("Everest")}
                >
                  {_i18n.t("Everest 版本过低（需 {version}）", {
                    version: everestRequirement.version,
                  })}
                </button>
              ) : null}
              {missingDependencies.length > 0 && (
                <button
                  type="button"
                  disabled={fixingDependencies}
                  onClick={() => {
                    setFixingDependencies(true);
                    void downloadMissingBatch(
                      missingDependencies.map((dependency) => dependency.name),
                    )
                      .then(() => reloadMods())
                      .finally(() => setFixingDependencies(false));
                  }}
                >
                  {_i18n.t("安装缺失依赖")} ({missingDependencies.length})
                </button>
              )}
            </div>
          </Collapse>

          <Collapse
            open={
              hasSearchQuery &&
              (hiddenKeywordMatchCount > 0 || filtersSuspended)
            }
            appear
          >
            <div className="manage-filter-hint">
              <span>
                {_i18n.t("部分搜索结果被筛选条件隐藏")}
                {hiddenKeywordMatchCount > 0
                  ? ` (${hiddenKeywordMatchCount})`
                  : ""}
              </span>
              <button onClick={() => setFiltersSuspended((value) => !value)}>
                {filtersSuspended
                  ? _i18n.t("恢复筛选条件")
                  : _i18n.t("暂时关闭筛选条件")}
              </button>
            </div>
          </Collapse>

          <div className="manage-tree-scroll">
            {visibleRoots.length > 0 ? (
              visibleRoots.map((name) => (
                <ManageTreeNode key={name} name={name} />
              ))
            ) : (
              <div className="manage-empty ui-fade-enter">
                <Icon name="search" />
                <strong>{_i18n.t("没有符合筛选条件的 Mod")}</strong>
                <button onClick={resetManageFilters}>
                  {_i18n.t("清除筛选")}
                </button>
              </div>
            )}
          </div>
        </section>

        {profileEnabled && (
          <aside className="manage-side">
            <div className="side-section profile-section">
              <div className="side-title">
                <span>{_i18n.t("Profile")}</span>
                <div className="profile-title-actions">
                  <small>{profiles.length}</small>
                  <button
                    type="button"
                    className="profile-folder"
                    title={_i18n.t("打开预设文件夹")}
                    onClick={() =>
                      void rpc.invoke("open_url", { url: `${gamePath}/celemod_blacklist_profiles` })
                    }
                  >
                    <Icon name="folder" />
                  </button>
                  <div className="profile-import-wrap">
                    <button
                      type="button"
                      className="profile-import"
                      title={_i18n.t("导入预设")}
                      onClick={() => setProfileImportOpen((value) => !value)}
                    >
                      <Icon name="import" />
                    </button>
                    {profileImportMounted && (
                      <div
                        className={`profile-import-menu ${
                          profileImportClosing
                            ? "ui-popover-exit"
                            : "ui-popover-enter"
                        }`}
                      >
                        <button
                          onClick={() => {
                            createPopup(() => (
                              <ProfileModListImportPopup
                                gamePath={gamePath}
                                catalog={catalog}
                                onImported={() => {
                                  setProfileImportOpen(false);
                                  void reloadBlacklistState(gamePath);
                                }}
                              />
                            ));
                          }}
                        >
                          {_i18n.t("粘贴 Mod 列表")}
                        </button>
                        <button
                          onClick={() => {
                            void rpc.openDialog({
                              multiple: false,
                              filters: [
                                {
                                  name: "CeleMod Profile",
                                  extensions: ["json"],
                                },
                              ],
                            })
                              .then((source) => {
                                if (typeof source !== "string") return;
                                return installProfileFile(
                                  gamePath,
                                  source,
                                  () => {
                                    setProfileImportOpen(false);
                                    void reloadBlacklistState(gamePath);
                                  },
                                );
                              })
                              .catch(console.error);
                          }}
                        >
                          {_i18n.t("导入 CeleMod 预设")}
                        </button>
                        {olympusProfiles.length > 0 && (
                          <button
                            onClick={() => {
                              createPopup(() => {
                                const popup = useContext(PopupContext);
                                const [selected, setSelected] =
                                  useState<string[]>(olympusProfiles);
                                return (
                                  <div className="popup-content olympus-import-popup">
                                    <div className="title">
                                      {_i18n.t("导入 Olympus 预设")}
                                    </div>
                                    <div className="content">
                                      {olympusProfiles.map((name) => (
                                        <label key={name}>
                                          <input
                                            type="checkbox"
                                            checked={selected.includes(name)}
                                            onChange={() =>
                                              setSelected((names) =>
                                                names.includes(name)
                                                  ? names.filter(
                                                      (item) => item !== name,
                                                    )
                                                  : [...names, name],
                                              )
                                            }
                                          />
                                          {name}
                                        </label>
                                      ))}
                                    </div>
                                    <div className="buttons">
                                      <button onClick={popup.hide}>
                                        {_i18n.t("取消")}
                                      </button>
                                      <button
                                        disabled={selected.length === 0}
                                        onClick={() => {
                                          void installOlympusProfiles(
                                            gamePath,
                                            selected,
                                            () => {
                                              setProfileImportOpen(false);
                                              popup.hide();
                                              void reloadBlacklistState(
                                                gamePath,
                                              );
                                            },
                                          ).catch(console.error);
                                        }}
                                      >
                                        {_i18n.t("导入")}
                                      </button>
                                    </div>
                                  </div>
                                );
                              });
                            }}
                          >
                            {_i18n.t("导入 Olympus 预设")}
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              </div>
              <div className="profile-list">
                {profiles.map((profile) => (
                  <div
                    key={profile.name}
                    className={`profile-row ${
                      profile.name === currentProfileName ? "selected" : ""
                    }`}
                  >
                    <button
                      type="button"
                      className="profile-select"
                      onClick={() => {
                        setCurrentProfileName(profile.name);
                        setCurrentProfile(profile);
                      }}
                    >
                      <span className="profile-name">{profile.name}</span>
                      <small>{profile.enabled_mods.length}</small>
                    </button>
                    <div className="profile-export-wrap">
                      <button
                        type="button"
                        className="profile-export"
                        title={_i18n.t("导出预设")}
                        onClick={() => {
                          createPopup(() => (
                            <ProfileExportPopup
                              profile={profile}
                              nodes={nodes}
                            />
                          ));
                        }}
                      >
                        <Icon name="save" />
                      </button>
                    </div>
                    <button
                      type="button"
                      className="profile-rename"
                      title={_i18n.t("重命名预设")}
                      onClick={() =>
                        showProfileRename(gamePath, profile.name, () =>
                          reloadBlacklistState(gamePath),
                        )
                      }
                    >
                      <Icon name="edit" />
                    </button>
                    <button
                      type="button"
                      className="profile-delete"
                      title={_i18n.t("删除")}
                      onClick={() => {
                        void rpc.invoke("remove_mod_blacklist_profile", { gamePath, profileName: profile.name })
                          .then((result) => {
                            if (String(result) !== "Success")
                              throw new Error(String(result));
                            return reloadBlacklistState(gamePath);
                          })
                          .catch(console.error);
                      }}
                    >
                      <Icon name="delete" />
                    </button>
                  </div>
                ))}
              </div>
              <div className="profile-create">
                <input
                  value={profileNameInput}
                  maxLength={30}
                  onChange={(event) => setProfileNameInput(event.target.value)}
                  placeholder={_i18n.t("新 Profile 名称")}
                />
                <button
                  onClick={() => {
                    const name = profileNameInput.trim();
                    if (
                      !name ||
                      profiles.some((profile) => profile.name === name)
                    )
                      return;
                    void rpc.invoke("new_mod_blacklist_profile", { gamePath, profileName: name })
                      .then((result) => {
                        if (String(result) !== "Success")
                          throw new Error(String(result));
                        const profile = { name, enabled_mods: [] };
                        setProfilesCallback((items) => [...items, profile]);
                        setCurrentProfileName(name);
                        setCurrentProfile(profile);
                        setProfileNameInput("");
                      })
                      .catch(console.error);
                  }}
                >
                  <Icon name="i-tick" />
                </button>
              </div>
            </div>
          </aside>
        )}
      </ManageActionsContext.Provider>
    </div>
  );
};
