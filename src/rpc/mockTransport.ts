import type { ModBlacklistProfile } from "../ipc/blacklist";
import type {
  DialogOpenOptions,
  DialogSaveOptions,
  DragDropEventPayload,
  ResizeDirection,
  RpcCommandName,
  RpcCommandParams,
  RpcCommandResult,
  RpcEventMap,
  RpcEventName,
  RpcStreamCallback,
  RpcStreamCommandName,
  RpcStreamCommandParams,
  RpcTransport,
} from "./types";

const MOCK_GAME_PATH = "C:/SteamLibrary/steamapps/common/Celeste";
const MOCK_LOENN_ROOT = "C:/Users/Madeline/.celemod/loenn";

interface MockModRecord {
  game_banana_id: number;
  name: string;
  deps: Array<{ name: string; version: string; optional: boolean }>;
  version: string;
  file: string;
  size: number;
  modified_at: number;
  is_directory: boolean;
}

const createInitialInstalledMods = (): MockModRecord[] => {
  const now = Date.now();
  return [
    {
      game_banana_id: 424541,
      name: "StrawberryJam2021",
      deps: [
        { name: "EverestCore", version: "1.5577.0", optional: false },
        { name: "CollabUtils2", version: "1.10.9", optional: false },
        { name: "FrostHelper", version: "1.64.0", optional: false },
        { name: "ExtendedVariantMode", version: "0.43.0", optional: false },
      ],
      version: "1.0.15",
      file: "StrawberryJam2021.zip",
      size: 624_951_296,
      modified_at: now - 86_400_000 * 12,
      is_directory: false,
    },
    {
      game_banana_id: 150813,
      name: "SpringCollab2020",
      deps: [
        { name: "EverestCore", version: "1.4673.0", optional: false },
        { name: "CollabUtils2", version: "1.10.0", optional: false },
      ],
      version: "1.5.4",
      file: "SpringCollab2020.zip",
      size: 281_018_368,
      modified_at: now - 86_400_000 * 30,
      is_directory: false,
    },
    {
      game_banana_id: 150453,
      name: "Glyph",
      deps: [
        { name: "EverestCore", version: "1.4000.0", optional: false },
        { name: "FrostHelper", version: "1.50.0", optional: false },
      ],
      version: "2.3.3",
      file: "Glyph.zip",
      size: 48_234_496,
      modified_at: now - 86_400_000 * 18,
      is_directory: false,
    },
    {
      game_banana_id: 150912,
      name: "CollabUtils2",
      deps: [{ name: "EverestCore", version: "1.4673.0", optional: false }],
      version: "1.10.12",
      file: "CollabUtils2.zip",
      size: 4_128_768,
      modified_at: now - 86_400_000 * 6,
      is_directory: false,
    },
    {
      game_banana_id: 150888,
      name: "FrostHelper",
      deps: [{ name: "EverestCore", version: "1.5577.0", optional: false }],
      version: "1.65.0",
      file: "FrostHelper.zip",
      size: 6_815_744,
      modified_at: now - 86_400_000 * 15,
      is_directory: false,
    },
    {
      game_banana_id: 53650,
      name: "ExtendedVariantMode",
      deps: [{ name: "EverestCore", version: "1.4673.0", optional: false }],
      version: "0.45.2",
      file: "ExtendedVariantMode.zip",
      size: 2_949_120,
      modified_at: now - 86_400_000 * 8,
      is_directory: false,
    },
    {
      game_banana_id: 150603,
      name: "SpeedrunTool",
      deps: [{ name: "EverestCore", version: "1.4673.0", optional: false }],
      version: "3.24.0",
      file: "SpeedrunTool.zip",
      size: 2_310_144,
      modified_at: now - 86_400_000 * 21,
      is_directory: false,
    },
    {
      game_banana_id: 150589,
      name: "CelesteTAS",
      deps: [{ name: "EverestCore", version: "1.4673.0", optional: false }],
      version: "3.42.1",
      file: "CelesteTAS.zip",
      size: 3_670_016,
      modified_at: now - 86_400_000 * 4,
      is_directory: false,
    },
    {
      game_banana_id: 511100,
      name: "MiaoNet",
      deps: [{ name: "EverestCore", version: "1.5577.0", optional: false }],
      version: "1.2.4",
      file: "MiaoNet.zip",
      size: 5_242_880,
      modified_at: now - 86_400_000 * 3,
      is_directory: false,
    },
    {
      game_banana_id: 344012,
      name: "Hyperline",
      deps: [{ name: "EverestCore", version: "1.4000.0", optional: false }],
      version: "0.3.1",
      file: "Hyperline.zip",
      size: 1_572_864,
      modified_at: now - 86_400_000 * 25,
      is_directory: false,
    },
  ];
};

const createMockCatalog = () => {
  const entries = [
    {
      id: "sj-2021",
      name: "StrawberryJam2021",
      title: "Strawberry Jam Collab",
      submitter: "Strawberry Jam Collab Team",
      category: "Maps",
      version: "1.0.15",
      fileId: 1001001,
      subId: 424541,
      downloads: 482_120,
      size: 624_951_296,
      updated: "2026-08-14T10:00:00.000Z",
      created: "2023-02-17T18:00:00.000Z",
      hash: "sj2021hash01",
    },
    {
      id: "sc-2020",
      name: "SpringCollab2020",
      title: "The 2020 Celeste Spring Community Collab",
      submitter: "Spring Collab 2020 Team",
      category: "Maps",
      version: "1.5.4",
      fileId: 1001002,
      subId: 150813,
      downloads: 745_300,
      size: 281_018_368,
      updated: "2026-05-02T09:15:00.000Z",
      created: "2020-09-10T14:00:00.000Z",
      hash: "sc2020hash01",
    },
    {
      id: "glyph",
      name: "Glyph",
      title: "Glyph",
      submitter: "marshall h",
      category: "Maps",
      version: "2.3.3",
      fileId: 1001003,
      subId: 150453,
      downloads: 421_800,
      size: 48_234_496,
      updated: "2024-07-30T12:00:00.000Z",
      created: "2020-05-02T12:00:00.000Z",
      hash: "glyphhash01",
    },
    {
      id: "d-sides",
      name: "MonikaDSides",
      title: "Monika's D-Sides",
      submitter: "Monika523",
      category: "Maps",
      version: "1.9.10",
      fileId: 1001004,
      subId: 150759,
      downloads: 639_400,
      size: 39_845_888,
      updated: "2026-06-06T08:00:00.000Z",
      created: "2018-11-23T08:00:00.000Z",
      hash: "dsideshash01",
    },
    {
      id: "frost-helper",
      name: "FrostHelper",
      title: "Frost Helper",
      submitter: "JaThePlayer",
      category: "Helpers",
      version: "1.67.2",
      fileId: 1001005,
      subId: 150888,
      downloads: 912_400,
      size: 7_012_352,
      updated: "2026-11-18T11:30:00.000Z",
      created: "2020-03-11T10:00:00.000Z",
      hash: "frosthelpernew",
    },
    {
      id: "speedrun-tool",
      name: "SpeedrunTool",
      title: "Speedrun Tool",
      submitter: "DemoJameson",
      category: "Other/Misc",
      version: "3.26.1",
      fileId: 1001006,
      subId: 150603,
      downloads: 865_100,
      size: 2_457_600,
      updated: "2026-11-21T16:40:00.000Z",
      created: "2019-10-12T10:00:00.000Z",
      hash: "speedruntoolnew",
    },
    {
      id: "collab-utils-2",
      name: "CollabUtils2",
      title: "Collab Utils 2",
      submitter: "maddie480",
      category: "Helpers",
      version: "1.10.12",
      fileId: 1001007,
      subId: 150912,
      downloads: 820_500,
      size: 4_128_768,
      updated: "2026-09-01T14:20:00.000Z",
      created: "2020-08-01T10:00:00.000Z",
      hash: "collabutils2hash",
    },
    {
      id: "extended-variant",
      name: "ExtendedVariantMode",
      title: "Extended Variant Mode",
      submitter: "maddie480",
      category: "Mechanics",
      version: "0.45.2",
      fileId: 1001008,
      subId: 53650,
      downloads: 790_100,
      size: 2_949_120,
      updated: "2026-10-12T08:00:00.000Z",
      created: "2019-06-15T10:00:00.000Z",
      hash: "extvarhash",
    },
    {
      id: "celeste-tas",
      name: "CelesteTAS",
      title: "CelesteTAS-EverestInterop",
      submitter: "DemoJameson",
      category: "Other/Misc",
      version: "3.42.1",
      fileId: 1001009,
      subId: 150589,
      downloads: 512_900,
      size: 3_670_016,
      updated: "2026-11-10T10:00:00.000Z",
      created: "2019-08-19T10:00:00.000Z",
      hash: "tashash",
    },
    {
      id: "miaonet",
      name: "MiaoNet",
      title: "MiaoNet+",
      submitter: "MiaoNet Team",
      category: "Mechanics",
      version: "1.2.4",
      fileId: 1001010,
      subId: 511100,
      downloads: 185_300,
      size: 5_242_880,
      updated: "2026-11-22T09:00:00.000Z",
      created: "2024-06-01T09:00:00.000Z",
      hash: "miaonethash",
    },
    {
      id: "hyperline",
      name: "Hyperline",
      title: "Hyperline",
      submitter: "Kailo",
      category: "Skins",
      version: "0.3.1",
      fileId: 1001011,
      subId: 344012,
      downloads: 294_000,
      size: 1_572_864,
      updated: "2025-12-04T09:00:00.000Z",
      created: "2021-11-02T09:00:00.000Z",
      hash: "hyperlinehash",
    },
    {
      id: "niko-oneshot",
      name: "NikoOneshotSkin",
      title: "Niko - Oneshot",
      submitter: "Sunset",
      category: "Skins",
      version: "1.4.0",
      fileId: 1001012,
      subId: 345120,
      downloads: 215_400,
      size: 1_120_256,
      updated: "2025-10-18T09:00:00.000Z",
      created: "2021-07-12T09:00:00.000Z",
      hash: "nikohash",
    },
  ];

  return entries.map((item) => ({
    id: item.id,
    createTime: item.created,
    updateTime: item.updated,
    deleteTime: null,
    name: item.name,
    version: item.version,
    xxHash: [item.hash],
    submissionFile: {
      id: `file-${item.id}`,
      createTime: item.created,
      updateTime: item.updated,
      deleteTime: null,
      url: `https://gamebanana.com/dl/${item.fileId}`,
      description: `${item.title} ${item.version}`,
      downloads: item.downloads,
      size: item.size,
      gameBananaId: item.fileId,
      submission: {
        id: `sub-${item.id}`,
        createTime: item.created,
        updateTime: item.updated,
        deleteTime: null,
        name: item.title,
        submissionType: "Mod",
        submitter: item.submitter,
        pageUrl: `https://gamebanana.com/mods/${item.subId}`,
        gameBananaSection: "Mod",
        gameBananaId: item.subId,
        categoryId: 1,
        categoryName: item.category,
        subCategoryId: null,
        subCategoryName: null,
        latestUpdateAddedTime: item.updated,
      },
    },
  }));
};

const createMockKeyBindings = () => ({
  gameRunning: false,
  entries: [
    {
      source: "Celeste",
      sourceKind: "game",
      actionPath: "/Jump",
      action: "Jump",
      label: "跳跃",
      description: "Jump / Confirm",
      format: "vanilla",
      enabled: true,
      installed: true,
      keyboard: [["C"], ["Space"]],
      controller: [["A"]],
      mouse: [],
    },
    {
      source: "Celeste",
      sourceKind: "game",
      actionPath: "/Dash",
      action: "Dash",
      label: "冲刺",
      description: "Dash",
      format: "vanilla",
      enabled: true,
      installed: true,
      keyboard: [["X"]],
      controller: [["X"], ["B"]],
      mouse: [],
    },
    {
      source: "Celeste",
      sourceKind: "game",
      actionPath: "/Grab",
      action: "Grab",
      label: "攀爬",
      description: "Grab / Hold",
      format: "vanilla",
      enabled: true,
      installed: true,
      keyboard: [["Z"], ["LeftShift"]],
      controller: [["LeftTrigger"], ["RightTrigger"]],
      mouse: [],
    },
    {
      source: "Celeste",
      sourceKind: "game",
      actionPath: "/DemoDash",
      action: "DemoDash",
      label: "下蹲冲刺",
      description: "Crouch Dash",
      format: "vanilla",
      enabled: true,
      installed: true,
      keyboard: [["V"]],
      controller: [["LeftShoulder"]],
      mouse: [],
    },
    {
      source: "Celeste",
      sourceKind: "game",
      actionPath: "/Confirm",
      action: "Confirm",
      label: "确认",
      format: "vanilla",
      enabled: true,
      installed: true,
      keyboard: [["C"], ["Enter"]],
      controller: [["A"]],
      mouse: [],
    },
    {
      source: "Celeste",
      sourceKind: "game",
      actionPath: "/Cancel",
      action: "Cancel",
      label: "取消",
      format: "vanilla",
      enabled: true,
      installed: true,
      keyboard: [["X"], ["Back"]],
      controller: [["B"]],
      mouse: [],
    },
    {
      source: "Everest",
      sourceKind: "everest",
      actionPath: "Everest/ToggleDebugConsole",
      action: "ToggleDebugConsole",
      label: "调试控制台",
      description: "Toggle Everest debug console",
      format: "standard",
      enabled: true,
      installed: true,
      keyboard: [["OemTilde"]],
      controller: [],
      mouse: [],
    },
    {
      source: "SpeedrunTool",
      sourceKind: "mod",
      actionPath: "SpeedrunTool/SaveState",
      action: "SaveState",
      label: "即时存档 (SL)",
      description: "Save current room state",
      format: "standard",
      enabled: true,
      installed: true,
      keyboard: [["F7"]],
      controller: [],
      mouse: [],
    },
    {
      source: "SpeedrunTool",
      sourceKind: "mod",
      actionPath: "SpeedrunTool/LoadState",
      action: "LoadState",
      label: "读取存档 (SL)",
      description: "Load saved room state",
      format: "standard",
      enabled: true,
      installed: true,
      keyboard: [["F8"]],
      controller: [],
      mouse: [],
    },
    {
      source: "CelesteTAS",
      sourceKind: "mod",
      actionPath: "CelesteTAS/StartStop",
      action: "StartStop",
      label: "开始 / 停止 TAS",
      description: "Toggle TAS playback",
      format: "standard",
      enabled: true,
      installed: true,
      keyboard: [["RightControl"]],
      controller: [],
      mouse: [],
    },
  ],
});

const createMockMiaoNetSettings = () => ({
  connectOnGameStart: true,
  showAvatar: true,
  showOwnName: true,
  playerLight: true,
  playerInteractions: true,
  enableEmoteWheel: true,
  playerPresenceMessages: true,
  playerOpacity: 0.9,
  playerNameOpacity: 0.95,
  offScreenPlayerNameOpacity: 0.65,
  selfNameOpacity: 0.85,
  distanceBasedOpacity: true,
  minPlayerOpacityMultiplier: 0.35,
  emoteOpacity: 0.95,
  emotes: [
    "i:collectables/heartgem/0/spin",
    "i:collectables/strawberry",
    "Hi!",
    "GG!",
  ],
  defaultEmotes: [
    "i:collectables/heartgem/0/spin",
    "i:collectables/strawberry",
    "Hi!",
    "GG!",
  ],
});

const asyncTick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
const waitMs = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

const jsonResponse = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });

export interface MockRpcController {
  emit<K extends RpcEventName>(event: K, payload: RpcEventMap[K]): void;
  setSystemAccentColor(hex: string | null): void;
}

export interface MockRpcTransportOptions {
  systemAccentColor?: string | null;
  platform?: string;
  version?: string;
  hash?: string;
}

declare global {
  interface Window {
    __CELEMOD_MOCK__?: MockRpcController;
  }
}

/**
 * Stateful, strictly asynchronous in-memory RPC transport for browser previews
 * (`pnpm dev` opened directly in a browser) and automated Vitest suites.
 */
export function createMockRpcTransport(
  options: MockRpcTransportOptions = {},
): RpcTransport & { controller: MockRpcController } {
  let installedMods = createInitialInstalledMods();
  const catalog = createMockCatalog();
  let profiles: ModBlacklistProfile[] = [
    {
      name: "Default",
      enabled_mods: [
        "StrawberryJam2021",
        "CollabUtils2",
        "FrostHelper",
        "ExtendedVariantMode",
        "SpeedrunTool",
        "CelesteTAS",
        "MiaoNet",
        "Hyperline",
      ],
      disabled_files: [],
      auto_deps: true,
    },
    {
      name: "Spring Collab",
      enabled_mods: ["SpringCollab2020", "CollabUtils2", "SpeedrunTool"],
      disabled_files: [],
      auto_deps: true,
    },
    {
      name: "Clean Practice",
      enabled_mods: ["SpeedrunTool", "CelesteTAS"],
      disabled_files: [],
      auto_deps: true,
    },
  ];
  let currentProfiles = ["Default"];
  let modOptionsOrder: string[] = [];
  let directProfile: ModBlacklistProfile = {
    name: "blacklist.txt",
    enabled_mods: installedMods.map((mod) => mod.name),
    disabled_files: [],
  };
  let catalogOffline = false;
  let everestVersion = "5645";
  let everestIsUltra = false;
  let miaoNetAuthenticated = true;
  let miaoNetSettings = createMockMiaoNetSettings();
  let keyBindings = createMockKeyBindings();
  let loennState = {
    installed: true,
    version: "1.0.8",
    edition: "ultra",
    path: MOCK_LOENN_ROOT,
  };
  let systemAccentColor: string | null =
    options.systemAccentColor !== undefined
      ? options.systemAccentColor
      : "#60cdff";

  const listeners = new Map<RpcEventName, Set<(payload: any) => void>>();
  const downloadCanceled = new Set<string>();
  const downloadPaused = new Set<string>();

  const emit = <K extends RpcEventName>(event: K, payload: RpcEventMap[K]) => {
    const handlers = listeners.get(event);
    if (!handlers) return;
    for (const handler of handlers) {
      queueMicrotask(() => handler(payload));
    }
  };

  const controller: MockRpcController = {
    emit,
    setSystemAccentColor(hex: string | null) {
      systemAccentColor = hex;
      emit("celemod://system-accent-changed", hex);
    },
  };

  if (typeof window !== "undefined") {
    window.__CELEMOD_MOCK__ = controller;
  }

  const findProfile = (name: string) =>
    profiles.find((p) => p.name.toLowerCase() === name.toLowerCase());

  const invokeHandler = async <K extends RpcCommandName>(
    command: K,
    rawParams?: RpcCommandParams<K>,
  ): Promise<RpcCommandResult<K>> => {
    await asyncTick();
    const params = (rawParams ?? {}) as Record<string, any>;

    switch (command) {
      case "celemod_version":
        return (options.version ?? "1.4.0-dev") as RpcCommandResult<K>;
      case "celemod_hash":
        return (options.hash ?? "mockdev0") as RpcCommandResult<K>;
      case "runtime_platform":
        return (options.platform ?? "windows") as RpcCommandResult<K>;
      case "get_database_path":
        return "C:/Users/Madeline/.celemod/cele-mod.db" as RpcCommandResult<K>;
      case "take_pending_deep_links":
        return [] as unknown as RpcCommandResult<K>;
      case "open_url":
        if (typeof window !== "undefined" && /^https?:\/\//i.test(params.url)) {
          window.open(params.url, "_blank", "noopener,noreferrer");
        }
        return undefined as RpcCommandResult<K>;
      case "write_text_file":
      case "show_log_window":
      case "write_frontend_log":
      case "enable_window_controls":
      case "show_main_window":
      case "set_webview_background_color":
      case "set_window_controls_overlay_visible":
      case "set_window_vibrancy":
      case "start_game":
      case "start_game_directly":
      case "restart_game_with_loader":
      case "reveal_crash_report":
      case "remove_new_keyboard_input":
      case "start_loenn":
        return undefined as RpcCommandResult<K>;

      case "get_system_accent_color":
        return systemAccentColor as RpcCommandResult<K>;

      case "get_celeste_dirs":
        return MOCK_GAME_PATH as RpcCommandResult<K>;
      case "verify_celeste_install":
        return Boolean(params.path) as RpcCommandResult<K>;
      case "normalize_game_path":
        return String(params.path ?? MOCK_GAME_PATH).replace(
          /\\/g,
          "/",
        ) as RpcCommandResult<K>;
      case "configure_mods_watcher":
        return String(params.gamePath ?? "") as RpcCommandResult<K>;
      case "check_everest_crash":
        return null as RpcCommandResult<K>;
      case "stop_game_for_restart":
        return 0 as RpcCommandResult<K>;
      case "has_new_keyboard_input_enabled":
        return false as RpcCommandResult<K>;

      case "get_everest_version":
        return [everestVersion, everestIsUltra] as RpcCommandResult<K>;

      case "get_installed_mod_ids":
        return installedMods
          .map((m) => String(m.game_banana_id))
          .join("\n") as RpcCommandResult<K>;
      case "get_installed_miaonet":
        return installedMods.some(
          (m) => m.name === "MiaoNet",
        ) as RpcCommandResult<K>;
      case "get_installed_mods":
        return JSON.stringify(installedMods) as RpcCommandResult<K>;
      case "get_invalid_zip_mod_files":
        return "[]" as RpcCommandResult<K>;
      case "get_mod_archive_hashes": {
        const hashes: Record<string, string> = {};
        for (const mod of installedMods) {
          const cat = catalog.find((c) => c.name === mod.name);
          hashes[mod.file] =
            mod.name === "FrostHelper"
              ? "oldfrosthash"
              : mod.name === "SpeedrunTool"
                ? "oldspeedrunhash"
                : (cat?.xxHash[0] ?? `${mod.name.toLowerCase()}hash`);
        }
        return JSON.stringify(hashes) as RpcCommandResult<K>;
      }
      case "get_mod_update": {
        const found = catalog.find(
          (c) => c.name.toLowerCase() === String(params.name).toLowerCase(),
        );
        if (!found) return "" as RpcCommandResult<K>;
        return JSON.stringify([
          String(found.submissionFile.gameBananaId ?? 0),
          found.version,
          found.submissionFile.url,
        ]) as RpcCommandResult<K>;
      }
      case "get_mod_latest_info": {
        const rows = catalog.map((c) => [
          c.name,
          c.version,
          String(c.submissionFile.gameBananaId ?? 0),
          c.submissionFile.url,
          c.xxHash,
        ]);
        return JSON.stringify(rows) as RpcCommandResult<K>;
      }
      case "rm_mod": {
        installedMods = installedMods.filter((m) => m.name !== params.modName);
        return undefined as RpcCommandResult<K>;
      }
      case "delete_mods": {
        const names: string[] = JSON.parse(params.modNames || "[]");
        const set = new Set(names.map((n) => n.toLowerCase()));
        installedMods = installedMods.filter(
          (m) => !set.has(m.name.toLowerCase()),
        );
        return "Success" as RpcCommandResult<K>;
      }
      case "delete_mod_files": {
        const files: string[] = JSON.parse(params.fileNames || "[]");
        const set = new Set(files.map((f) => f.toLowerCase()));
        installedMods = installedMods.filter(
          (m) => !set.has(m.file.toLowerCase()),
        );
        return "Success" as RpcCommandResult<K>;
      }
      case "set_catalog_offline":
        catalogOffline = Boolean(params.offline);
        return undefined as RpcCommandResult<K>;
      case "is_catalog_offline":
        return catalogOffline as RpcCommandResult<K>;
      case "is_mod_catalog_downloading":
        return false as RpcCommandResult<K>;
      case "is_using_cache":
        return true as RpcCommandResult<K>;
      case "configure_mod_cache":
        return undefined as RpcCommandResult<K>;
      case "get_mod_catalog":
        return JSON.stringify(catalog) as RpcCommandResult<K>;
      case "get_mod_cache_status":
        return {
          source: "WEGFan Mirror (Mock)",
          updatedAt: Date.now() - 180_000,
          count: catalog.length,
          path: "C:/Users/Madeline/.celemod/mod_cache.json",
        } as RpcCommandResult<K>;

      case "cancel_mod_download":
        downloadCanceled.add(String(params.name));
        return true as RpcCommandResult<K>;
      case "set_mod_download_paused":
        if (params.paused) downloadPaused.add(String(params.name));
        else downloadPaused.delete(String(params.name));
        return true as RpcCommandResult<K>;
      case "cleanup_mod_download_temp_files":
        return 0 as RpcCommandResult<K>;

      case "get_blacklist_profiles":
        return JSON.stringify(profiles) as RpcCommandResult<K>;
      case "get_blacklist_profile_count":
        return profiles.length as RpcCommandResult<K>;
      case "get_direct_blacklist_profile":
        return JSON.stringify(directProfile) as RpcCommandResult<K>;
      case "switch_direct_blacklist": {
        const files: string[] = JSON.parse(params.modFiles || "[]");
        const set = new Set(directProfile.enabled_mods);
        for (const file of files) {
          const mod = installedMods.find((m) => m.file === file);
          const name = mod?.name ?? file;
          if (params.enabled) set.add(name);
          else set.delete(name);
        }
        directProfile = { ...directProfile, enabled_mods: [...set] };
        return "Success" as RpcCommandResult<K>;
      }
      case "update_blacklist_mod_file":
        return "Success" as RpcCommandResult<K>;
      case "apply_mod_profiles": {
        const names: string[] = JSON.parse(params.profileNames || "[]");
        if (names.length > 0) currentProfiles = names;
        // The real backend rewrites blacklist.txt as a whitelist of the applied
        // profiles (+ always-on); mirror that so a later reload does not treat
        // a Mod switched off in a profile as one turned on outside CeleMod.
        const alwaysOn: string[] = JSON.parse(params.alwaysOnMods || "[]");
        const active = profiles.filter((p) => currentProfiles.includes(p.name));
        const enabled = new Set<string>([
          ...alwaysOn,
          ...active.flatMap((p) => p.enabled_mods),
        ]);
        const disabledFiles = new Set(
          active
            .flatMap((p) => p.disabled_files ?? [])
            .map((file) => file.toLowerCase()),
        );
        directProfile = {
          ...directProfile,
          enabled_mods: installedMods
            .filter(
              (mod) =>
                enabled.has(mod.name) &&
                !disabledFiles.has(mod.file.toLowerCase()),
            )
            .map((mod) => mod.name),
        };
        return "Success" as RpcCommandResult<K>;
      }
      case "get_active_profile_mods": {
        const alwaysOn: string[] = JSON.parse(params.alwaysOnMods || "[]");
        const enabled = new Set(alwaysOn);
        for (const name of currentProfiles) {
          const p = findProfile(name);
          if (p) p.enabled_mods.forEach((m) => enabled.add(m));
        }
        return JSON.stringify([...enabled]) as RpcCommandResult<K>;
      }
      case "switch_mod_profile_mods": {
        const target = findProfile(params.profileName);
        if (!target)
          return `Profile not found: ${params.profileName}` as RpcCommandResult<K>;
        const names: string[] = JSON.parse(params.modNames || "[]");
        const set = new Set(target.enabled_mods);
        for (const modName of names) {
          if (params.enabled) set.add(modName);
          else set.delete(modName);
        }
        target.enabled_mods = [...set];
        return "Success" as RpcCommandResult<K>;
      }
      case "resolve_duplicate_mod_files":
        return "Success" as RpcCommandResult<K>;
      case "get_current_profiles":
        return JSON.stringify(currentProfiles) as RpcCommandResult<K>;
      case "get_current_profile":
        return (currentProfiles[0] ?? "") as RpcCommandResult<K>;
      case "get_mod_options_order":
        return JSON.stringify(modOptionsOrder) as RpcCommandResult<K>;
      case "set_mod_options_order":
        modOptionsOrder = JSON.parse(params.order || "[]");
        return "Success" as RpcCommandResult<K>;
      case "get_olympus_presets":
        return "[]" as RpcCommandResult<K>;
      case "preview_olympus_profiles":
      case "preview_mod_profiles":
        return JSON.stringify({
          profiles: [],
          missing_mods: [],
          missing_files: [],
        }) as RpcCommandResult<K>;
      case "preview_mod_profiles_json": {
        const parsed = JSON.parse(params.contents || "{}");
        const list: ModBlacklistProfile[] = Array.isArray(parsed)
          ? parsed
          : parsed.name
            ? [parsed]
            : [];
        const installedSet = new Set(
          installedMods.map((m) => m.name.toLowerCase()),
        );
        const missing = [
          ...new Set(
            list
              .flatMap((p) => p.enabled_mods ?? [])
              .filter((name) => !installedSet.has(name.toLowerCase())),
          ),
        ];
        return JSON.stringify({
          profiles: list,
          missing_mods: missing,
          missing_files: [],
        }) as RpcCommandResult<K>;
      }
      case "commit_mod_profiles": {
        const incoming: ModBlacklistProfile[] = JSON.parse(
          params.profiles || "[]",
        );
        for (const item of incoming) {
          const existing = findProfile(item.name);
          if (existing) existing.enabled_mods = [...item.enabled_mods];
          else profiles.push(item);
        }
        return JSON.stringify({
          profiles: incoming,
          missing_mods: [],
          missing_files: [],
        }) as RpcCommandResult<K>;
      }
      case "export_mod_profile":
      case "expand_mod_profile_dependencies":
        return "Success" as RpcCommandResult<K>;
      case "new_mod_blacklist_profile": {
        const name = String(params.profileName ?? "").trim();
        if (!name) return "Invalid profile name" as RpcCommandResult<K>;
        if (findProfile(name))
          return "Profile already exists" as RpcCommandResult<K>;
        profiles.push({
          name,
          enabled_mods: [],
          disabled_files: [],
          auto_deps: true,
        });
        return "Success" as RpcCommandResult<K>;
      }
      case "rename_mod_blacklist_profile": {
        const target = findProfile(params.oldName);
        if (!target) return "Profile not found" as RpcCommandResult<K>;
        target.name = params.newName;
        currentProfiles = currentProfiles.map((n) =>
          n === params.oldName ? params.newName : n,
        );
        return "Success" as RpcCommandResult<K>;
      }
      case "remove_mod_blacklist_profile": {
        profiles = profiles.filter((p) => p.name !== params.profileName);
        currentProfiles = currentProfiles.filter(
          (n) => n !== params.profileName,
        );
        if (currentProfiles.length === 0 && profiles[0]) {
          currentProfiles = [profiles[0].name];
        }
        return "Success" as RpcCommandResult<K>;
      }

      case "get_loenn_state":
        return { ...loennState } as RpcCommandResult<K>;

      case "get_miaonet_local_state":
        return {
          installed: installedMods.some((m) => m.name === "MiaoNet"),
          authenticated: miaoNetAuthenticated,
          lastName: miaoNetAuthenticated ? "Madeline" : null,
          authorization: null,
        } as RpcCommandResult<K>;
      case "get_miaonet_settings":
        return {
          ...miaoNetSettings,
          emotes: [...miaoNetSettings.emotes],
          defaultEmotes: [...miaoNetSettings.defaultEmotes],
        } as RpcCommandResult<K>;
      case "save_miaonet_settings":
        miaoNetSettings = {
          ...miaoNetSettings,
          ...params.settings,
          emotes: [...(params.settings?.emotes ?? miaoNetSettings.emotes)],
        };
        return {
          ...miaoNetSettings,
          emotes: [...miaoNetSettings.emotes],
          defaultEmotes: [...miaoNetSettings.defaultEmotes],
        } as RpcCommandResult<K>;
      case "get_miaonet_atlas_catalog":
        return [
          {
            category: "i",
            name: "collectables/strawberry",
            previewName: "collectables/strawberry",
            frames: ["collectables/strawberry"],
          },
          {
            category: "i",
            name: "collectables/heartgem/0/spin",
            previewName: "collectables/heartgem/0/spin",
            frames: ["collectables/heartgem/0/spin"],
          },
        ] as RpcCommandResult<K>;
      case "get_miaonet_atlas_previews":
      case "get_miaonet_emote_previews":
        return [] as RpcCommandResult<K>;
      case "logout_miaonet":
        miaoNetAuthenticated = false;
        return undefined as RpcCommandResult<K>;

      case "get_key_bindings":
        return structuredClone(keyBindings) as RpcCommandResult<K>;
      case "update_key_binding": {
        const req = params.request;
        keyBindings = {
          ...keyBindings,
          entries: keyBindings.entries.map((entry) =>
            entry.source === req.source &&
            entry.actionPath === req.actionPath &&
            entry.format === req.format
              ? {
                  ...entry,
                  keyboard: req.keyboard,
                  controller: req.controller,
                  mouse: req.mouse,
                }
              : entry,
          ),
        };
        return undefined as RpcCommandResult<K>;
      }
      case "save_touch_buttons":
        return undefined as RpcCommandResult<K>;

      case "android_steam":
        return {
          ok: true,
          loggedIn: false,
          hasSavedPassword: false,
          stage: "idle",
        } as RpcCommandResult<K>;
      case "android_runtime_settings":
        return {
          joystick: params.joystick ?? false,
          gameRumble: params.gameRumble ?? false,
        } as RpcCommandResult<K>;
      case "android_read_log":
        return {
          source: params.source,
          content: "[mock] Android log preview\n",
          exists: true,
        } as RpcCommandResult<K>;
      case "android_pick_package":
      case "android_pick_game_dir":
        return null as RpcCommandResult<K>;
    }
  };

  const streamHandler = async <K extends RpcStreamCommandName>(
    command: K,
    rawParams: RpcStreamCommandParams<K>,
    onEvent: RpcStreamCallback,
  ): Promise<void> => {
    await asyncTick();
    const params = rawParams as Record<string, any>;

    switch (command) {
      case "download_mod_batch": {
        const roots: Array<[string, string]> = JSON.parse(params.roots || "[]");
        const steps = [15, 45, 80, 100];
        for (const pct of steps) {
          await waitMs(120);
          const payload = roots.map(([name, url]) => ({
            name,
            url,
            dest: `${params.modsDir}${name}.zip`,
            requested: true,
            dependencies: [],
            cancel_key: name,
            status: pct >= 100 ? "Finished" : "Downloading",
            data: pct >= 100 ? "100" : String(pct),
            downloaded_bytes: Math.round((pct / 100) * 4_000_000),
            total_bytes: 4_000_000,
            speed_bytes_per_sec: 12_500_000,
          }));
          onEvent(
            JSON.stringify(payload),
            pct >= 100 ? "finished" : "pending",
          );
        }
        for (const [name] of roots) {
          if (!installedMods.some((m) => m.name === name)) {
            const cat = catalog.find((c) => c.name === name);
            installedMods.push({
              game_banana_id: cat?.submissionFile.submission.gameBananaId ?? 0,
              name,
              deps: [{ name: "EverestCore", version: "1.5577.0", optional: false }],
              version: cat?.version ?? "1.0.0",
              file: `${name}.zip`,
              size: cat?.submissionFile.size ?? 4_000_000,
              modified_at: Date.now(),
              is_directory: false,
            });
          }
        }
        return;
      }

      case "download_and_install_everest": {
        for (const [label, progress] of [
          ["正在下载 Everest", 25],
          ["正在解压 Everest", 65],
          ["正在运行 MiniInstaller", 90],
          ["Success", 100],
        ] as const) {
          await waitMs(150);
          onEvent(label, progress);
        }
        everestVersion = "5700";
        return;
      }

      case "download_and_install_crash_mod_fix": {
        await waitMs(120);
        onEvent("downloading", 50);
        await waitMs(120);
        onEvent("Success", `${params.modName}.zip`);
        return;
      }

      case "download_and_install_loenn": {
        for (const [stage, pct] of [
          ["download", 30],
          ["verify", 60],
          ["extract", 85],
          ["install", 98],
          ["success", 100],
        ] as const) {
          await waitMs(120);
          onEvent(stage, pct);
        }
        loennState = {
          installed: true,
          version: params.version,
          edition: params.edition ?? "ultra",
          path: params.installRoot || MOCK_LOENN_ROOT,
        };
        return;
      }

      case "install_local_packages": {
        const paths: string[] = JSON.parse(params.packagePaths || "[]");
        await waitMs(100);
        onEvent(
          "finished",
          JSON.stringify(
            paths.map((p) => ({
              path: p,
              name: p.split(/[\\/]/).pop() ?? p,
              ok: true,
            })),
          ),
        );
        return;
      }

      case "do_self_update": {
        await waitMs(120);
        onEvent("downloading", 50);
        await waitMs(120);
        onEvent("downloading", 100);
        return;
      }

      case "start_miaonet_oauth": {
        onEvent("waiting_browser", null, 1);
        await waitMs(250);
        onEvent("exchanging_code", null, 2);
        await waitMs(200);
        miaoNetAuthenticated = true;
        onEvent("complete", "Madeline", 3);
        return;
      }

      case "check_all_mod_contents": {
        const total = installedMods.length;
        for (let i = 0; i <= total; i += 1) {
          await waitMs(40);
          onEvent(
            JSON.stringify({
              checked: i,
              total,
              current: installedMods[i]?.file ?? "",
              invalid: [],
              done: i === total,
            }),
          );
        }
        return;
      }
    }
  };

  const mockHttpFetch = async (
    input: RequestInfo | URL,
    init?: RequestInit,
  ): Promise<Response> => {
    await asyncTick();
    const url =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;

    if (url.includes("updateInfo.json")) {
      return jsonResponse({
        version: "1.4.0",
        info: "### Mock Preview\n\nRunning CeleMod in browser mock mode.",
        auto_download: [],
        manual: [],
        everest_ultra: {
          enabled: true,
          default_tab: "stable",
          name: "EverestUltra",
          description: "社区维护的高性能 Everest 分支",
          versions: [
            {
              version: "1.6520.0-ultra",
              channel: "stable",
              date: "2026-11-20T10:00:00Z",
              url: "https://example.invalid/everest-ultra-6520.zip",
              size: 18_450_000,
            },
          ],
        },
        loenn_ultra: {
          enabled: true,
          default_tab: "ultra",
          name: "Clöver",
          description: "内置优化与中文补全的 Celeste 地图编辑器",
          versions: [
            {
              version: "1.0.8",
              date: "2026-11-15T08:00:00Z",
              description: "支持最新 Everest 实体与快捷预览。",
              packages: {
                windows: {
                  url: "https://example.invalid/loenn-ultra-win.zip",
                  file_name: "LoennUltra-windows.zip",
                  package_type: "zip",
                  executable: "Loenn.exe",
                  size: 24_500_000,
                },
              },
            },
          ],
        },
        loenn: {
          enabled: true,
          name: "Lönn",
          description: "Official Celeste map editor",
          versions: [
            {
              version: "1.0.7",
              date: "2026-10-01T08:00:00Z",
              packages: {
                windows: {
                  url: "https://example.invalid/loenn-win.zip",
                  file_name: "Loenn-windows.zip",
                  package_type: "zip",
                  executable: "Loenn.exe",
                  size: 21_200_000,
                },
              },
            },
          ],
        },
      });
    }

    if (url.includes("everest-versions")) {
      return jsonResponse([
        {
          version: 5700,
          branch: "stable",
          date: "2026-11-24T12:00:00Z",
          mainDownload: "https://example.invalid/everest-5700.zip",
          mainFileSize: 16_200_000,
          commit: "a1b2c3d4",
        },
        {
          version: 5645,
          branch: "stable",
          date: "2026-10-18T12:00:00Z",
          mainDownload: "https://example.invalid/everest-5645.zip",
          mainFileSize: 15_900_000,
          commit: "e5f6a7b8",
        },
        {
          version: 5712,
          branch: "dev",
          date: "2026-11-28T12:00:00Z",
          mainDownload: "https://example.invalid/everest-5712.zip",
          mainFileSize: 16_400_000,
          commit: "99887766",
        },
      ]);
    }

    if (url.includes("celeste.weg.fan/api/v2/submission")) {
      const parsedUrl = new URL(url);
      const query = (parsedUrl.searchParams.get("search") || "").toLowerCase();
      const filtered = catalog
        .filter((item) => {
          if (!query) return true;
          return (
            item.name.toLowerCase().includes(query) ||
            item.submissionFile.submission.name.toLowerCase().includes(query) ||
            item.submissionFile.submission.submitter
              .toLowerCase()
              .includes(query)
          );
        })
        .map((item) => ({
          id: item.submissionFile.submission.id,
          createTime: item.createTime,
          updateTime: item.updateTime,
          deleteTime: null,
          name: item.submissionFile.submission.name,
          submissionType: "Mod",
          submitter: item.submissionFile.submission.submitter,
          pageUrl: item.submissionFile.submission.pageUrl,
          gameBananaSection: "Mod",
          gameBananaId: item.submissionFile.submission.gameBananaId,
          categoryId: 1,
          categoryName: item.submissionFile.submission.categoryName,
          subCategoryId: null,
          subCategoryName: null,
          subtitle: `${item.submissionFile.submission.name} · Mock preview`,
          description: `<p>Preview description for <strong>${item.submissionFile.submission.name}</strong> by ${item.submissionFile.submission.submitter}.</p>`,
          views: item.submissionFile.downloads * 3,
          likes: Math.round(item.submissionFile.downloads / 1000),
          downloads: item.submissionFile.downloads,
          screenshots: [],
          credits: [
            {
              groupName: "Author",
              authors: [
                {
                  name: item.submissionFile.submission.submitter,
                  role: "Creator",
                  url: "",
                },
              ],
            },
          ],
          latestUpdateAddedTime: item.updateTime,
          files: [
            {
              id: item.submissionFile.id,
              createTime: item.createTime,
              updateTime: item.updateTime,
              deleteTime: null,
              url: item.submissionFile.url,
              description: item.submissionFile.description,
              downloads: item.submissionFile.downloads,
              size: item.submissionFile.size,
              gameBananaId: item.submissionFile.gameBananaId,
              mods: [
                {
                  id: item.id,
                  name: item.name,
                  version: item.version,
                  xxHash: item.xxHash,
                },
              ],
            },
          ],
        }));

      return jsonResponse({
        code: 0,
        message: "ok",
        data: {
          content: filtered,
          currentPage: 1,
          pageSize: 20,
          totalPages: 1,
          totalElements: filtered.length,
          isFirstPage: true,
          isLastPage: true,
          hasNextPage: false,
          hasPreviousPage: false,
        },
      });
    }

    if (typeof globalThis.fetch === "function") {
      return await globalThis.fetch(input, init);
    }
    return new Response("Mock network unavailable", { status: 503 });
  };

  return {
    kind: "mock",
    controller,
    invoke: invokeHandler,
    stream: streamHandler,

    async listen<K extends RpcEventName>(
      event: K,
      handler: (payload: RpcEventMap[K]) => void,
    ): Promise<() => void> {
      await asyncTick();
      let set = listeners.get(event);
      if (!set) {
        set = new Set();
        listeners.set(event, set);
      }
      set.add(handler);
      return () => {
        set?.delete(handler);
      };
    },

    async openDialog(
      options?: DialogOpenOptions,
    ): Promise<string | string[] | null> {
      await asyncTick();
      if (options?.directory) return MOCK_GAME_PATH;
      return null;
    },

    async saveDialog(_options?: DialogSaveOptions): Promise<string | null> {
      await asyncTick();
      return null;
    },

    httpFetch: mockHttpFetch,

    window: {
      async setZoom(scale: number): Promise<void> {
        await asyncTick();
        if (typeof document !== "undefined") {
          document.documentElement.style.zoom = String(scale);
        }
      },

      async isMaximized(): Promise<boolean> {
        await asyncTick();
        return false;
      },

      async onResized(handler: () => void): Promise<() => void> {
        await asyncTick();
        if (typeof window === "undefined") return () => {};
        window.addEventListener("resize", handler);
        return () => window.removeEventListener("resize", handler);
      },

      async startResizeDragging(_direction: ResizeDirection): Promise<void> {
        await asyncTick();
      },

      async onDragDrop(
        _handler: (event: DragDropEventPayload) => void,
      ): Promise<() => void> {
        await asyncTick();
        return () => {};
      },
    },
  };
}
