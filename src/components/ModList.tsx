import _i18n from "src/i18n";
import {
  Fragment,
  memo,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { CSSProperties } from "react";
import "./ModList.scss";
import { Button } from "./Button";
import { Icon } from "./Icon";
import { Awaitable } from "../utils";
import { useVirtualizer } from "@tanstack/react-virtual";
import { Content } from "../api/wegfan";
import type { LocalSubmission } from "../api/modCatalog";
import { useAppStore, useAutoDisableNewMods } from "../states";
import { useDownloadStore } from "../stores/download";
import { PopupContext, createPopup } from "./Popup";
import { ProgressIndicator } from "./Progress";
import { useAnimatedPresence } from "./Motion";
import { pickDownloadFiles } from "../downloadFiles";
import { openSearchModDetail, type ModDetailPayload } from "./ModDetailModal";
// @ts-ignore
import celemodIcon from "../resources/Celemod.png";
import { rpc } from "../rpc";
import { NAVIGATION_KEYS } from "../uiNavigation";

const processLargeNum = (num: number) => {
  if (num < 1000) return num.toString();
  if (num < 1000000) return (num / 1000).toFixed(1) + "k";
  if (num < 1000000000) return (num / 1000000).toFixed(1) + "m";
  return (num / 1000000000).toFixed(1) + "b";
};

const formatShortDate = (dateValue: string | Date) => {
  const date = new Date(dateValue);
  if (Number.isNaN(date.getTime())) return "--";
  const pad = (value: number) => value.toString().padStart(2, "0");
  return `${date.getFullYear().toString().slice(-2)}/${pad(
    date.getMonth() + 1,
  )}/${pad(date.getDate())}`;
};

const getCategoryLabel = (category: string) => {
  const categoryI18nMap: Record<string, string> = {
    Map: _i18n.t("地图"),
    Maps: _i18n.t("地图"),
    Assets: _i18n.t("资源"),
    Effects: _i18n.t("特效"),
    Dialog: _i18n.t("对话"),
    "Other/Misc": _i18n.t("其他"),
    Helpers: _i18n.t("辅助"),
    "Lönn Plugin": _i18n.t("辅助"),
    Skins: _i18n.t("皮肤"),
    Mechanics: _i18n.t("机制"),
    UI: "UI",
  };

  return categoryI18nMap[category]
    ? _i18n.t(categoryI18nMap[category])
    : category;
};

const BackgroundEle = memo(
  ({ preview, name }: { preview: string; name: string }) => {
    const src = preview + "?w=560";
    const imgRef = useRef<HTMLImageElement>(null);
    const [loaded, setLoaded] = useState(false);

    useEffect(() => {
      const img = imgRef.current;
      if (img?.complete && img.naturalWidth > 0) {
        setLoaded(true);
      } else {
        setLoaded(false);
      }
    }, [preview]);

    return (
      <Fragment>
        <div className="mod-media">
          <img
            ref={imgRef}
            className={loaded ? "is-loaded" : undefined}
            src={src}
            alt=""
            aria-hidden="true"
            loading="lazy"
            decoding="async"
            onLoad={() => setLoaded(true)}
            onError={() => setLoaded(true)}
          />
          <div className="mod-media-shade" />
          <span className="sr-only">{name}</span>
        </div>
        <div className="mod-info-backdrop" aria-hidden="true">
          <img
            className={loaded ? "is-loaded" : undefined}
            src={src}
            alt=""
            loading="lazy"
            decoding="async"
          />
        </div>
      </Fragment>
    );
  },
);

const CARD_HEIGHT = 242;
const LIST_CARD_HEIGHT = 64;
const CARD_MIN_WIDTH = 300;
const GRID_GAP = 16;
const GRID_PADDING = 14;

export type ModDetailInfo = ModDetailPayload;

export interface FileToDownload {
  name: string;
  url: string;
  id: string;
  size: string;
  description?: string;
  downloads?: number;
  mods?: { name: string; version: string }[];
  isInstalled?: boolean;
  isPrimary?: boolean;
}

interface InstalledModSummary {
  game_banana_id: number;
  name: string;
  version: string;
}

export interface ModInfo {
  name: string;
  subtitle?: string;
  downloadKey?: string;
  downloadUrl: () => Awaitable<string | FileToDownload[]>;
  previewUrl: string;
  author: string;
  other: string;
  category?: string;
  subCategory?: string | null;
  stats?: {
    likes: number;
    views: number;
    downloads: number;
    sizeBytes?: number;
  };
  dates?: {
    published: Date;
    updated: Date;
  };
  cloudLookup?: {
    submissionId?: string;
    gameBananaId?: number | null;
    searchName?: string;
  };
  detail?: () => Promise<ModDetailInfo>;
}
export const Mod = memo(
  (props: {
    mod: ModInfo;
    onClick?: any;
    expanded?: boolean;
    modFolder: string;
    isInstalled: boolean;
    /** 键盘/手柄导航用的序号，给了才进焦点环 */
    navIndex?: number;
    activeNavIndex?: number;
    onNavigate?: (index: number, key: string) => void;
    onFocusIndex?: (index: number) => void;
  }) => {
    const downloadMod = useDownloadStore((state) => state.downloadMod);
    const [autoDisableNewMods] = useAutoDisableNewMods();
    const { mod } = props;
    const preview = mod.previewUrl;
    const downloadOwnerId = mod.downloadKey ?? mod.name;
    const downloadTask = useDownloadStore(
      (state) =>
        Object.values(state.tasks).find(
          (task) => task.ownerId === downloadOwnerId,
        ) ?? state.tasks[mod.name],
    );
    const downloadActive =
      downloadTask?.state === "pending" && !downloadTask.canceled;
    const downloadProgress = Math.max(
      0,
      Math.min(100, Number(downloadTask?.progress ?? 0)),
    );

    const openDetail = useCallback(() => {
      if (!mod.detail) return;
      openSearchModDetail({
        name: mod.name,
        subtitle: mod.subtitle,
        author: mod.author,
        category: mod.category,
        subCategory: mod.subCategory,
        previewUrl: mod.previewUrl,
        isInstalled: props.isInstalled,
        downloadKey: downloadOwnerId,
        stats: mod.stats,
        dates: mod.dates,
        loadDetail: mod.detail,
        loadFiles: mod.downloadUrl,
        cloudLookup: mod.cloudLookup,
        onDownloadFile: (name, fileSource) => {
          downloadMod(name, fileSource, {
            autoDisableNewMods,
            ownerId: downloadOwnerId,
          });
        },
      });
    }, [
      autoDisableNewMods,
      downloadMod,
      downloadOwnerId,
      mod,
      props.isInstalled,
    ]);

    const handleCardClick =
      props.onClick ?? (mod.detail ? openDetail : undefined);

    const navIndex = props.navIndex;
    const isActive = navIndex !== undefined && navIndex === props.activeNavIndex;

    return (
      <div
        onClick={handleCardClick}
        onKeyDown={
          navIndex === undefined
            ? undefined
            : (event) => {
                if (event.key === "Enter" || event.key === " ") {
                  if (!handleCardClick) return;
                  event.preventDefault();
                  event.currentTarget.click();
                  return;
                }
                if (!NAVIGATION_KEYS.includes(event.key)) return;
                event.preventDefault();
                props.onNavigate?.(navIndex, event.key);
              }
        }
        onFocus={
          navIndex === undefined
            ? undefined
            : () => props.onFocusIndex?.(navIndex)
        }
        tabIndex={navIndex === undefined ? undefined : isActive ? 0 : -1}
        data-nav-item={navIndex === undefined ? undefined : true}
        data-nav-index={navIndex}
        className={`mod ${props.expanded ? "expanded" : ""} ${
          handleCardClick ? "is-clickable" : ""
        }`.trim()}
        key={mod.name}
      >
        <BackgroundEle preview={preview} name={mod.name} />

        <div className="mod-badges">
          {props.isInstalled && (
            <span className="mod-installed-badge ui-pop-enter">
              <Icon name="i-tick" />
              {_i18n.t("已安装")}
            </span>
          )}
          {mod.category && (
            <span className="mod-category-badge">{mod.category}</span>
          )}
        </div>

        <div className="operations">
          <Button
            title={
              downloadActive
                ? `${Math.round(downloadProgress)}%`
                : props.isInstalled
                  ? _i18n.t("已安装")
                  : _i18n.t("下载")
            }
            aria-label={
              downloadActive
                ? `${Math.round(downloadProgress)}%`
                : props.isInstalled
                  ? _i18n.t("已安装")
                  : _i18n.t("下载")
            }
            onClick={async (event) => {
              event.stopPropagation();
              if (props.isInstalled) return;

              const down = (name: string, fileid: string) => {
                downloadMod(name, fileid, {
                  autoDisableNewMods,
                  ownerId: downloadOwnerId,
                });
              };

              if (downloadTask) {
                if (downloadTask.state === "failed" && downloadTask.source) {
                  downloadMod(downloadTask.name, downloadTask.source, {
                    force: true,
                    autoDisableNewMods,
                    ownerId: downloadOwnerId,
                  });
                }
                return;
              }

              let ctx: any;
              createPopup(() => {
                const popupCtx = useContext(PopupContext);
                const [downloads, setDownloads] = useState<
                  FileToDownload[] | null
                >(null);
                const [error, setError] = useState<string | null>(null);
                ctx = {
                  hide() {
                    popupCtx.hide();
                  },
                  setDownloads(data: any) {
                    setDownloads(data);
                  },
                  setError(data: any) {
                    setError(data);
                  },
                };

                if (downloads === null && error === null)
                  return (
                    <div
                      className="ui-fade-enter"
                      style={{
                        width: "min-content",
                      }}
                    >
                      <ProgressIndicator infinite />
                    </div>
                  );

                return (
                  <div
                    className="download-file-popup"
                    onClick={(e) => {
                      if (e.target === e.currentTarget) ctx.hide();
                    }}
                  >
                    {downloads && (
                      <div
                        className="download-file-dialog ui-panel-enter"
                        onClick={(event) => event.stopPropagation()}
                      >
                        <div className="download-file-header">
                          <span className="download-file-header-icon">
                            <Icon name="file" />
                          </span>
                          <div className="download-file-heading">
                            <strong title={mod.name}>{mod.name}</strong>
                            <span>{downloads.length}</span>
                          </div>
                          <button
                            type="button"
                            className="download-file-close"
                            title={_i18n.t("关闭")}
                            aria-label={_i18n.t("关闭")}
                            onClick={() => popupCtx.hide()}
                          >
                            <Icon name="i-cross" />
                          </button>
                        </div>

                        <div className="download-file-list">
                          {downloads.map((file) => (
                            <button
                              type="button"
                              key={`${file.id}-${file.name}`}
                              className={`file ${
                                file.isPrimary ? "file-primary" : ""
                              } ${file.isInstalled ? "file-installed" : ""}`}
                              onClick={() => {
                                down(
                                  file.name,
                                  parseInt(file.id) === -1 ? file.url : file.id,
                                );
                                popupCtx.hide();
                              }}
                            >
                              <span className="file-icon">
                                <Icon
                                  name={file.isInstalled ? "i-tick" : "file"}
                                />
                              </span>
                              <span className="file-content">
                                <span className="name" title={file.name}>
                                  {file.name}
                                </span>
                                <span className="info">
                                  <span className="size">{file.size}</span>
                                  <span className="id">#{file.id}</span>
                                  {file.isInstalled && (
                                    <span className="installed-badge">
                                      <Icon name="i-tick" />
                                      {_i18n.t("已安装")}
                                    </span>
                                  )}
                                </span>
                                <span className="url" title={file.url}>
                                  {file.url}
                                </span>
                              </span>
                              <span className="file-action">
                                <Icon name="download" />
                              </span>
                            </button>
                          ))}
                        </div>
                      </div>
                    )}

                    {error && (
                      <span className="download-file-error ui-panel-enter">
                        {error}
                      </span>
                    )}
                  </div>
                );
              });

              const downloadInfo = await mod.downloadUrl();

              if (typeof downloadInfo === "string") {
                ctx.hide();
                down(mod.name, downloadInfo);
              } else {
                if (downloadInfo.length === 1) {
                  const [file] = downloadInfo;
                  ctx.hide();
                  // Files only the mirror hosts have no GameBanana file id:
                  // hand their URL to the downloader instead of id "-1".
                  down(
                    file.name,
                    parseInt(file.id) === -1 ? file.url : file.id,
                  );
                } else if (downloadInfo.length === 0) {
                  ctx.setError(_i18n.t("文件列表为空"));
                } else {
                  ctx.setDownloads(downloadInfo);
                }
              }
            }}
          >
            {props.isInstalled ? (
              <Icon name="i-tick" />
            ) : downloadTask ? (
              downloadActive ? (
                <span
                  className="download-progress"
                  style={
                    {
                      "--download-progress": `${downloadProgress}%`,
                    } as CSSProperties
                  }
                >
                  <span>{downloadTask.dependencies.length}</span>
                </span>
              ) : downloadTask.state === "failed" || downloadTask.canceled ? (
                <Icon name="i-cross" />
              ) : (
                <Icon name="i-tick" />
              )
            ) : (
              <Icon name="download" />
            )}
          </Button>

          {props.mod.detail && (
            <Button
              title={_i18n.t("查看详情")}
              aria-label={_i18n.t("查看详情")}
              onClick={(event) => {
                event.stopPropagation();
                openDetail();
              }}
            >
              <Icon name="opts-h" />
            </Button>
          )}
        </div>

        <div className="info">
          <div className="name" title={mod.name}>
            {mod.name}
          </div>
          <div className="author" title={mod.author}>
            {mod.author}
          </div>
          {mod.stats ? (
            <div className="mod-stats">
              <span>
                <Icon name="heart" />
                {processLargeNum(mod.stats.likes)}
              </span>
              <span>
                <Icon name="eye" />
                {processLargeNum(mod.stats.views)}
              </span>
              <span>
                <Icon name="download" />
                {processLargeNum(mod.stats.downloads)}
              </span>
              {mod.dates && (
                <Fragment>
                  <span className="mod-date-stat" title={_i18n.t("发布")}>
                    <Icon name="calendar" />
                    <time>{formatShortDate(mod.dates.published)}</time>
                  </span>
                  <span className="mod-date-stat" title={_i18n.t("更新")}>
                    <Icon name="clock" />
                    <time>{formatShortDate(mod.dates.updated)}</time>
                  </span>
                </Fragment>
              )}
            </div>
          ) : (
            <div className="other">{mod.other}</div>
          )}
        </div>
      </div>
    );
  },
);
export const ModList = (props: {
  mods: Content[];
  onLoadMore?: () => Promise<void> | void;
  haveMore?: boolean;
  modFolder: string;
  loading?: boolean;
  viewMode?: "grid" | "list";
}) => {
  const storeInstalledMods = useAppStore((state) => state.installedMods);
  const [fetchedInstalledMods, setFetchedInstalledMods] = useState<
    InstalledModSummary[] | null
  >(null);
  const installedMods: InstalledModSummary[] =
    fetchedInstalledMods ?? storeInstalledMods;
  const [listWidth, setListWidth] = useState(0);
  const [scrollbarWidth, setScrollbarWidth] = useState(0);
  const refList = useRef<HTMLDivElement>(null);
  const loadMoreLocked = useRef(false);

  useEffect(() => {
    let active = true;
    rpc.invoke("get_installed_mods", { modsFolderPath: props.modFolder }).then((data: string) => {
      if (active) setFetchedInstalledMods(JSON.parse(data));
    });
    return () => {
      active = false;
    };
  }, [props.modFolder]);

  const installedModIDs = useMemo(
    () => new Set(installedMods.map((item) => item.game_banana_id.toString())),
    [installedMods],
  );
  const installedModVersions = useMemo(() => {
    const versions = new Map<string, Set<string>>();
    for (const item of installedMods) {
      const name = item.name.toLocaleLowerCase();
      const current = versions.get(name) ?? new Set<string>();
      current.add(item.version);
      versions.set(name, current);
    }
    return versions;
  }, [installedMods]);

  useLayoutEffect(() => {
    const element = refList.current;
    if (!element) return;

    const updateWidth = () => {
      setListWidth(element.clientWidth);
      setScrollbarWidth(element.offsetWidth - element.clientWidth);
    };
    updateWidth();
    const observer = new ResizeObserver(updateWidth);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const viewMode = props.viewMode ?? "grid";
  const hasSwitchedViewRef = useRef(false);
  const prevViewModeRef = useRef(viewMode);
  if (prevViewModeRef.current !== viewMode) {
    prevViewModeRef.current = viewMode;
    hasSwitchedViewRef.current = true;
  }
  const loadingSpinner = useAnimatedPresence(Boolean(props.loading), 140);
  const gridRightPadding = Math.max(0, GRID_PADDING - scrollbarWidth);
  const columnCount = useMemo(() => {
    if (viewMode === "list") return 1;
    const measuredWidth =
      listWidth ||
      (typeof window !== "undefined"
        ? Math.max(320, window.innerWidth - 100)
        : 900);
    const available = Math.max(0, measuredWidth - GRID_PADDING * 2);
    return Math.max(
      1,
      Math.floor((available + GRID_GAP) / (CARD_MIN_WIDTH + GRID_GAP)),
    );
  }, [listWidth, viewMode]);

  const rowCount = Math.ceil(props.mods.length / columnCount);
  const rowHeight = viewMode === "list" ? LIST_CARD_HEIGHT : CARD_HEIGHT;
  const rowGap = viewMode === "list" ? 0 : GRID_GAP;
  const rowVirtualizer = useVirtualizer({
    count: rowCount,
    getScrollElement: () => refList.current,
    estimateSize: () => rowHeight + rowGap,
    overscan: 2,
    initialRect: {
      width: typeof window !== "undefined" ? window.innerWidth : 900,
      height: typeof window !== "undefined" ? window.innerHeight : 800,
    },
  });
  const virtualRows = rowVirtualizer.getVirtualItems();

  const [activeIndex, setActiveIndex] = useState(0);
  const activeIndexRef = useRef(0);
  const pendingFocusRef = useRef(false);

  useEffect(() => {
    if (activeIndex < props.mods.length) return;
    activeIndexRef.current = 0;
    setActiveIndex(0);
  }, [activeIndex, props.mods.length]);

  const focusCard = useCallback((index: number) => {
    const element = refList.current?.querySelector<HTMLElement>(
      `[data-nav-index="${index}"]`,
    );
    if (!element) return false;
    element.focus({ preventScroll: true });
    return true;
  }, []);

  const activateIndex = useCallback(
    (index: number) => {
      const next = Math.max(0, Math.min(props.mods.length - 1, index));
      activeIndexRef.current = next;
      setActiveIndex(next);
      pendingFocusRef.current = true;
      // 虚拟列表里目标行可能还没渲染，先滚过去，渲染出来再补焦点
      rowVirtualizer.scrollToIndex(Math.floor(next / columnCount));
    },
    [columnCount, props.mods.length, rowVirtualizer],
  );

  useLayoutEffect(() => {
    if (!pendingFocusRef.current) return;
    if (focusCard(activeIndex)) pendingFocusRef.current = false;
  });

  const trackFocus = useCallback((index: number) => {
    if (activeIndexRef.current === index) return;
    activeIndexRef.current = index;
    setActiveIndex(index);
  }, []);

  const handleNavigate = useCallback(
    (index: number, key: string) => {
      const step = columnCount;
      const rowStart = Math.floor(index / step) * step;
      const rowEnd = Math.min(props.mods.length - 1, rowStart + step - 1);
      if (key === "Home") return activateIndex(0);
      if (key === "End") return activateIndex(props.mods.length - 1);
      if (key === "ArrowUp") return activateIndex(index - step);
      if (key === "ArrowDown") return activateIndex(index + step);
      if (key === "ArrowLeft")
        return activateIndex(index === rowStart ? rowEnd : index - 1);
      if (key === "ArrowRight")
        return activateIndex(index === rowEnd ? rowStart : index + 1);
    },
    [activateIndex, columnCount, props.mods.length],
  );

  useEffect(() => {
    const lastRow = virtualRows.at(-1);
    if (
      !lastRow ||
      !props.haveMore ||
      props.loading ||
      loadMoreLocked.current ||
      lastRow.index < rowCount - 2
    )
      return;

    loadMoreLocked.current = true;
    Promise.resolve(props.onLoadMore?.()).finally(() => {
      loadMoreLocked.current = false;
    });
  }, [props.haveMore, props.loading, props.onLoadMore, rowCount, virtualRows]);

  const firstModId = props.mods[0]?.id;
  useEffect(() => {
    rowVirtualizer.scrollToOffset(0);
  }, [firstModId]);

  useEffect(() => {
    rowVirtualizer.measure();
    rowVirtualizer.scrollToOffset(0);
  }, [rowGap, rowHeight, viewMode]);

  const formatSize = (size: number) => {
    const i = size === 0 ? 0 : Math.floor(Math.log(size) / Math.log(1024));
    const sizes = ["B", "KB", "MB", "GB", "TB", "PB", "EB", "ZB", "YB"];
    return `${(size / Math.pow(1024, i)).toFixed(2)} ${sizes[i]}`;
  };

  const createModInfo = useCallback(
    (mod2: Content) => {
      const localSubmission = mod2 as Partial<LocalSubmission>;
      const fileLookupByUrl = new Map(
        (mod2.files ?? []).map((file) => [file.url, file]),
      );
      const mod = {
        name: mod2.name,
        subtitle: mod2.subtitle,
        downloadKey: String(mod2.gameBananaId ?? mod2.id ?? mod2.name),
        downloadUrl: () =>
          pickDownloadFiles(mod2).map((file) => {
            const rawFile = fileLookupByUrl.get(file.url);
            return {
              id: file.id,
              name: file.name,
              description: rawFile?.description,
              downloads: rawFile?.downloads,
              mods: file.mods.map((m) => ({
                name: m.name,
                version: m.version,
              })),
              size: formatSize(file.size),
              url: file.url,
              isPrimary: file.isPrimary,
              isInstalled:
                file.mods.length > 0 &&
                file.mods.every((fileMod) =>
                  installedModVersions
                    .get(fileMod.name.toLocaleLowerCase())
                    ?.has(fileMod.version),
                ),
            };
          }),
        previewUrl: mod2?.screenshots?.[0]?.url ?? celemodIcon,
        author: mod2.submitter,
        isInstalled:
          installedModIDs?.has(mod2.gameBananaId?.toString()) ?? false,
        other: `${mod2.likes} · ${processLargeNum(
          mod2.views,
        )} · ${processLargeNum(mod2.downloads)}`,
        category: getCategoryLabel(mod2.categoryName),
        subCategory: mod2.subCategoryName,
        stats: {
          likes: mod2.likes,
          views: mod2.views,
          downloads: mod2.downloads,
          sizeBytes: localSubmission.catalogSize,
        },
        dates: {
          published: mod2.createTime,
          updated: mod2.latestUpdateAddedTime ?? mod2.updateTime,
        },
        cloudLookup: {
          submissionId: mod2.id,
          gameBananaId: mod2.gameBananaId,
          searchName: mod2.name,
        },
        detail: () =>
          Promise.resolve({
            description: mod2.description,
            subtitle: mod2.subtitle,
            credits: mod2.credits,
            authors: mod2.credits
              .map((v) => v.authors.map((v) => v.name))
              .flat(),
            screenshots: mod2.screenshots.map((shot) => ({
              id: shot.id,
              url: shot.url,
              caption: shot.caption,
            })),
            images: mod2.screenshots.map((v) => v.url),
            files: mod2.files.map((v) => ({
              name: v.description,
              downloadUrl: v.url,
            })),
            lastUpdate: mod2.latestUpdateAddedTime ?? mod2.updateTime,
            submissionId: mod2.id,
            externalUrl: mod2.pageUrl,
            gameBananaId: mod2.gameBananaId,
            subCategory: mod2.subCategoryName,
            catalogSize: localSubmission.catalogSize,
          }),
      };
      return mod;
    },
    [installedModIDs, installedModVersions],
  );

  return (
    <div className={`mod-list-shell view-${viewMode} ui-fade-enter`}>
      <div className="mod-list" ref={refList}>
        <div
          key={viewMode}
          className={`mod-virtual-canvas${
            hasSwitchedViewRef.current ? " ui-fade-enter" : ""
          }`}
          style={{ height: rowVirtualizer.getTotalSize() + GRID_PADDING * 2 }}
        >
          {virtualRows.map((virtualRow) => {
            const startIndex = virtualRow.index * columnCount;
            const rowMods = props.mods.slice(
              startIndex,
              startIndex + columnCount,
            );

            return (
              <div
                className="mod-grid-row"
                key={virtualRow.key}
                style={{
                  height: rowHeight,
                  gridTemplateColumns: `repeat(${columnCount}, minmax(0, 1fr))`,
                  paddingRight: gridRightPadding,
                  transform: `translateY(${virtualRow.start + GRID_PADDING}px)`,
                }}
              >
                {rowMods.map((mod2, column) => {
                  const mod = createModInfo(mod2);
                  const index = startIndex + column;
                  return (
                    <Mod
                      key={`${mod2.gameBananaId ?? mod2.id}-${mod2.name}`}
                      mod={mod}
                      modFolder={props.modFolder}
                      isInstalled={mod.isInstalled}
                      navIndex={index}
                      activeNavIndex={activeIndex}
                      onNavigate={handleNavigate}
                      onFocusIndex={trackFocus}
                    />
                  );
                })}
              </div>
            );
          })}
        </div>
      </div>

      {loadingSpinner.mounted && (
        <div
          className={`mod-list-loading ${
            loadingSpinner.closing ? "is-closing" : "ui-pop-enter"
          }`}
          aria-label={_i18n.t("加载中")}
        >
          <ProgressIndicator infinite size={26} lineWidth={3} />
        </div>
      )}
    </div>
  );
};
