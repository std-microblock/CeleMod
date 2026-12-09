export type RpcStreamCallback = (...args: any[]) => void;

export type WindowRgba = [number, number, number, number];

export type ResizeDirection =
  | "North"
  | "South"
  | "East"
  | "West"
  | "NorthWest"
  | "NorthEast"
  | "SouthWest"
  | "SouthEast";

export interface DialogFilter {
  name: string;
  extensions: string[];
}

export interface DialogOpenOptions {
  title?: string;
  defaultPath?: string;
  directory?: boolean;
  multiple?: boolean;
  filters?: DialogFilter[];
}

export interface DialogSaveOptions {
  title?: string;
  defaultPath?: string;
  filters?: DialogFilter[];
}

export type DragDropEventPayload =
  | { type: "enter"; paths: string[]; position: { x: number; y: number } }
  | { type: "over"; position: { x: number; y: number } }
  | { type: "drop"; paths: string[]; position: { x: number; y: number } }
  | { type: "leave" };

export interface ModsChangedEventPayload {
  gamePath: string;
  added: string[];
  removed: string[];
  changed: string[];
}

export interface RpcEventMap {
  "celemod://mods-changed": ModsChangedEventPayload;
  "celemod://open": string[];
  "celemod://system-accent-changed": string | null;
}

export type RpcEventName = keyof RpcEventMap;

/**
 * Strongly typed request/response RPC commands.
 * Every command is strictly asynchronous and non-blocking.
 */
export interface RpcCommandMap {
  // App metadata & runtime
  celemod_version: { params: Record<string, never>; result: string };
  celemod_hash: { params: Record<string, never>; result: string };
  runtime_platform: { params: Record<string, never>; result: string };
  get_database_path: { params: Record<string, never>; result: string };
  take_pending_deep_links: { params: Record<string, never>; result: string[] };
  open_url: { params: { url: string }; result: void };
  write_text_file: { params: { path: string; contents: string }; result: void };
  show_log_window: { params: Record<string, never>; result: void };
  write_frontend_log: {
    params: { level: string; message: string };
    result: void;
  };

  // Window & system appearance
  enable_window_controls: { params: Record<string, never>; result: void };
  show_main_window: {
    params: { backgroundColor?: WindowRgba };
    result: void;
  };
  set_webview_background_color: {
    params: { color: WindowRgba };
    result: void;
  };
  set_window_controls_overlay_visible: {
    params: { visible: boolean };
    result: void;
  };
  set_window_vibrancy: { params: { enabled: boolean }; result: void };
  get_system_accent_color: {
    params: Record<string, never>;
    result: string | null;
  };

  // Game path & launching
  get_celeste_dirs: { params: Record<string, never>; result: string };
  verify_celeste_install: { params: { path: string }; result: boolean };
  normalize_game_path: { params: { path: string }; result: string };
  configure_mods_watcher: { params: { gamePath: string }; result: string };
  start_game: { params: { path: string }; result: void };
  start_game_directly: {
    params: { path: string; origin: boolean; legacyLoader: boolean };
    result: void;
  };
  check_everest_crash: { params: { gamePath: string }; result: any };
  stop_game_for_restart: { params: { gamePath: string }; result: number };
  restart_game_with_loader: {
    params: { gamePath: string; legacyLoader: boolean };
    result: void;
  };
  reveal_crash_report: { params: { path: string }; result: void };
  has_new_keyboard_input_enabled: {
    params: { gamePath: string };
    result: boolean;
  };
  remove_new_keyboard_input: { params: { gamePath: string }; result: void };

  // Everest
  get_everest_version: {
    params: { gamePath: string };
    result: [string, boolean];
  };

  // Installed mods & mod catalog
  get_installed_mod_ids: {
    params: { modsFolderPath: string };
    result: string;
  };
  get_installed_miaonet: {
    params: { modsFolderPath: string };
    result: boolean;
  };
  get_installed_mods: { params: { modsFolderPath: string }; result: string };
  get_invalid_zip_mod_files: {
    params: { modsFolderPath: string };
    result: string;
  };
  get_mod_archive_hashes: {
    params: { modsFolderPath: string };
    result: string;
  };
  get_mod_update: { params: { name: string }; result: string };
  get_mod_latest_info: { params: Record<string, never>; result: string };
  rm_mod: {
    params: { modsFolderPath: string; modName: string };
    result: void;
  };
  delete_mods: {
    params: { gamePath: string; modNames: string };
    result: string;
  };
  delete_mod_files: {
    params: { modsFolderPath: string; fileNames: string };
    result: string;
  };
  set_catalog_offline: { params: { offline: boolean }; result: void };
  is_catalog_offline: { params: Record<string, never>; result: boolean };
  is_mod_catalog_downloading: {
    params: Record<string, never>;
    result: boolean;
  };
  is_using_cache: { params: Record<string, never>; result: boolean };
  configure_mod_cache: { params: { ttlSeconds: number }; result: void };
  get_mod_catalog: { params: { forceRefresh: boolean }; result: string };
  get_mod_cache_status: {
    params: Record<string, never>;
    result: {
      source: string;
      updatedAt: number;
      count: number;
      path: string;
    };
  };

  // Downloads control
  cancel_mod_download: { params: { name: string }; result: boolean };
  set_mod_download_paused: {
    params: { name: string; paused: boolean };
    result: boolean;
  };
  cleanup_mod_download_temp_files: {
    params: { gamePath: string };
    result: number;
  };

  // Blacklist & profiles
  get_blacklist_profiles: { params: { gamePath: string }; result: string };
  get_blacklist_profile_count: { params: { gamePath: string }; result: number };
  get_direct_blacklist_profile: {
    params: { gamePath: string };
    result: string;
  };
  switch_direct_blacklist: {
    params: { gamePath: string; modFiles: string; enabled: boolean };
    result: string;
  };
  update_blacklist_mod_file: {
    params: {
      gamePath: string;
      modName: string;
      oldFile: string;
      newFile: string;
      profileEnabled: boolean;
      alwaysOnMods: string;
    };
    result: string;
  };
  apply_mod_profiles: {
    params: { gamePath: string; profileNames: string; alwaysOnMods: string };
    result: string;
  };
  get_active_profile_mods: {
    params: { gamePath: string; alwaysOnMods: string };
    result: string;
  };
  get_mod_options_order: { params: { gamePath: string }; result: string };
  set_mod_options_order: {
    params: { gamePath: string; order: string };
    result: string;
  };
  switch_mod_profile_mods: {
    params: {
      gamePath: string;
      profileName: string;
      modNames: string;
      enabled: boolean;
    };
    result: string;
  };
  resolve_duplicate_mod_files: {
    params: {
      gamePath: string;
      modName: string;
      keepFile: string;
      disabledFiles: string;
      profileEnabled: boolean;
      profileName: string;
    };
    result: string;
  };
  get_current_profiles: { params: { gamePath: string }; result: string };
  get_current_profile: { params: { gamePath: string }; result: string };
  get_olympus_presets: { params: { gamePath: string }; result: string };
  preview_olympus_profiles: {
    params: { gamePath: string; profileNames: string };
    result: string;
  };
  preview_mod_profiles: {
    params: { gamePath: string; sourcePath: string };
    result: string;
  };
  preview_mod_profiles_json: {
    params: { gamePath: string; contents: string };
    result: string;
  };
  commit_mod_profiles: {
    params: { gamePath: string; profiles: string };
    result: string;
  };
  export_mod_profile: {
    params: {
      gamePath: string;
      profileName: string;
      destination: string;
      enabledMods?: string | null;
      autoDeps: boolean;
    };
    result: string;
  };
  expand_mod_profile_dependencies: {
    params: { gamePath: string; profileName: string };
    result: string;
  };
  new_mod_blacklist_profile: {
    params: { gamePath: string; profileName: string };
    result: string;
  };
  rename_mod_blacklist_profile: {
    params: { gamePath: string; oldName: string; newName: string };
    result: string;
  };
  remove_mod_blacklist_profile: {
    params: { gamePath: string; profileName: string };
    result: string;
  };

  // Loenn
  get_loenn_state: { params: { installRoot: string }; result: any };
  start_loenn: {
    params: { installRoot: string; gamePath?: string | null };
    result: void;
  };

  // MiaoNet
  get_miaonet_local_state: { params: { gamePath: string }; result: any };
  get_miaonet_settings: { params: { gamePath: string }; result: any };
  save_miaonet_settings: {
    params: { gamePath: string; settings: any };
    result: any;
  };
  get_miaonet_atlas_catalog: { params: { gamePath: string }; result: any };
  get_miaonet_atlas_previews: {
    params: { gamePath: string; category: string; names: string[] };
    result: any;
  };
  get_miaonet_emote_previews: {
    params: { gamePath: string; emotes: string[] };
    result: any;
  };
  logout_miaonet: { params: { gamePath: string }; result: void };

  // Key bindings & touch controls
  get_key_bindings: {
    params: { gamePath: string; language: string; cancel?: boolean };
    result: any;
  };
  update_key_binding: {
    params: { gamePath: string; request: any };
    result: void;
  };
  save_touch_buttons: {
    params: { gamePath: string; buttons: any };
    result: void;
  };

  // Android runtime & Steam bridge
  android_steam: { params: { request: Record<string, unknown> }; result: any };
  android_runtime_settings: {
    params: { joystick?: boolean; gameRumble?: boolean };
    result: any;
  };
  android_read_log: { params: { source: string }; result: any };
  android_pick_package: { params: Record<string, never>; result: any };
  android_pick_game_dir: { params: Record<string, never>; result: any };
}

/**
 * Strongly typed streaming commands that push incremental progress events via `onEvent`.
 */
export interface RpcStreamCommandMap {
  download_mod_batch: {
    roots: string;
    modsDir: string;
    downloadTypeDefaults: string;
    profileEnabled: boolean;
    currentProfileName: string;
    alwaysOnMods: string;
    useCnProxy: boolean;
    multiThread: boolean;
    mirror?: string | null;
  };
  download_and_install_everest: {
    gamePath: string;
    url: string;
  };
  download_and_install_crash_mod_fix: {
    gamePath: string;
    modName: string;
    affectedVersions: string;
    fixedVersion: string;
    url: string;
    sha256: string;
  };
  download_and_install_loenn: {
    installRoot: string;
    version: string;
    url: string;
    packageType: string;
    fileName: string;
    executable: string;
    sha256: string;
    edition?: string | null;
  };
  install_local_packages: {
    gamePath: string;
    packagePaths: string;
    autoDisableNewMods: boolean;
    profileEnabled: boolean;
    currentProfileName: string;
    alwaysOnMods: string;
  };
  do_self_update: {
    url: string;
  };
  start_miaonet_oauth: {
    gamePath: string;
  };
  check_all_mod_contents: {
    modsFolderPath: string;
  };
}

export type RpcCommandName = keyof RpcCommandMap;
export type RpcCommandParams<K extends RpcCommandName> =
  RpcCommandMap[K]["params"];
export type RpcCommandResult<K extends RpcCommandName> =
  RpcCommandMap[K]["result"];

export type RpcStreamCommandName = keyof RpcStreamCommandMap;
export type RpcStreamCommandParams<K extends RpcStreamCommandName> =
  RpcStreamCommandMap[K];

export interface RpcWindowBridge {
  setZoom(scale: number): Promise<void>;
  isMaximized(): Promise<boolean>;
  onResized(handler: () => void): Promise<() => void>;
  startResizeDragging(direction: ResizeDirection): Promise<void>;
  onDragDrop(
    handler: (event: DragDropEventPayload) => void,
  ): Promise<() => void>;
}

/**
 * Async-only communication transport abstraction.
 * Every boundary method returns a Promise; synchronous/blocking IPC is forbidden.
 */
export interface RpcTransport {
  readonly kind: "tauri" | "mock";
  invoke<K extends RpcCommandName>(
    command: K,
    params?: RpcCommandParams<K>,
  ): Promise<RpcCommandResult<K>>;
  stream<K extends RpcStreamCommandName>(
    command: K,
    params: RpcStreamCommandParams<K>,
    onEvent: RpcStreamCallback,
  ): Promise<void>;
  listen<K extends RpcEventName>(
    event: K,
    handler: (payload: RpcEventMap[K]) => void,
  ): Promise<() => void>;
  openDialog(options?: DialogOpenOptions): Promise<string | string[] | null>;
  saveDialog(options?: DialogSaveOptions): Promise<string | null>;
  httpFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response>;
  readonly window: RpcWindowBridge;
}
