use serde::{Deserialize, Serialize};

use aes::Aes256;
use anyhow::{Context, bail};
use base64::{Engine as _, engine::general_purpose};
use cbc::cipher::{BlockEncryptMut, KeyIvInit, block_padding::Pkcs7};
use everest::get_mod_cached_new;
#[cfg(not(target_os = "android"))]
use game_scanner::prelude::Game;
#[cfg(target_os = "android")]
struct Game {
    path: Option<PathBuf>,
}
use parking_lot::Mutex as ParkingMutex;
use pbkdf2::pbkdf2_hmac;
use rand::RngCore;
use rustls::{ClientConfig, ClientConnection, RootCertStore, StreamOwned};
use sha2::{Digest, Sha256};
use std::{
    collections::{HashMap, HashSet},
    fs,
    io::{Read, Write},
    net::{TcpListener, TcpStream, ToSocketAddrs},
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, AtomicU64, Ordering},
    },
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use ureq::DownloadCallbackInfo;

static TEST_MODE: AtomicBool = AtomicBool::new(false);
static MIAONET_OAUTH_ACTIVE: AtomicBool = AtomicBool::new(false);
static MIAONET_AUTHORIZATION_REVISION: AtomicU64 = AtomicU64::new(0);
#[cfg(desktop)]
static MAIN_WINDOW_SHOWN: AtomicBool = AtomicBool::new(false);
#[cfg(target_os = "windows")]
static WINDOWS_ACRYLIC_ENABLED: AtomicBool = AtomicBool::new(false);
#[cfg(target_os = "windows")]
static WINDOWS_ACRYLIC_SUSPENDED_FOR_MOVE_RESIZE: AtomicBool = AtomicBool::new(false);
#[cfg(target_os = "windows")]
static WINDOWS_SNAP_OVERLAY_HIDDEN: AtomicBool = AtomicBool::new(false);

fn is_test_mode() -> bool {
    TEST_MODE.load(Ordering::Relaxed)
}

fn get_test_game_path() -> PathBuf {
    let path = std::env::temp_dir().join("celemod_test_game");
    let _ = std::fs::create_dir_all(path.join("Mods"));
    #[cfg(windows)]
    let _ = std::fs::write(path.join("Celeste.exe"), b"");
    #[cfg(unix)]
    let _ = std::fs::write(path.join("Celeste"), b"");
    path
}

extern crate lazy_static;

lazy_static::lazy_static! {
    static ref DOWNLOAD_CANCEL_FLAGS: Mutex<HashMap<String, Arc<AtomicBool>>> = Mutex::new(HashMap::new());
    static ref DOWNLOAD_PAUSE_FLAGS: Mutex<HashMap<String, Arc<AtomicBool>>> = Mutex::new(HashMap::new());
    static ref DOWNLOAD_DESTINATION_LOCKS: Mutex<HashMap<String, Arc<Mutex<()>>>> = Mutex::new(HashMap::new());
    static ref MOD_DEPENDENCY_GRAPH: Mutex<Option<ModDependencyGraphCache>> = Mutex::new(None);
    static ref PENDING_DEEP_LINKS: ParkingMutex<Vec<String>> = ParkingMutex::new(Vec::new());
    static ref MIAONET_AUTHORIZATION: ParkingMutex<Option<(PathBuf, MiaoNetAuthorization)>> = ParkingMutex::new(None);
}

#[path = "archive_hash.rs"]
mod archive_hash;
#[path = "blacklist.rs"]
mod blacklist;
#[path = "crash_analysis.rs"]
mod crash_analysis;
#[path = "everest.rs"]
mod everest;
#[path = "keybindings.rs"]
mod keybindings;
#[path = "miaonet_atlas.rs"]
mod miaonet_atlas;
#[path = "mods_watch.rs"]
mod mods_watch;
#[path = "ureq.rs"]
mod ureq;
#[path = "wegfan.rs"]
mod wegfan;

use tauri::ipc::Channel;
use tauri::{Emitter, Manager};
use tauri_plugin_deep_link::DeepLinkExt;

const DEEP_LINK_EVENT: &str = "celemod://open";

fn emit_deep_links(app: &tauri::AppHandle, urls: impl IntoIterator<Item = url::Url>) {
    let urls = urls
        .into_iter()
        .filter(|url| url.scheme() == "celemod")
        .map(|url| url.to_string())
        .collect::<Vec<_>>();
    if urls.is_empty() {
        return;
    }
    PENDING_DEEP_LINKS.lock().extend(urls.clone());
    let _ = app.emit(DEEP_LINK_EVENT, &urls);
}

pub(crate) async fn run_blocking<T, F>(work: F) -> Result<T, String>
where
    T: Send + 'static,
    F: FnOnce() -> T + Send + 'static,
{
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|error| format!("Background task failed: {error}"))
}

pub(crate) async fn run_blocking_result<T, F>(work: F) -> Result<T, String>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T, String> + Send + 'static,
{
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|error| format!("Background task failed: {error}"))?
}

#[cfg(any(target_os = "macos", target_os = "windows"))]
async fn run_on_window_main_thread<T, F>(
    window: &tauri::WebviewWindow,
    work: F,
) -> Result<T, String>
where
    T: Send + 'static,
    F: FnOnce(tauri::WebviewWindow) -> Result<T, String> + Send + 'static,
{
    let (tx, mut rx) = tauri::async_runtime::channel(1);
    let win = window.clone();
    window
        .run_on_main_thread(move || {
            let _ = tx.try_send(work(win));
        })
        .map_err(|error| error.to_string())?;
    rx.recv()
        .await
        .ok_or_else(|| "Main thread window operation canceled".to_string())?
}

#[tauri::command]
async fn take_pending_deep_links() -> Vec<String> {
    std::mem::take(&mut *PENDING_DEEP_LINKS.lock())
}

#[cfg(desktop)]
fn reveal_main_window(window: &tauri::WebviewWindow) {
    if MAIN_WINDOW_SHOWN.swap(true, Ordering::AcqRel) {
        return;
    }
    let _ = window.show();
    let _ = window.set_focus();
}

#[cfg(desktop)]
fn focus_main_window(app: &tauri::AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        MAIN_WINDOW_SHOWN.store(true, Ordering::Release);
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

#[cfg(target_os = "windows")]
fn apply_windows_webview_background_color(window: &tauri::WebviewWindow, color: [u8; 4]) {
    let webview: &tauri::Webview = window.as_ref();
    let _ = webview.set_background_color(Some(tauri::window::Color(
        color[0], color[1], color[2], color[3],
    )));
}

type IpcEvent = serde_json::Value;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct MiaoNetLocalState {
    installed: bool,
    authenticated: bool,
    last_name: Option<String>,
    authorization: Option<MiaoNetAuthorization>,
}

#[derive(Clone, Serialize)]
struct MiaoNetAuthorization {
    state: String,
    detail: Option<String>,
    revision: u64,
}

const MIAONET_DEFAULT_EMOTES: [&str; 8] = [
    "i:collectables/heartgem/0/spin",
    "i:collectables/strawberry",
    "Hi!",
    "Too slow!",
    "p:madeline/normal04",
    "p:ghost/scoff03",
    "p:theo/yolo0 3 2 1 2 !",
    "p:granny/laugh",
];
const MIAONET_EMOTES_FILE_NAME: &str = "MiaoNet-Emotes.txt";

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
struct MiaoNetSettings {
    connect_on_game_start: bool,
    show_avatar: bool,
    show_own_name: bool,
    player_light: bool,
    player_interactions: bool,
    enable_emote_wheel: bool,
    player_presence_messages: bool,
    player_opacity: u8,
    player_name_opacity: u8,
    off_screen_player_name_opacity: u8,
    self_name_opacity: u8,
    distance_based_opacity: bool,
    min_player_opacity_multiplier: u8,
    emote_opacity: u8,
    emotes: Vec<String>,
    default_emotes: Vec<String>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct MiaoNetSettingsUpdate {
    connect_on_game_start: bool,
    show_avatar: bool,
    show_own_name: bool,
    player_light: bool,
    player_interactions: bool,
    enable_emote_wheel: bool,
    player_presence_messages: bool,
    player_opacity: u8,
    player_name_opacity: u8,
    off_screen_player_name_opacity: u8,
    self_name_opacity: u8,
    distance_based_opacity: bool,
    min_player_opacity_multiplier: u8,
    emote_opacity: u8,
    emotes: Vec<String>,
}

fn miaonet_settings_directories(game_path: &Path) -> Vec<PathBuf> {
    miaonet_settings_directories_for_platform(game_path, cfg!(target_os = "android"))
}

fn miaonet_settings_directories_for_platform(
    game_path: &Path,
    android_runtime: bool,
) -> Vec<PathBuf> {
    // RuntimeHost sets EVEREST_SAVEPATH only in the separate :game process.
    // The manager must resolve the same per-install Saves directory itself,
    // never the app-wide Linux/XDG directory (which can contain stale tokens).
    if android_runtime {
        return vec![game_path.join("Saves")];
    }
    let mut directories = Vec::new();
    if let Some(override_path) = std::env::var_os("EVEREST_SAVEPATH") {
        directories.push(PathBuf::from(override_path).join("Saves"));
    }

    #[cfg(target_os = "windows")]
    directories.push(game_path.join("Saves"));

    #[cfg(target_os = "macos")]
    if let Some(home) = dirs::home_dir() {
        directories.push(
            home.join("Library")
                .join("Application Support")
                .join("Celeste")
                .join("Saves"),
        );
    }

    #[cfg(all(unix, not(target_os = "macos")))]
    {
        if let Some(xdg_data_home) = std::env::var_os("XDG_DATA_HOME") {
            directories.push(PathBuf::from(xdg_data_home).join("Celeste").join("Saves"));
        }
        if let Some(home) = dirs::home_dir() {
            directories.push(
                home.join(".local")
                    .join("share")
                    .join("Celeste")
                    .join("Saves"),
            );
        }
    }

    directories
}

fn yaml_property<'a>(value: &'a serde_yaml::Value, name: &str) -> Option<&'a serde_yaml::Value> {
    let serde_yaml::Value::Mapping(mapping) = value else {
        return None;
    };
    mapping.iter().find_map(|(key, value)| {
        key.as_str()
            .is_some_and(|key| key.eq_ignore_ascii_case(name))
            .then_some(value)
    })
}

fn yaml_string_property(value: &serde_yaml::Value, name: &str) -> Option<String> {
    yaml_property(value, name)?.as_str().map(str::to_owned)
}

fn miaonet_settings_path(game_path: &Path) -> Result<PathBuf, String> {
    let directories = miaonet_settings_directories(game_path);
    directories
        .iter()
        .map(|directory| directory.join("modsettings-MiaoNet.celeste"))
        .find(|path| path.is_file())
        .or_else(|| {
            directories
                .first()
                .map(|directory| directory.join("modsettings-MiaoNet.celeste"))
        })
        .ok_or_else(|| "找不到 Celeste 的设置目录。".to_string())
}

fn miaonet_emotes_path(game_path: &Path) -> Result<PathBuf, String> {
    let directories = miaonet_settings_directories(game_path);
    directories
        .iter()
        .map(|directory| directory.join(MIAONET_EMOTES_FILE_NAME))
        .find(|path| path.is_file())
        .or_else(|| {
            directories
                .iter()
                .find(|directory| directory.join("modsettings-MiaoNet.celeste").is_file())
                .map(|directory| directory.join(MIAONET_EMOTES_FILE_NAME))
        })
        .or_else(|| {
            directories
                .first()
                .map(|directory| directory.join(MIAONET_EMOTES_FILE_NAME))
        })
        .ok_or_else(|| "找不到 Celeste 的设置目录。".to_string())
}

fn read_miaonet_settings_document(path: &Path) -> Result<serde_yaml::Value, String> {
    if !path.is_file() {
        return Ok(serde_yaml::Value::Mapping(serde_yaml::Mapping::new()));
    }
    let content =
        fs::read_to_string(path).map_err(|error| format!("读取 MiaoNet 设置失败：{error}"))?;
    if content.trim().is_empty() {
        return Ok(serde_yaml::Value::Mapping(serde_yaml::Mapping::new()));
    }
    serde_yaml::from_str(&content).map_err(|error| format!("解析 MiaoNet 设置失败：{error}"))
}

fn parse_miaonet_emotes_file(content: &str) -> Vec<String> {
    content
        .strip_prefix('\u{feff}')
        .unwrap_or(content)
        .lines()
        .map(str::to_string)
        .collect()
}

fn read_miaonet_emotes_file(path: &Path) -> Result<Option<Vec<String>>, String> {
    if !path.is_file() {
        return Ok(None);
    }
    let content =
        fs::read_to_string(path).map_err(|error| format!("读取 MiaoNet 表情设置失败：{error}"))?;
    Ok(Some(parse_miaonet_emotes_file(&content)))
}

fn write_miaonet_emotes_file(path: &Path, emotes: &[String]) -> Result<(), String> {
    let parent = path
        .parent()
        .ok_or_else(|| "MiaoNet 表情设置路径无效。".to_string())?;
    fs::create_dir_all(parent).map_err(|error| format!("创建 Celeste 设置目录失败：{error}"))?;
    let line_ending = if cfg!(windows) { "\r\n" } else { "\n" };
    let mut content = emotes.join(line_ending);
    if !emotes.is_empty() {
        content.push_str(line_ending);
    }
    fs::write(path, content).map_err(|error| format!("写入 MiaoNet 表情设置失败：{error}"))
}

fn miaonet_settings_from_document_with_emotes(
    document: &serde_yaml::Value,
    external_emotes: Option<Vec<String>>,
) -> Result<MiaoNetSettings, String> {
    if !matches!(document, serde_yaml::Value::Mapping(_)) {
        return Err("MiaoNet 设置文件格式不正确。".to_string());
    }
    let emotes = match external_emotes {
        Some(emotes) => emotes,
        None => match yaml_property(document, "Emotes") {
            None => MIAONET_DEFAULT_EMOTES
                .iter()
                .map(|emote| (*emote).to_string())
                .collect(),
            Some(serde_yaml::Value::Null) => Vec::new(),
            Some(serde_yaml::Value::Sequence(values)) => values
                .iter()
                .map(|value| value.as_str().unwrap_or_default().to_string())
                .collect(),
            Some(_) => return Err("MiaoNet 的 Emotes 设置不是列表。".to_string()),
        },
    };
    let opacity = |name: &str, default: u8, min: u8, max: u8| {
        yaml_property(document, name)
            .and_then(serde_yaml::Value::as_i64)
            .and_then(|value| u8::try_from(value).ok())
            .filter(|value| (min..=max).contains(value))
            .unwrap_or(default)
    };

    Ok(MiaoNetSettings {
        connect_on_game_start: yaml_property(document, "ConnectOnGameStart")
            .and_then(serde_yaml::Value::as_bool)
            .unwrap_or(false),
        show_avatar: yaml_property(document, "ShowAvatar")
            .and_then(serde_yaml::Value::as_bool)
            .unwrap_or(true),
        show_own_name: yaml_property(document, "ShowOwnName")
            .and_then(serde_yaml::Value::as_bool)
            .unwrap_or(true),
        player_light: yaml_property(document, "PlayerLight")
            .and_then(serde_yaml::Value::as_bool)
            .unwrap_or(false),
        player_interactions: yaml_property(document, "PlayerInteractions")
            .and_then(serde_yaml::Value::as_bool)
            .unwrap_or(true),
        enable_emote_wheel: yaml_property(document, "EnableEmoteWheel")
            .and_then(serde_yaml::Value::as_bool)
            .unwrap_or(true),
        player_presence_messages: yaml_property(document, "PlayerPresenceMessages")
            .and_then(serde_yaml::Value::as_bool)
            .unwrap_or(true),
        player_opacity: opacity("PlayerOpacity", 8, 1, 10),
        player_name_opacity: opacity("PlayerNameOpacity", 8, 1, 10),
        off_screen_player_name_opacity: opacity("OffScreenPlayerNameOpacity", 4, 0, 10),
        self_name_opacity: opacity("SelfNameOpacity", 8, 1, 10),
        distance_based_opacity: yaml_property(document, "DistanceBasedOpacity")
            .and_then(serde_yaml::Value::as_bool)
            .unwrap_or(false),
        min_player_opacity_multiplier: opacity("MinPlayerOpacityMultiplier", 2, 0, 9),
        emote_opacity: opacity("EmoteOpacity", 10, 1, 10),
        emotes,
        default_emotes: MIAONET_DEFAULT_EMOTES
            .iter()
            .map(|emote| (*emote).to_string())
            .collect(),
    })
}

#[cfg(test)]
fn miaonet_settings_from_document(document: &serde_yaml::Value) -> Result<MiaoNetSettings, String> {
    miaonet_settings_from_document_with_emotes(document, None)
}

fn load_miaonet_settings(game_path: &Path) -> Result<MiaoNetSettings, String> {
    let settings_path = miaonet_settings_path(game_path)?;
    let emotes_path = miaonet_emotes_path(game_path)?;
    let document = read_miaonet_settings_document(&settings_path)?;
    let emotes = read_miaonet_emotes_file(&emotes_path)?;
    miaonet_settings_from_document_with_emotes(&document, emotes)
}

fn set_yaml_property(mapping: &mut serde_yaml::Mapping, name: &str, value: serde_yaml::Value) {
    remove_yaml_property(mapping, name);
    mapping.insert(serde_yaml::Value::String(name.to_string()), value);
}

fn apply_miaonet_settings_update(
    document: &mut serde_yaml::Value,
    update: &MiaoNetSettingsUpdate,
) -> Result<(), String> {
    if !(1..=10).contains(&update.player_opacity)
        || !(1..=10).contains(&update.player_name_opacity)
        || !(0..=10).contains(&update.off_screen_player_name_opacity)
        || !(1..=10).contains(&update.self_name_opacity)
        || !(0..=9).contains(&update.min_player_opacity_multiplier)
        || !(1..=10).contains(&update.emote_opacity)
    {
        return Err("MiaoNet 透明度设置超出允许范围。".to_string());
    }
    let serde_yaml::Value::Mapping(mapping) = document else {
        return Err("MiaoNet 设置文件格式不正确。".to_string());
    };

    set_yaml_property(
        mapping,
        "ConnectOnGameStart",
        serde_yaml::Value::Bool(update.connect_on_game_start),
    );
    set_yaml_property(
        mapping,
        "ShowAvatar",
        serde_yaml::Value::Bool(update.show_avatar),
    );
    set_yaml_property(
        mapping,
        "ShowOwnName",
        serde_yaml::Value::Bool(update.show_own_name),
    );
    set_yaml_property(
        mapping,
        "PlayerLight",
        serde_yaml::Value::Bool(update.player_light),
    );
    set_yaml_property(
        mapping,
        "PlayerInteractions",
        serde_yaml::Value::Bool(update.player_interactions),
    );
    set_yaml_property(
        mapping,
        "EnableEmoteWheel",
        serde_yaml::Value::Bool(update.enable_emote_wheel),
    );
    set_yaml_property(
        mapping,
        "PlayerPresenceMessages",
        serde_yaml::Value::Bool(update.player_presence_messages),
    );
    set_yaml_property(
        mapping,
        "PlayerOpacity",
        serde_yaml::Value::Number(u64::from(update.player_opacity).into()),
    );
    set_yaml_property(
        mapping,
        "PlayerNameOpacity",
        serde_yaml::Value::Number(u64::from(update.player_name_opacity).into()),
    );
    set_yaml_property(
        mapping,
        "OffScreenPlayerNameOpacity",
        serde_yaml::Value::Number(u64::from(update.off_screen_player_name_opacity).into()),
    );
    set_yaml_property(
        mapping,
        "SelfNameOpacity",
        serde_yaml::Value::Number(u64::from(update.self_name_opacity).into()),
    );
    set_yaml_property(
        mapping,
        "DistanceBasedOpacity",
        serde_yaml::Value::Bool(update.distance_based_opacity),
    );
    set_yaml_property(
        mapping,
        "MinPlayerOpacityMultiplier",
        serde_yaml::Value::Number(u64::from(update.min_player_opacity_multiplier).into()),
    );
    set_yaml_property(
        mapping,
        "EmoteOpacity",
        serde_yaml::Value::Number(u64::from(update.emote_opacity).into()),
    );
    set_yaml_property(
        mapping,
        "Emotes",
        serde_yaml::Value::Sequence(
            update
                .emotes
                .iter()
                .map(|emote| serde_yaml::Value::String(emote.clone()))
                .collect(),
        ),
    );
    Ok(())
}

fn save_miaonet_settings_update(
    game_path: &Path,
    update: &MiaoNetSettingsUpdate,
) -> Result<MiaoNetSettings, String> {
    let settings_path = miaonet_settings_path(game_path)?;
    let emotes_path = miaonet_emotes_path(game_path)?;
    let mut document = read_miaonet_settings_document(&settings_path)?;
    apply_miaonet_settings_update(&mut document, update)?;
    let parent = settings_path
        .parent()
        .ok_or_else(|| "MiaoNet 设置路径无效。".to_string())?;
    fs::create_dir_all(parent).map_err(|error| format!("创建 Celeste 设置目录失败：{error}"))?;
    let serialized = serde_yaml::to_string(&document)
        .map_err(|error| format!("保存 MiaoNet 设置失败：{error}"))?;
    fs::write(&settings_path, serialized)
        .map_err(|error| format!("写入 MiaoNet 设置失败：{error}"))?;
    write_miaonet_emotes_file(&emotes_path, &update.emotes)?;
    miaonet_settings_from_document_with_emotes(&document, Some(update.emotes.clone()))
}

fn read_miaonet_auth_state(game_path: &Path) -> (bool, Option<String>) {
    for directory in miaonet_settings_directories(game_path) {
        let path = directory.join("modsettings-MiaoNet.celeste");
        let Ok(content) = fs::read_to_string(path) else {
            continue;
        };
        let Ok(settings) = serde_yaml::from_str::<serde_yaml::Value>(&content) else {
            continue;
        };
        let authenticated = yaml_string_property(&settings, "TokenDataEncrypted")
            .is_some_and(|token| !token.trim().is_empty());
        let last_name =
            yaml_string_property(&settings, "LastName").filter(|name| !name.trim().is_empty());
        return (authenticated, last_name);
    }
    (false, None)
}

#[tauri::command]
async fn logout_miaonet(game_path: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || logout_miaonet_impl(game_path))
        .await
        .map_err(|error| format!("退出群服登录失败：{error}"))?
}

fn ensure_miaonet_game_stopped(game_path: &Path) -> Result<(), String> {
    #[cfg(target_os = "android")]
    let running = {
        let _ = game_path; // Android has a single game process for all installs.
        crate::android::game_running().map_err(|error| error.to_string())?
    };
    #[cfg(not(target_os = "android"))]
    let running = is_celeste_running(game_path);
    if running {
        return Err("请先退出 Celeste，再修改 MiaoNet 登录信息或设置。".to_string());
    }
    Ok(())
}

fn logout_miaonet_impl(game_path: String) -> Result<(), String> {
    let game_path = normalize_game_path_impl(&game_path);
    let game_path = Path::new(&game_path);
    ensure_miaonet_game_stopped(game_path)?;
    let mut authorization = MIAONET_AUTHORIZATION.lock();
    if authorization
        .as_ref()
        .is_some_and(|(path, _)| path == game_path)
    {
        *authorization = None;
    }
    drop(authorization);

    for directory in miaonet_settings_directories(game_path) {
        let path = directory.join("modsettings-MiaoNet.celeste");
        if !path.is_file() {
            continue;
        }

        let content =
            fs::read_to_string(&path).map_err(|error| format!("读取 MiaoNet 设置失败：{error}"))?;
        let mut settings = serde_yaml::from_str::<serde_yaml::Value>(&content)
            .map_err(|error| format!("解析 MiaoNet 设置失败：{error}"))?;
        let serde_yaml::Value::Mapping(mapping) = &mut settings else {
            return Err("MiaoNet 设置文件格式不正确。".to_string());
        };

        let keys_to_remove = mapping
            .keys()
            .filter(|key| {
                key.as_str().is_some_and(|key| {
                    key.eq_ignore_ascii_case("TokenDataEncrypted")
                        || key.eq_ignore_ascii_case("LastName")
                })
            })
            .cloned()
            .collect::<Vec<_>>();
        for key in keys_to_remove {
            mapping.remove(&key);
        }

        let serialized = serde_yaml::to_string(&settings)
            .map_err(|error| format!("保存 MiaoNet 设置失败：{error}"))?;
        fs::write(&path, serialized).map_err(|error| format!("写入 MiaoNet 设置失败：{error}"))?;
        return Ok(());
    }

    Ok(())
}

#[tauri::command]
async fn get_miaonet_local_state(game_path: String) -> Result<MiaoNetLocalState, String> {
    run_blocking(move || {
        let game_path = normalize_game_path_impl(&game_path);
        let installed = get_installed_mods_sync(format!("{game_path}/Mods"))
            .into_iter()
            .any(|item| item.name == "MiaoNet");
        let (authenticated, last_name) = read_miaonet_auth_state(Path::new(&game_path));
        MiaoNetLocalState {
            installed,
            authenticated,
            last_name,
            authorization: MIAONET_AUTHORIZATION
                .lock()
                .as_ref()
                .filter(|(path, _)| path == Path::new(&game_path))
                .map(|(_, status)| status.clone()),
        }
    })
    .await
}

#[tauri::command]
async fn get_miaonet_settings(game_path: String) -> Result<MiaoNetSettings, String> {
    run_blocking_result(move || {
        let game_path = normalize_game_path_impl(&game_path);
        load_miaonet_settings(Path::new(&game_path))
    })
    .await
}

#[tauri::command]
async fn save_miaonet_settings(
    game_path: String,
    settings: MiaoNetSettingsUpdate,
) -> Result<MiaoNetSettings, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let game_path = normalize_game_path_impl(&game_path);
        let game_path = Path::new(&game_path);
        ensure_miaonet_game_stopped(game_path)?;
        save_miaonet_settings_update(game_path, &settings)
    })
    .await
    .map_err(|error| format!("保存群服设置失败：{error}"))?
}

fn installed_miaonet_protocol_version(game_path: &Path) -> Result<[u16; 3], String> {
    let installed = get_installed_mods_sync(game_path.join("Mods").to_string_lossy().into_owned())
        .into_iter()
        .find(|item| item.name == "MiaoNet")
        .ok_or_else(|| "当前游戏目录中没有安装 MiaoNet+。".to_string())?;
    let stable_version = installed
        .version
        .split(['-', '+'])
        .next()
        .unwrap_or(&installed.version);
    let mut components = stable_version.split('.');
    let mut version = [0u16; 3];
    for component in &mut version {
        *component = components
            .next()
            .ok_or_else(|| format!("无法识别 MiaoNet+ 版本：{}", installed.version))?
            .parse::<u16>()
            .map_err(|_| format!("无法识别 MiaoNet+ 版本：{}", installed.version))?;
    }
    Ok(version)
}

const MIAONET_OAUTH_CALLBACK: &str = "http://localhost:21472/auth";
const MIAONET_OAUTH_CLIENT_ID: &str = "bN8BOz8IjLk981LFLckBq3XzA6fsDC0d";
const MIAONET_SERVER_HOST: &str = "main.server.celemiao.com";
const MIAONET_SERVER_PORT: u16 = 21473;
const MIAONET_HANDSHAKE_HEAD: [u8; 16] = [
    6, 3, 0, 1, 4, b'M', b'i', b'a', b'o', b'N', b'e', b't', b'+', 2, 0, 2,
];

struct MiaoNetOauthGuard;

impl Drop for MiaoNetOauthGuard {
    fn drop(&mut self) {
        #[cfg(target_os = "android")]
        if crate::android::finish_miaonet_auth().is_err() {
            crate::logging::warn(format_args!("MiaoNet authorization service cleanup failed"));
        }
        MIAONET_OAUTH_ACTIVE.store(false, Ordering::Release);
    }
}

fn miaonet_oauth_event(
    game_path: &Path,
    channel: &Channel<IpcEvent>,
    state: &str,
    detail: Option<&str>,
) {
    // Channel callbacks belong to the original WebView. Keep a snapshot so a
    // resumed/recreated page can recover even when a callback was not delivered.
    let revision = MIAONET_AUTHORIZATION_REVISION.fetch_add(1, Ordering::Relaxed) + 1;
    *MIAONET_AUTHORIZATION.lock() = Some((
        game_path.to_path_buf(),
        MiaoNetAuthorization {
            state: state.to_string(),
            detail: detail.map(str::to_string),
            revision,
        },
    ));
    crate::logging::info(format_args!("MiaoNet authorization stage: {state}"));
    send_event(
        channel,
        vec![
            serde_json::json!(state),
            serde_json::json!(detail),
            serde_json::json!(revision),
        ],
    );
}

fn make_miaonet_oauth_url(state: &str) -> Result<String, String> {
    let mut url = url::Url::parse("https://bbs.celemiao.com/oauth/authorize")
        .map_err(|error| format!("无法创建授权地址：{error}"))?;
    url.query_pairs_mut()
        .append_pair("client_id", MIAONET_OAUTH_CLIENT_ID)
        .append_pair("response_type", "code")
        .append_pair("redirect_uri", MIAONET_OAUTH_CALLBACK)
        .append_pair("scope", "celeste.read")
        .append_pair("state", state);
    Ok(url.into())
}

fn read_http_request(stream: &mut TcpStream) -> Result<String, String> {
    stream
        .set_read_timeout(Some(Duration::from_secs(10)))
        .map_err(|error| format!("设置回调读取超时失败：{error}"))?;
    let mut request = Vec::with_capacity(2048);
    let mut buffer = [0u8; 1024];
    while request.len() < 16 * 1024 {
        let count = stream
            .read(&mut buffer)
            .map_err(|error| format!("读取浏览器回调失败：{error}"))?;
        if count == 0 {
            break;
        }
        request.extend_from_slice(&buffer[..count]);
        if request.windows(4).any(|window| window == b"\r\n\r\n") {
            break;
        }
    }
    String::from_utf8(request).map_err(|_| "浏览器回调不是有效的 HTTP 请求。".to_string())
}

fn write_http_page(stream: &mut TcpStream, status: &str, title: &str, message: &str) {
    let body = miaonet_callback_page(title, message, cfg!(target_os = "android"));
    let response = format!(
        "HTTP/1.1 {status}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nCache-Control: no-store\r\nReferrer-Policy: no-referrer\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    let _ = stream.set_write_timeout(Some(Duration::from_secs(5)));
    let _ = stream.write_all(response.as_bytes());
    let _ = stream.flush();
}

fn parse_miaonet_callback_target(request: &str) -> Result<&str, String> {
    let request_line = request
        .lines()
        .next()
        .ok_or_else(|| "浏览器回调缺少请求行。".to_string())?;
    let mut parts = request_line.split_whitespace();
    if parts.next() != Some("GET") {
        return Err("浏览器回调使用了不支持的请求方式。".to_string());
    }
    parts
        .next()
        .ok_or_else(|| "浏览器回调缺少请求地址。".to_string())
}

fn take_u8(data: &[u8], offset: &mut usize) -> Result<u8, String> {
    let value = *data
        .get(*offset)
        .ok_or_else(|| "MiaoNet 返回了不完整的认证数据。".to_string())?;
    *offset += 1;
    Ok(value)
}

fn take_u16(data: &[u8], offset: &mut usize) -> Result<u16, String> {
    let bytes = data
        .get(*offset..*offset + 2)
        .ok_or_else(|| "MiaoNet 返回了不完整的认证数据。".to_string())?;
    *offset += 2;
    Ok(u16::from_le_bytes([bytes[0], bytes[1]]))
}

fn take_bytes<'a>(data: &'a [u8], offset: &mut usize, length: usize) -> Result<&'a [u8], String> {
    let bytes = data
        .get(*offset..*offset + length)
        .ok_or_else(|| "MiaoNet 返回了不完整的认证数据。".to_string())?;
    *offset += length;
    Ok(bytes)
}

fn parse_miaonet_handshake_ack(payload: &[u8]) -> Result<Vec<u8>, String> {
    let mut offset = 0;
    let result_type = take_u8(payload, &mut offset)?;
    let authentication_data = if take_u8(payload, &mut offset)? != 0 {
        let length = take_u16(payload, &mut offset)? as usize;
        Some(take_bytes(payload, &mut offset, length)?.to_vec())
    } else {
        None
    };
    let denied_reason = if take_u8(payload, &mut offset)? != 0 {
        let length = take_u16(payload, &mut offset)? as usize;
        Some(String::from_utf8_lossy(take_bytes(payload, &mut offset, length)?).into_owned())
    } else {
        None
    };

    if result_type != 0 {
        let fallback = match result_type {
            1 => "该账号当前无法使用 MiaoNet。",
            2 => "登录授权已过期，请重新授权。",
            3 => "授权码无效或已被使用，请重新授权。",
            _ => "MiaoNet 服务器认证失败，请稍后重试。",
        };
        return Err(denied_reason.unwrap_or_else(|| fallback.to_string()));
    }

    authentication_data
        .filter(|data| !data.is_empty())
        .ok_or_else(|| "MiaoNet 服务器没有返回可保存的登录信息。".to_string())
}

fn read_miaonet_initial_username(
    stream: &mut StreamOwned<ClientConnection, TcpStream>,
) -> Option<String> {
    stream
        .get_ref()
        .set_read_timeout(Some(Duration::from_secs(3)))
        .ok()?;
    let mut head = [0u8; 4];
    stream.read_exact(&mut head).ok()?;
    let payload_length = u16::from_le_bytes([head[0], head[1]]) as usize;
    let packet_type = u16::from_le_bytes([head[2], head[3]]);
    if packet_type != 1 || payload_length < 14 || payload_length > u16::MAX as usize {
        return None;
    }
    let mut payload = vec![0u8; payload_length];
    stream.read_exact(&mut payload).ok()?;
    let mut offset = 12;
    let name_length = take_u16(&payload, &mut offset).ok()? as usize;
    let name = String::from_utf8(
        take_bytes(&payload, &mut offset, name_length)
            .ok()?
            .to_vec(),
    )
    .ok()?;
    (!name.trim().is_empty()).then_some(name)
}

fn connect_miaonet_server() -> Result<TcpStream, String> {
    let addresses = (MIAONET_SERVER_HOST, MIAONET_SERVER_PORT)
        .to_socket_addrs()
        .map_err(|error| format!("解析 MiaoNet 服务器地址失败：{error}"))?;
    let mut last_error = None;
    for address in addresses {
        match TcpStream::connect_timeout(&address, Duration::from_secs(10)) {
            Ok(stream) => return Ok(stream),
            Err(error) => last_error = Some(error),
        }
    }
    Err(format!(
        "无法连接 MiaoNet 服务器：{}",
        last_error
            .map(|error| error.to_string())
            .unwrap_or_else(|| "没有可用的服务器地址".to_string())
    ))
}

fn exchange_miaonet_oauth_code(
    code: &str,
    protocol_version: [u16; 3],
) -> Result<(Vec<u8>, Option<String>), String> {
    let code_bytes = code.as_bytes();
    let code_length = u16::try_from(code_bytes.len()).map_err(|_| "授权码过长。".to_string())?;

    let tcp = connect_miaonet_server()?;
    tcp.set_read_timeout(Some(Duration::from_secs(12)))
        .map_err(|error| format!("设置 MiaoNet 读取超时失败：{error}"))?;
    tcp.set_write_timeout(Some(Duration::from_secs(12)))
        .map_err(|error| format!("设置 MiaoNet 写入超时失败：{error}"))?;
    let mut roots = RootCertStore::empty();
    roots.extend(webpki_roots::TLS_SERVER_ROOTS.iter().cloned());
    let config = ClientConfig::builder()
        .with_root_certificates(roots)
        .with_no_client_auth();
    let server_name = MIAONET_SERVER_HOST
        .try_into()
        .map_err(|_| "MiaoNet 服务器名称无效。".to_string())?;
    let connection = ClientConnection::new(Arc::new(config), server_name)
        .map_err(|error| format!("创建 MiaoNet TLS 连接失败：{error}"))?;
    let mut stream = StreamOwned::new(connection, tcp);

    stream
        .write_all(&MIAONET_HANDSHAKE_HEAD)
        .map_err(|error| format!("发送 MiaoNet 连接标识失败：{error}"))?;
    let version_bytes = [
        protocol_version[0].to_le_bytes()[0],
        protocol_version[0].to_le_bytes()[1],
        protocol_version[1].to_le_bytes()[0],
        protocol_version[1].to_le_bytes()[1],
        protocol_version[2].to_le_bytes()[0],
        protocol_version[2].to_le_bytes()[1],
    ];
    stream
        .write_all(&version_bytes)
        .map_err(|error| format!("发送 MiaoNet 协议版本失败：{error}"))?;
    let mut version_result = [0u8; 1];
    stream
        .read_exact(&mut version_result)
        .map_err(|error| format!("读取 MiaoNet 协议版本结果失败：{error}"))?;
    if version_result[0] == 0 {
        let mut server_version = [0u8; 6];
        stream
            .read_exact(&mut server_version)
            .map_err(|error| format!("读取 MiaoNet 服务器版本失败：{error}"))?;
        return Err(format!(
            "MiaoNet 协议版本不匹配，服务器需要 {}.{}.{}。",
            u16::from_le_bytes([server_version[0], server_version[1]]),
            u16::from_le_bytes([server_version[2], server_version[3]]),
            u16::from_le_bytes([server_version[4], server_version[5]])
        ));
    }

    let mut payload = Vec::with_capacity(code_bytes.len() + 6);
    payload.push(0); // 简体中文
    payload.push(1); // OAuth 授权码
    payload.extend_from_slice(&code_length.to_le_bytes());
    payload.extend_from_slice(code_bytes);
    payload.extend_from_slice(&0u16.to_le_bytes()); // 不声明额外网络 Mod
    let payload_length =
        u16::try_from(payload.len()).map_err(|_| "MiaoNet 握手数据过长。".to_string())?;
    stream
        .write_all(&payload_length.to_le_bytes())
        .and_then(|_| stream.write_all(&payload))
        .map_err(|error| format!("发送 MiaoNet 登录信息失败：{error}"))?;

    let mut ack_length_bytes = [0u8; 2];
    stream
        .read_exact(&mut ack_length_bytes)
        .map_err(|error| format!("读取 MiaoNet 认证结果失败：{error}"))?;
    let ack_length = u16::from_le_bytes(ack_length_bytes) as usize;
    let mut ack = vec![0u8; ack_length];
    stream
        .read_exact(&mut ack)
        .map_err(|error| format!("读取 MiaoNet 认证数据失败：{error}"))?;
    let authentication_data = parse_miaonet_handshake_ack(&ack)?;
    let username = read_miaonet_initial_username(&mut stream);
    Ok((authentication_data, username))
}

fn encrypt_miaonet_token(authentication_data: &[u8]) -> Result<String, String> {
    #[cfg(target_os = "windows")]
    let user_name = std::env::var("USERNAME").unwrap_or_else(|_| whoami::username());
    #[cfg(not(target_os = "windows"))]
    let user_name = whoami::username();

    #[cfg(target_os = "windows")]
    let machine_name = match std::env::var("COMPUTERNAME") {
        Ok(name) => Ok(name),
        Err(_) => hostname::get()
            .map(|name| name.to_string_lossy().into_owned())
            .map_err(|error| error.to_string()),
    };
    #[cfg(not(target_os = "windows"))]
    let machine_name = hostname::get()
        .map(|name| name.to_string_lossy().into_owned())
        .map_err(|error| error.to_string());
    let machine_name = machine_name.map_err(|error| format!("读取计算机名称失败：{error}"))?;
    let environment = format!("{user_name}@{machine_name}");
    let mut key_and_iv = [0u8; 48];
    pbkdf2_hmac::<Sha256>(
        environment.as_bytes(),
        b"MiaoNet.TokenDataSalt",
        12,
        &mut key_and_iv,
    );
    let (key, iv) = key_and_iv.split_at(32);
    let mut buffer = vec![0u8; authentication_data.len() + 16];
    buffer[..authentication_data.len()].copy_from_slice(authentication_data);
    let encrypted = cbc::Encryptor::<Aes256>::new_from_slices(key, iv)
        .map_err(|_| "创建 MiaoNet 登录信息加密器失败。".to_string())?
        .encrypt_padded_mut::<Pkcs7>(&mut buffer, authentication_data.len())
        .map_err(|_| "加密 MiaoNet 登录信息失败。".to_string())?;
    Ok(general_purpose::STANDARD.encode(encrypted))
}

fn remove_yaml_property(mapping: &mut serde_yaml::Mapping, name: &str) {
    let keys = mapping
        .keys()
        .filter(|key| {
            key.as_str()
                .is_some_and(|key| key.eq_ignore_ascii_case(name))
        })
        .cloned()
        .collect::<Vec<_>>();
    for key in keys {
        mapping.remove(&key);
    }
}

fn save_miaonet_login(
    game_path: &Path,
    authentication_data: &[u8],
    username: Option<&str>,
) -> Result<(), String> {
    let settings_path = miaonet_settings_path(game_path)?;
    save_miaonet_login_at_path(&settings_path, authentication_data, username)
}

fn miaonet_callback_page(title: &str, message: &str, android: bool) -> String {
    fn escape(value: &str) -> String {
        value
            .replace('&', "&amp;")
            .replace('<', "&lt;")
            .replace('>', "&gt;")
            .replace('"', "&quot;")
            .replace('\'', "&#39;")
    }
    let title = escape(title);
    let message = escape(message);
    // A user-activated wake-up link, never an OAuth credential transport.
    let return_link = if android {
        "<p><a href=\"celemod-auth://return\">返回 CeleMod</a></p>"
    } else {
        ""
    };
    format!(
        "<!doctype html><html lang=\"zh-CN\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\"><title>{title}</title><style>body{{margin:0;background:#101114;color:#eee;font:16px system-ui,-apple-system,sans-serif;display:grid;min-height:100vh;place-items:center}}main{{max-width:520px;padding:32px;text-align:center;overflow-wrap:anywhere}}h1{{font-size:24px}}p{{color:#aeb2ba;line-height:1.7}}a{{display:inline-block;padding:14px 24px;color:#fff;background:#365caa;border-radius:8px}}</style></head><body><main><h1>{title}</h1><p>{message}</p>{return_link}</main></body></html>"
    )
}

fn save_miaonet_login_at_path(
    settings_path: &Path,
    authentication_data: &[u8],
    username: Option<&str>,
) -> Result<(), String> {
    let mut settings = read_miaonet_settings_document(&settings_path)?;
    let serde_yaml::Value::Mapping(mapping) = &mut settings else {
        return Err("MiaoNet 设置文件格式不正确。".to_string());
    };

    remove_yaml_property(mapping, "TokenDataEncrypted");
    remove_yaml_property(mapping, "LastName");
    mapping.insert(
        serde_yaml::Value::String("TokenDataEncrypted".to_string()),
        serde_yaml::Value::String(encrypt_miaonet_token(authentication_data)?),
    );
    if let Some(username) = username.filter(|name| !name.trim().is_empty()) {
        mapping.insert(
            serde_yaml::Value::String("LastName".to_string()),
            serde_yaml::Value::String(username.to_string()),
        );
    }

    let serialized = serde_yaml::to_string(&settings)
        .map_err(|error| format!("保存 MiaoNet 设置失败：{error}"))?;
    let directory = settings_path
        .parent()
        .ok_or_else(|| "MiaoNet 设置路径无效。".to_string())?;
    fs::create_dir_all(directory).map_err(|error| format!("创建 MiaoNet 设置目录失败：{error}"))?;
    fs::write(&settings_path, serialized).map_err(|error| format!("写入 MiaoNet 设置失败：{error}"))
}

fn run_miaonet_oauth_listener(
    listeners: Vec<TcpListener>,
    expected_state: &str,
    game_path: &Path,
    protocol_version: [u16; 3],
    on_event: &Channel<IpcEvent>,
    timeout: Duration,
) -> Result<(), String> {
    let deadline = Instant::now() + timeout;
    while Instant::now() < deadline {
        let mut connection = None;
        for listener in &listeners {
            match listener.accept() {
                Ok(accepted) => {
                    connection = Some(accepted);
                    break;
                }
                Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {}
                Err(error) => return Err(format!("接收浏览器授权回调失败：{error}")),
            }
        }
        let Some((mut stream, _)) = connection else {
            std::thread::sleep(Duration::from_millis(80));
            continue;
        };

        let request = match read_http_request(&mut stream) {
            Ok(request) => request,
            Err(error) => {
                write_http_page(&mut stream, "400 Bad Request", "授权请求无效", &error);
                continue;
            }
        };
        let target = match parse_miaonet_callback_target(&request) {
            Ok(target) => target,
            Err(error) => {
                write_http_page(&mut stream, "400 Bad Request", "授权请求无效", &error);
                continue;
            }
        };
        let callback_url = match url::Url::parse(&format!("http://localhost{target}")) {
            Ok(url) => url,
            Err(_) => {
                write_http_page(
                    &mut stream,
                    "400 Bad Request",
                    "授权请求无效",
                    "回调地址格式不正确。",
                );
                continue;
            }
        };
        if callback_url.path() != "/auth" {
            write_http_page(
                &mut stream,
                "404 Not Found",
                "页面不存在",
                "请返回 CeleMod 重新开始授权。",
            );
            continue;
        }
        let parameters = callback_url.query_pairs().collect::<HashMap<_, _>>();
        if parameters.get("state").map(|state| state.as_ref()) != Some(expected_state) {
            crate::logging::warn(format_args!("MiaoNet callback rejected: state mismatch"));
            write_http_page(
                &mut stream,
                "400 Bad Request",
                "授权请求已失效",
                "请返回 CeleMod 重新开始授权。",
            );
            continue;
        }
        if let Some(error) = parameters.get("error") {
            let detail = parameters
                .get("error_description")
                .map(|value| value.as_ref())
                .unwrap_or(error.as_ref());
            write_http_page(
                &mut stream,
                "400 Bad Request",
                "未完成授权",
                "你可以关闭此页面并返回 CeleMod 重试。",
            );
            return Err(format!("论坛未完成授权：{detail}"));
        }
        let Some(code) = parameters.get("code") else {
            crate::logging::warn(format_args!("MiaoNet callback rejected: missing code"));
            write_http_page(
                &mut stream,
                "400 Bad Request",
                "授权请求无效",
                "论坛没有返回授权码，请返回 CeleMod 重试。",
            );
            continue;
        };

        // Do not claim success before exchange/save. Otherwise any later error
        // is invisible in the browser and may be lost with a suspended WebView.
        miaonet_oauth_event(game_path, on_event, "exchanging_code", None);
        let result = exchange_miaonet_oauth_code(code.as_ref(), protocol_version).and_then(
            |(authentication_data, username)| {
                // The game may have been started while the browser was open.
                ensure_miaonet_game_stopped(game_path)?;
                miaonet_oauth_event(game_path, on_event, "saving_token", None);
                save_miaonet_login(game_path, &authentication_data, username.as_deref())
            },
        );
        match result {
            Ok(()) => {
                miaonet_oauth_event(game_path, on_event, "complete", None);
                write_http_page(
                    &mut stream,
                    "200 OK",
                    "MiaoNet+ 登录成功",
                    "登录信息已保存。请返回 CeleMod，群服页面会自动更新。不要刷新此授权页面。",
                );
                return Ok(());
            }
            Err(error) => {
                write_http_page(
                    &mut stream,
                    "502 Bad Gateway",
                    "MiaoNet+ 登录未完成",
                    &error,
                );
                return Err(error);
            }
        }
    }
    Err("等待浏览器授权超时，请重新开始。".to_string())
}

#[tauri::command]
async fn start_miaonet_oauth(game_path: String, on_event: Channel<IpcEvent>) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || start_miaonet_oauth_impl(game_path, on_event))
        .await
        .map_err(|error| format!("启动群服授权失败：{error}"))?
}

fn start_miaonet_oauth_impl(game_path: String, on_event: Channel<IpcEvent>) -> Result<(), String> {
    let game_path = PathBuf::from(normalize_game_path_impl(&game_path));
    ensure_miaonet_game_stopped(&game_path)?;
    let protocol_version = installed_miaonet_protocol_version(&game_path)?;
    if MIAONET_OAUTH_ACTIVE
        .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
        .is_err()
    {
        return Err("已有一个 MiaoNet 授权流程正在进行。".to_string());
    }

    let listener = match TcpListener::bind(("127.0.0.1", 21472)) {
        Ok(listener) => listener,
        Err(error) => {
            MIAONET_OAUTH_ACTIVE.store(false, Ordering::Release);
            return Err(format!("无法启动本地授权回调（端口 21472）：{error}"));
        }
    };
    if let Err(error) = listener.set_nonblocking(true) {
        MIAONET_OAUTH_ACTIVE.store(false, Ordering::Release);
        return Err(format!("无法配置本地授权回调：{error}"));
    }

    let mut listeners = vec![listener];
    // localhost may resolve to ::1 in mobile browsers. Only bind loopback.
    if let Ok(listener) = TcpListener::bind(("::1", 21472)) {
        if listener.set_nonblocking(true).is_ok() {
            listeners.push(listener);
        }
    }

    let mut random = [0u8; 32];
    rand::thread_rng().fill_bytes(&mut random);
    let state = general_purpose::URL_SAFE_NO_PAD.encode(random);
    let authorization_url = match make_miaonet_oauth_url(&state) {
        Ok(url) => url,
        Err(error) => {
            MIAONET_OAUTH_ACTIVE.store(false, Ordering::Release);
            return Err(error);
        }
    };

    std::thread::spawn(move || {
        let _guard = MiaoNetOauthGuard;
        miaonet_oauth_event(&game_path, &on_event, "waiting_browser", None);
        // Use the platform-aware opener: Android launches an ACTION_VIEW intent,
        // not the desktop opener's subprocess (which can fail with os error 13).
        #[cfg(target_os = "android")]
        let open_result =
            crate::android::open_miaonet_auth(&authorization_url).map_err(|e| e.to_string());
        #[cfg(not(target_os = "android"))]
        let open_result = open_url_impl(authorization_url);
        if let Err(error) = open_result {
            let message = logged_error(format!("无法打开系统浏览器：{error}"));
            miaonet_oauth_event(&game_path, &on_event, "failed", Some(&message));
            return;
        }
        if let Err(error) = run_miaonet_oauth_listener(
            listeners,
            &state,
            &game_path,
            protocol_version,
            &on_event,
            Duration::from_secs(300),
        ) {
            logged_error(format!("MiaoNet OAuth 失败：{error}"));
            miaonet_oauth_event(&game_path, &on_event, "failed", Some(&error));
        }
    });
    Ok(())
}

fn send_event(channel: &Channel<IpcEvent>, args: Vec<IpcEvent>) {
    let _ = channel.send(IpcEvent::Array(args));
}

fn logged_error(message: impl Into<String>) -> String {
    let message = message.into();
    crate::logging::error(format_args!("{message}"));
    message
}

#[cfg(target_os = "macos")]
fn apply_macos_vibrancy(window: &tauri::WebviewWindow) -> Result<(), String> {
    use window_vibrancy::{NSVisualEffectMaterial, NSVisualEffectState, apply_vibrancy};

    apply_vibrancy(
        window,
        NSVisualEffectMaterial::Titlebar,
        Some(NSVisualEffectState::FollowsWindowActiveState),
        None,
    )
    .map_err(|error| format!("failed to apply macOS vibrancy: {error}"))
}

#[cfg(target_os = "windows")]
fn set_legacy_windows_acrylic_for_hwnd(
    hwnd: winapi::shared::windef::HWND,
    enabled: bool,
) -> Result<(), String> {
    use std::ffi::c_void;
    use winapi::{
        shared::{minwindef::BOOL, windef::HWND},
        um::libloaderapi::{GetModuleHandleA, GetProcAddress},
    };

    #[repr(C)]
    struct AccentPolicy {
        state: i32,
        flags: i32,
        gradient_color: u32,
        animation_id: i32,
    }

    #[repr(C)]
    struct WindowCompositionAttributeData {
        attribute: i32,
        data: *mut c_void,
        size: usize,
    }

    type SetWindowCompositionAttribute =
        unsafe extern "system" fn(HWND, *mut WindowCompositionAttributeData) -> BOOL;

    const WCA_ACCENT_POLICY: i32 = 19;
    const ACCENT_DISABLED: i32 = 0;
    const ACCENT_ENABLE_ACRYLIC_BLUR_BEHIND: i32 = 4;

    unsafe {
        let user32 = GetModuleHandleA(c"user32.dll".as_ptr());
        if user32.is_null() {
            return Err("failed to load user32.dll".into());
        }

        let proc = GetProcAddress(user32, c"SetWindowCompositionAttribute".as_ptr());
        if proc.is_null() {
            return Err("SetWindowCompositionAttribute is unavailable".into());
        }

        let set_window_composition_attribute: SetWindowCompositionAttribute =
            std::mem::transmute(proc);
        let mut policy = AccentPolicy {
            state: if enabled {
                ACCENT_ENABLE_ACRYLIC_BLUR_BEHIND
            } else {
                ACCENT_DISABLED
            },
            flags: 0,
            // The alpha byte is the persistent dark mask used by the legacy UI.
            gradient_color: if enabled { 0x9905_0505 } else { 0 },
            animation_id: 0,
        };
        let mut data = WindowCompositionAttributeData {
            attribute: WCA_ACCENT_POLICY,
            data: (&mut policy as *mut AccentPolicy).cast(),
            size: std::mem::size_of::<AccentPolicy>(),
        };

        if set_window_composition_attribute(hwnd, &mut data) == 0 {
            return Err("SetWindowCompositionAttribute failed".into());
        }
    }

    Ok(())
}

#[cfg(target_os = "windows")]
fn set_legacy_windows_acrylic(window: &tauri::WebviewWindow, enabled: bool) -> Result<(), String> {
    use winapi::shared::windef::HWND;

    let hwnd = window
        .hwnd()
        .map_err(|error| format!("failed to get the Windows window handle: {error}"))?
        .0 as HWND;
    set_legacy_windows_acrylic_for_hwnd(hwnd, enabled)
}

#[cfg(target_os = "windows")]
fn is_windows_10() -> bool {
    use winapi::{
        shared::minwindef::DWORD,
        um::{
            libloaderapi::{GetModuleHandleA, GetProcAddress},
            winnt::RTL_OSVERSIONINFOW,
        },
    };

    type RtlGetVersion = unsafe extern "system" fn(*mut RTL_OSVERSIONINFOW) -> i32;

    unsafe {
        let ntdll = GetModuleHandleA(c"ntdll.dll".as_ptr());
        if ntdll.is_null() {
            return false;
        }
        let proc = GetProcAddress(ntdll, c"RtlGetVersion".as_ptr());
        if proc.is_null() {
            return false;
        }

        let rtl_get_version: RtlGetVersion = std::mem::transmute(proc);
        let mut version: RTL_OSVERSIONINFOW = std::mem::zeroed();
        version.dwOSVersionInfoSize = std::mem::size_of::<RTL_OSVERSIONINFOW>() as DWORD;
        rtl_get_version(&mut version) >= 0
            && version.dwMajorVersion == 10
            && version.dwBuildNumber < 22_000
    }
}

#[cfg(target_os = "windows")]
unsafe extern "system" fn windows_move_resize_subclass_proc(
    hwnd: winapi::shared::windef::HWND,
    message: winapi::shared::minwindef::UINT,
    wparam: winapi::shared::minwindef::WPARAM,
    lparam: winapi::shared::minwindef::LPARAM,
    subclass_id: winapi::shared::basetsd::UINT_PTR,
    _ref_data: winapi::shared::basetsd::DWORD_PTR,
) -> winapi::shared::minwindef::LRESULT {
    use winapi::um::{
        commctrl::{DefSubclassProc, RemoveWindowSubclass},
        winuser::{WM_ENTERSIZEMOVE, WM_EXITSIZEMOVE, WM_NCDESTROY},
    };

    match message {
        WM_ENTERSIZEMOVE => {
            if WINDOWS_ACRYLIC_ENABLED.load(Ordering::Acquire)
                && !WINDOWS_ACRYLIC_SUSPENDED_FOR_MOVE_RESIZE.swap(true, Ordering::AcqRel)
                && set_legacy_windows_acrylic_for_hwnd(hwnd, false).is_err()
            {
                WINDOWS_ACRYLIC_SUSPENDED_FOR_MOVE_RESIZE.store(false, Ordering::Release);
            }
        }
        WM_EXITSIZEMOVE => {
            if WINDOWS_ACRYLIC_SUSPENDED_FOR_MOVE_RESIZE.swap(false, Ordering::AcqRel)
                && WINDOWS_ACRYLIC_ENABLED.load(Ordering::Acquire)
            {
                let _ = set_legacy_windows_acrylic_for_hwnd(hwnd, true);
            }
        }
        WM_NCDESTROY => {
            WINDOWS_ACRYLIC_SUSPENDED_FOR_MOVE_RESIZE.store(false, Ordering::Release);
            unsafe {
                RemoveWindowSubclass(hwnd, Some(windows_move_resize_subclass_proc), subclass_id);
            }
        }
        _ => {}
    }

    unsafe { DefSubclassProc(hwnd, message, wparam, lparam) }
}

#[cfg(target_os = "windows")]
fn install_windows_move_resize_acrylic_workaround(
    window: &tauri::WebviewWindow,
) -> Result<(), String> {
    use winapi::{shared::windef::HWND, um::commctrl::SetWindowSubclass};

    if !is_windows_10() {
        return Ok(());
    }

    const SUBCLASS_ID: usize = 0x4345_4C45;
    let hwnd = window
        .hwnd()
        .map_err(|error| format!("failed to get the Windows window handle: {error}"))?
        .0 as HWND;
    let installed = unsafe {
        SetWindowSubclass(
            hwnd,
            Some(windows_move_resize_subclass_proc),
            SUBCLASS_ID,
            0,
        )
    };
    if installed == 0 {
        Err("failed to install the Windows 10 acrylic move/resize workaround".into())
    } else {
        Ok(())
    }
}

#[cfg(target_os = "windows")]
fn apply_windows_vibrancy(window: &tauri::WebviewWindow) -> Result<(), String> {
    use window_vibrancy::apply_mica;

    set_legacy_windows_acrylic(window, true).or_else(|acrylic_error| {
        apply_mica(window, Some(true)).map_err(|mica_error| {
            format!(
                "failed to apply Windows acrylic ({acrylic_error}); Mica fallback also failed: {mica_error}"
            )
        })
    })
}

#[cfg(target_os = "windows")]
fn clear_windows_vibrancy(window: &tauri::WebviewWindow) -> Result<(), String> {
    use window_vibrancy::{clear_acrylic, clear_mica};

    let legacy_acrylic_result = set_legacy_windows_acrylic(window, false);
    let mica_result = clear_mica(window);
    let acrylic_result = clear_acrylic(window);
    match (legacy_acrylic_result, mica_result, acrylic_result) {
        (Ok(()), _, _) | (_, Ok(()), _) | (_, _, Ok(())) => Ok(()),
        (Err(legacy_acrylic_error), Err(mica_error), Err(acrylic_error)) => Err(format!(
            "failed to clear legacy Windows acrylic ({legacy_acrylic_error}); Mica cleanup failed ({mica_error}); modern acrylic cleanup also failed: {acrylic_error}"
        )),
    }
}

#[tauri::command]
async fn set_window_vibrancy(window: tauri::WebviewWindow, enabled: bool) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        run_on_window_main_thread(&window, move |window| {
            if enabled {
                apply_macos_vibrancy(&window)
            } else {
                window_vibrancy::clear_vibrancy(&window)
                    .map(|_| ())
                    .map_err(|error| format!("failed to clear macOS vibrancy: {error}"))
            }
        })
        .await
    }

    #[cfg(target_os = "windows")]
    {
        WINDOWS_ACRYLIC_ENABLED.store(enabled, Ordering::Release);
        if enabled && WINDOWS_ACRYLIC_SUSPENDED_FOR_MOVE_RESIZE.load(Ordering::Acquire) {
            return Ok(());
        }
        run_on_window_main_thread(&window, move |window| {
            if enabled {
                apply_windows_vibrancy(&window)
            } else {
                clear_windows_vibrancy(&window)
            }
        })
        .await
    }

    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let _ = (window, enabled);
        Ok(())
    }
}

fn compare_version(a: &str, b: &str) -> i32 {
    let a_parts: Vec<&str> = a.split('.').collect();
    let b_parts: Vec<&str> = b.split('.').collect();
    for i in 0..std::cmp::max(a_parts.len(), b_parts.len()) {
        let a_part = a_parts.get(i).unwrap_or(&"0");
        let b_part = b_parts.get(i).unwrap_or(&"0");
        if a_part == b_part {
            continue;
        }
        let a_number = a_part.parse::<i64>().unwrap_or(0);
        let b_number = b_part.parse::<i64>().unwrap_or(0);
        if a_number > b_number {
            return 1;
        } else {
            return -1;
        }
    }
    0
}

fn read_mod_yaml_bytes(path: &Path) -> anyhow::Result<Vec<u8>> {
    let zipfile = std::fs::File::open(path)?;
    let mut archive = zip::ZipArchive::new(zipfile)?;
    let everest_name = archive
        .file_names()
        .find(|name| name == &"everest.yaml" || name == &"everest.yml")
        .context("Failed to find everest.yaml")?
        .to_string();

    let mut file = archive
        .by_name(&everest_name)
        .context("Failed to get everest.yaml")?;
    let mut buffer = Vec::new();
    file.read_to_end(&mut buffer)?;
    Ok(buffer)
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "PascalCase")]
struct EverestModDependency {
    name: Option<String>,
    version: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "PascalCase")]
struct EverestModMetadata {
    name: Option<String>,
    version: Option<String>,
    dependencies: Option<Vec<EverestModDependency>>,
    optional_dependencies: Option<Vec<EverestModDependency>>,
    #[serde(rename = "DLL")]
    dll: Option<String>,
}

fn parse_mod_yaml_document(content: &str) -> Result<Vec<EverestModMetadata>, serde_yaml::Error> {
    serde_yaml::from_str(content)
}

fn parse_mod_yaml(path: &Path) -> anyhow::Result<Vec<EverestModMetadata>> {
    use strip_bom::StripBom;
    let buffer = read_mod_yaml_bytes(path)?;
    Ok(parse_mod_yaml_document(
        String::from_utf8(buffer)?.strip_bom(),
    )?)
}

fn extract_mod_for_yaml(path: &Path) -> anyhow::Result<Vec<EverestModMetadata>> {
    use std::io::Write;
    use strip_bom::StripBom;

    let buffer = read_mod_yaml_bytes(path)?;
    let cache_dir = path
        .parent()
        .context("Mod archive has no parent folder")?
        .parent()
        .context("Mods folder has no parent folder")?
        .join("celemod_yaml_cache");
    std::fs::create_dir_all(&cache_dir)?;

    let mut file =
        std::fs::File::create(cache_dir.join(path.with_extension("yaml").file_name().unwrap()))?;
    file.write_all(&buffer)?;
    Ok(parse_mod_yaml_document(
        String::from_utf8(buffer)?.strip_bom(),
    )?)
}

fn is_valid_zip_archive(path: &Path) -> bool {
    std::fs::File::open(path)
        .ok()
        .and_then(|file| zip::ZipArchive::new(file).ok())
        .is_some()
}

fn get_invalid_zip_mod_files_sync(mods_folder_path: &str) -> Vec<String> {
    let Ok(entries) = fs::read_dir(mods_folder_path) else {
        return Vec::new();
    };

    entries
        .filter_map(|entry| entry.ok())
        .filter(|entry| entry.file_type().map(|v| v.is_file()).unwrap_or(false))
        .filter(|entry| {
            entry
                .path()
                .extension()
                .map(|v| v == "zip")
                .unwrap_or(false)
        })
        .filter(|entry| !is_valid_zip_archive(&entry.path()))
        .filter_map(|entry| entry.file_name().into_string().ok())
        .collect()
}

#[derive(Debug, Serialize, Clone)]
struct FullModCheckIssue {
    file: String,
    error: String,
}

#[derive(Debug, Serialize)]
struct FullModCheckProgress {
    current: usize,
    total: usize,
    file: String,
    done: bool,
    issues: Vec<FullModCheckIssue>,
}

fn get_zip_mod_entries(mods_folder_path: &str) -> Vec<fs::DirEntry> {
    let Ok(entries) = fs::read_dir(mods_folder_path) else {
        return Vec::new();
    };

    entries
        .filter_map(|entry| entry.ok())
        .filter(|entry| entry.file_type().map(|v| v.is_file()).unwrap_or(false))
        .filter(|entry| {
            entry
                .path()
                .extension()
                .map(|v| v.eq_ignore_ascii_case("zip"))
                .unwrap_or(false)
        })
        .collect()
}

fn check_zip_mod_file_content(path: &Path) -> anyhow::Result<()> {
    let file = fs::File::open(path)?;
    let mut archive = zip::ZipArchive::new(file)?;
    let mut buffer = vec![0_u8; 64 * 1024];

    for index in 0..archive.len() {
        let mut entry = archive.by_index(index)?;
        loop {
            let read = entry.read(&mut buffer)?;
            if read == 0 {
                break;
            }
        }
    }

    Ok(())
}

fn check_all_mod_contents_sync(
    mods_folder_path: &str,
    progress_callback: &mut dyn FnMut(FullModCheckProgress),
) {
    let entries = get_zip_mod_entries(mods_folder_path);
    let total = entries.len();
    let mut issues = Vec::new();

    progress_callback(FullModCheckProgress {
        current: 0,
        total,
        file: String::new(),
        done: total == 0,
        issues: Vec::new(),
    });

    if total == 0 {
        return;
    }

    for (index, entry) in entries.into_iter().enumerate() {
        let path = entry.path();
        let file_name = entry.file_name().to_string_lossy().to_string();
        if let Err(err) = check_zip_mod_file_content(&path) {
            issues.push(FullModCheckIssue {
                file: file_name.clone(),
                error: format!("{err:#}"),
            });
        }

        progress_callback(FullModCheckProgress {
            current: index + 1,
            total,
            file: file_name,
            done: index + 1 == total,
            issues: if index + 1 == total {
                issues.clone()
            } else {
                Vec::new()
            },
        });
    }
}

fn delete_mod_files_sync(mods_folder_path: &str, file_names: &[String]) -> anyhow::Result<()> {
    for file_name in file_names {
        let safe_name = Path::new(file_name)
            .file_name()
            .context("Invalid mod file name")?;
        let path = Path::new(mods_folder_path).join(safe_name);
        if path.exists() {
            if path.is_dir() {
                fs::remove_dir_all(path)?;
            } else {
                fs::remove_file(path)?;
            }
        }
    }
    Ok(())
}

fn download_mod_archive_with_cancel(
    url: &str,
    dest: &str,
    progress_callback: &mut dyn FnMut(DownloadCallbackInfo),
    multi_thread: bool,
    cancel_flag: &Arc<AtomicBool>,
    pause_flag: &Arc<AtomicBool>,
) -> anyhow::Result<Vec<EverestModMetadata>> {
    let destination = Path::new(dest);
    let destination_lock = DOWNLOAD_DESTINATION_LOCKS
        .lock()
        .unwrap()
        .entry(dest.to_string())
        .or_insert_with(|| Arc::new(Mutex::new(())))
        .clone();
    let _destination_guard = loop {
        match destination_lock.try_lock() {
            Ok(guard) => break guard,
            Err(std::sync::TryLockError::WouldBlock) => {
                if cancel_flag.load(Ordering::Relaxed) {
                    bail!("Download canceled");
                }
                std::thread::sleep(std::time::Duration::from_millis(50));
            }
            Err(std::sync::TryLockError::Poisoned(error)) => break error.into_inner(),
        }
    };
    let temporary = mod_download_sidecar_path(destination);

    let result: anyhow::Result<Vec<EverestModMetadata>> = try {
        ureq::download_file_to_path_with_progress(
            url,
            temporary.to_string_lossy().as_ref(),
            progress_callback,
            multi_thread,
            cancel_flag,
            pause_flag,
        )?;

        commit_downloaded_mod_archive(&temporary, destination)?
    };

    result
}

fn mod_download_sidecar_path(destination: &Path) -> PathBuf {
    let mut temporary_name = destination.as_os_str().to_os_string();
    temporary_name.push(".celemod");
    PathBuf::from(temporary_name)
}

fn replace_mod_archive(temporary: &Path, destination: &Path) -> anyhow::Result<()> {
    if !destination.exists() {
        fs::rename(temporary, destination).with_context(|| {
            format!("Failed to finish Mod archive at {}", destination.display())
        })?;
        return Ok(());
    }

    let unique = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    let mut backup_name = destination.as_os_str().to_os_string();
    backup_name.push(format!(".celemod-backup-{}-{unique}", std::process::id()));
    let backup = PathBuf::from(backup_name);

    fs::rename(destination, &backup).with_context(|| {
        format!(
            "Failed to stage existing Mod archive at {}",
            destination.display()
        )
    })?;
    if let Err(error) = fs::rename(temporary, destination) {
        let restore_error = fs::rename(&backup, destination).err();
        return match restore_error {
            Some(restore_error) => Err(anyhow::anyhow!(
                "Failed to replace Mod archive at {}: {error}; also failed to restore the previous archive: {restore_error}",
                destination.display()
            )),
            None => Err(error).with_context(|| {
                format!(
                    "Failed to replace Mod archive at {}; the previous archive was restored",
                    destination.display()
                )
            }),
        };
    }
    if let Err(error) = fs::remove_file(&backup) {
        crate::logging::warn(format_args!(
            "Failed to remove Mod update backup {}: {error}",
            backup.display()
        ));
    }
    Ok(())
}

fn commit_downloaded_mod_archive(
    temporary: &Path,
    destination: &Path,
) -> anyhow::Result<Vec<EverestModMetadata>> {
    if !is_valid_zip_archive(temporary) {
        bail!("Downloaded file is not a valid zip archive");
    }

    // Parse the metadata before touching the installed archive. A corrupt or
    // incomplete update must never remove the currently working Mod.
    let metadata_entries = parse_mod_yaml(temporary)?;
    replace_mod_archive(temporary, destination)?;

    // The cache is only an optimization. The archive has already been fully
    // validated, so a cache write failure should not turn a successful update
    // into a destructive retry path.
    if let Err(error) = extract_mod_for_yaml(destination) {
        crate::logging::warn(format_args!(
            "Failed to refresh Mod metadata cache for {}: {error:#}",
            destination.display()
        ));
    }
    Ok(metadata_entries)
}

fn cleanup_mod_download_temp_files_impl(mods_dir: &Path) -> anyhow::Result<usize> {
    if !mods_dir.is_dir() {
        return Ok(0);
    }

    let mut removed = 0;
    for entry in fs::read_dir(mods_dir)? {
        let entry = entry?;
        if !entry.file_type()?.is_file() {
            continue;
        }
        let file_name = entry.file_name().to_string_lossy().to_ascii_lowercase();
        if !file_name.ends_with(".zip.celemod") {
            continue;
        }
        fs::remove_file(entry.path())?;
        removed += 1;
    }
    Ok(removed)
}

fn cleanup_game_mod_download_temp_files(game_path: &Path) -> anyhow::Result<usize> {
    cleanup_mod_download_temp_files_impl(&normalize_game_path_buf(game_path).join("Mods"))
}

#[derive(Debug, Serialize, Deserialize)]
struct ModDependency {
    name: String,
    version: String,
    optional: bool,
}
#[derive(Debug, Serialize, Deserialize)]
struct LocalMod {
    game_banana_id: i64,
    name: String,
    deps: Vec<ModDependency>,
    version: String,
    file: String,
    size: u64,
    modified_at: u64,
    is_directory: bool,
}

fn modified_at_millis(metadata: &fs::Metadata) -> u64 {
    metadata
        .modified()
        .ok()
        .and_then(|value| value.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|value| value.as_millis() as u64)
        .unwrap_or_default()
}

/// Resolves the type of a `Mods` folder entry, following symlinks.
///
/// `DirEntry::file_type` reports the link itself, so a Mod installed as a
/// symlinked folder (a convenient setup while iterating on a skin) would look
/// like a plain file and be dropped from the installed Mod list. Classify the
/// entry by its link target instead, so those Mods stay manageable.
fn resolved_entry_file_type(entry: &fs::DirEntry) -> Option<fs::FileType> {
    let file_type = entry.file_type().ok()?;
    if !file_type.is_symlink() {
        return Some(file_type);
    }
    fs::metadata(entry.path())
        .ok()
        .map(|metadata| metadata.file_type())
}

fn mod_path_stats(path: &Path) -> anyhow::Result<(u64, u64)> {
    // Follow symlinks so a linked Mod reports its target's stats instead of the
    // link's own byte length.
    let metadata = fs::metadata(path).context("Failed to read Mod metadata")?;
    // Directory Mods can contain tens of thousands of map/assets files.  A
    // recursive size walk makes every installed-Mod IPC scan needlessly slow,
    // so directory size is intentionally reported as zero.  Keep only the
    // directory's own mtime; it is cheap and still useful for display/sorting.
    let size = if metadata.is_dir() { 0 } else { metadata.len() };
    Ok((size, modified_at_millis(&metadata)))
}

fn read_to_string_bom(path: &Path) -> anyhow::Result<String> {
    use std::io::Read;
    let mut file = std::fs::File::open(path)?;
    let mut bytes = Vec::new();
    file.read_to_end(&mut bytes)?;
    let bytes = bytes
        .strip_prefix("\u{feff}".as_bytes())
        .unwrap_or(bytes.as_slice());
    Ok(String::from_utf8(bytes.to_vec())?)
}

fn parse_version(mod_version: Option<&str>) -> String {
    let v_str = mod_version.unwrap_or("1.0.0");
    let start_idx = v_str.find(|c: char| c.is_ascii_digit()).unwrap_or(0);
    let trimmed = &v_str[start_idx..];

    if !trimmed.is_empty() && trimmed.chars().next().unwrap().is_ascii_digit() {
        trimmed.to_string()
    } else {
        "1.0.0".to_string()
    }
}

fn parse_mod_dependencies(metadata: &EverestModMetadata) -> Vec<ModDependency> {
    let mut dependencies = Vec::new();
    for (items, optional) in [
        (&metadata.dependencies, false),
        (&metadata.optional_dependencies, true),
    ] {
        let Some(items) = items else {
            continue;
        };
        for dependency in items {
            let Some(name) = dependency.name.as_ref() else {
                continue;
            };
            dependencies.push(ModDependency {
                name: name.clone(),
                version: parse_version(dependency.version.as_deref()),
                optional,
            });
        }
    }
    dependencies
}

fn get_installed_mods_sync_with_catalog(
    mods_folder_path: String,
    mod_data: Option<Arc<HashMap<String, everest::ModInfoCached>>>,
) -> Vec<LocalMod> {
    let mut mods = Vec::new();

    let Ok(entries) = fs::read_dir(mods_folder_path) else {
        return mods;
    };

    for entry in entries {
        let Ok(entry) = entry else {
            continue;
        };
        let res: anyhow::Result<_> = try {
            if false {
                anyhow::Ok(())?
            }

            let is_directory = resolved_entry_file_type(&entry)
                .context("invalid file type")?
                .is_dir();
            let yaml = if is_directory {
                let cache_path = fs::read_dir(entry.path())
                    .context("Failed to read directory Mod")?
                    .find_map(|value| {
                        let value = value.ok()?;
                        let name = value.file_name().to_string_lossy().to_ascii_lowercase();
                        (name == "everest.yaml" || name == "everest.yml").then_some(value)
                    });
                match cache_path {
                    Some(cache_path) => {
                        let cache_path = cache_path.path();
                        read_to_string_bom(&cache_path)?
                    }
                    None => {
                        continue;
                    }
                }
            } else if entry
                .path()
                .extension()
                .context("Unable to get the extension")?
                == "zip"
            {
                let cache_path = entry
                    .path()
                    .parent()
                    .unwrap()
                    .parent()
                    .unwrap()
                    .join("celemod_yaml_cache")
                    .join(entry.path().with_extension("yaml").file_name().unwrap());

                let mod_date = entry.metadata().unwrap().modified().unwrap();
                let cache_date = cache_path.metadata().ok().map(|v| v.modified().unwrap());

                if !cache_path.exists() || cache_date.is_none() || cache_date.unwrap() < mod_date {
                    extract_mod_for_yaml(&entry.path())?;
                }
                read_to_string_bom(&cache_path)?
            } else {
                continue;
            };

            let metadata_entries = match parse_mod_yaml_document(&yaml) {
                Ok(metadata_entries) => metadata_entries,
                Err(error) => {
                    crate::logging::warn(format_args!(
                        "[ WARNING ] Failed to parse {:?}: {}",
                        entry.file_name(),
                        error
                    ));
                    continue;
                }
            };

            let (size, modified_at) = mod_path_stats(&entry.path())?;

            let file = entry.file_name().to_string_lossy().to_string();
            for metadata_entry in &metadata_entries {
                let Some(name) = metadata_entry.name.as_ref() else {
                    crate::logging::warn(format_args!(
                        "[ WARNING ] Skipping unnamed metadata in {:?}",
                        entry.file_name()
                    ));
                    continue;
                };
                let name = name.clone();
                let gbid = mod_data
                    .as_ref()
                    .and_then(|catalog| catalog.get(&name))
                    .map(|item| item.game_banana_id)
                    .unwrap_or(-1);

                mods.push(LocalMod {
                    name,
                    version: parse_version(metadata_entry.version.as_deref()),
                    game_banana_id: gbid,
                    deps: parse_mod_dependencies(metadata_entry),
                    file: file.clone(),
                    size,
                    modified_at,
                    is_directory,
                });
            }
        };

        if let Err(e) = res {
            crate::logging::warn(format_args!(
                "[ WARNING ] Failed to parse {:?}: {}",
                entry.file_name(),
                e
            ));
        }
    }
    mods
}

fn get_installed_mods_sync(mods_folder_path: String) -> Vec<LocalMod> {
    let mod_data = get_mod_cached_new().unwrap_or_else(|error| {
        crate::logging::error(format_args!(
            "Failed to load Mod catalog while scanning installed Mods: {error:#}"
        ));
        Arc::new(HashMap::new())
    });
    get_installed_mods_sync_with_catalog(mods_folder_path, Some(mod_data))
}

fn get_installed_mods_without_catalog_sync(mods_folder_path: String) -> Vec<LocalMod> {
    get_installed_mods_sync_with_catalog(mods_folder_path, None)
}

fn download_mod_file(
    url: &str,
    dest: &str,
    progress_callback: &mut dyn FnMut(DownloadCallbackInfo),
    multi_thread: bool,
    cancel_flag: &Arc<AtomicBool>,
    pause_flag: &Arc<AtomicBool>,
) -> anyhow::Result<()> {
    download_mod_archive_with_cancel(
        url,
        dest,
        progress_callback,
        multi_thread,
        cancel_flag,
        pause_flag,
    )?;
    Ok(())
}

fn rm_mod_sync(mods_folder_path: &str, mod_name: &str) -> anyhow::Result<()> {
    let mods = get_installed_mods_sync(mods_folder_path.to_string());
    for mod_ in mods {
        if mod_.name == mod_name {
            let path = Path::new(mods_folder_path).join(&mod_.file);
            if path.exists() {
                if path.is_dir() {
                    fs::remove_dir_all(path)?;
                } else {
                    fs::remove_file(path)?;
                }
            }
        }
    }
    Ok(())
}

fn get_celestes() -> Vec<Game> {
    #[cfg(target_os = "android")]
    return crate::android::game_dirs()
        .into_iter()
        .map(|path| Game { path: Some(path) })
        .collect();
    #[cfg(not(target_os = "android"))]
    {
        let mut games = vec![];
        use game_scanner::*;
        if let Ok(game) = steam::find("504230") {
            games.push(game);
        };

        if let Ok(game) = epicgames::find("9ae799adceab466a97fbc0408d12c5b8") {
            games.push(game);
        };

        games
    }
}

fn normalize_game_path_impl(path: &str) -> String {
    normalize_game_path_buf(Path::new(path))
        .to_string_lossy()
        .to_string()
}

fn normalize_game_path_buf(path: &Path) -> PathBuf {
    #[cfg(target_os = "macos")]
    {
        fn has_game_artifact(path: &Path) -> bool {
            path.join("Celeste.exe").is_file()
                || path.join("Celeste.dll").is_file()
                || path.join("Celeste").is_file()
        }

        fn is_named(path: &Path, name: &str) -> bool {
            path.file_name().and_then(|v| v.to_str()) == Some(name)
        }

        fn resources_if_valid(path: PathBuf) -> Option<PathBuf> {
            if path.is_dir()
                && (has_game_artifact(&path)
                    || path
                        .parent()
                        .map(|contents| contents.join("MacOS").join("Celeste").is_file())
                        .unwrap_or(false))
            {
                Some(path)
            } else {
                None
            }
        }

        let path = if path.is_file() {
            path.parent().unwrap_or(path)
        } else {
            path
        };

        if is_named(path, "Resources") {
            if let Some(resources) = resources_if_valid(path.to_path_buf()) {
                return resources;
            }
        }

        if is_named(path, "MacOS") {
            if let Some(contents) = path.parent() {
                if let Some(resources) = resources_if_valid(contents.join("Resources")) {
                    return resources;
                }
            }
        }

        if is_named(path, "Contents") {
            if let Some(resources) = resources_if_valid(path.join("Resources")) {
                return resources;
            }
        }

        if path.extension().and_then(|v| v.to_str()) == Some("app") {
            if let Some(resources) = resources_if_valid(path.join("Contents").join("Resources")) {
                return resources;
            }
        }

        if let Some(resources) =
            resources_if_valid(path.join("Celeste.app").join("Contents").join("Resources"))
        {
            return resources;
        }

        if has_game_artifact(path) {
            if let Some(parent) = path.parent() {
                if is_named(parent, "Contents") {
                    if let Some(resources) = resources_if_valid(parent.join("Resources")) {
                        return resources;
                    }
                }
            }
        }
    }

    path.to_path_buf()
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "PascalCase")]
struct GraphDependency {
    name: String,
    #[serde(default)]
    version: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "PascalCase")]
struct GraphMod {
    #[serde(rename = "URL", default)]
    url: String,
    #[serde(rename = "MirrorName", default)]
    mirror_name: String,
    #[serde(default)]
    dependencies: Vec<GraphDependency>,
    #[serde(rename = "OptionalDependencies", default)]
    _optional_dependencies: Vec<GraphDependency>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum DownloadMirror {
    Wegfan,
    ZeroX0ade,
    GameBanana,
}

impl DownloadMirror {
    fn parse(value: &str) -> Option<Self> {
        match value.trim().to_ascii_lowercase().as_str() {
            "wegfan" => Some(Self::Wegfan),
            "0x0ade" => Some(Self::ZeroX0ade),
            "gamebanana" => Some(Self::GameBanana),
            _ => None,
        }
    }

    fn infer_from_urls<'a>(urls: impl IntoIterator<Item = &'a str>) -> Option<Self> {
        urls.into_iter().find_map(|url| {
            if is_wegfan_download_url(url) {
                Some(Self::Wegfan)
            } else if url.starts_with("https://celestemodupdater.0x0a.de/banana-mirror/") {
                Some(Self::ZeroX0ade)
            } else if extract_gamebanana_file_id(url).is_some() {
                Some(Self::GameBanana)
            } else {
                None
            }
        })
    }
}

fn is_wegfan_download_url(url: &str) -> bool {
    url.starts_with(wegfan::MIRROR_GAME_BANANA_FILES_API)
        || url.starts_with(wegfan::MIRROR_FILES_API)
}

fn extract_gamebanana_file_id(url: &str) -> Option<i64> {
    let base = url.split(['?', '#']).next()?;
    for prefix in [
        "https://gamebanana.com/mmdl/",
        "https://gamebanana.com/dl/",
        "http://gamebanana.com/mmdl/",
        "http://gamebanana.com/dl/",
    ] {
        if let Some(rest) = base.strip_prefix(prefix) {
            let id = rest.trim_end_matches('/');
            if !id.is_empty() && id.bytes().all(|byte| byte.is_ascii_digit()) {
                return id.parse::<i64>().ok().filter(|&value| value > 0);
            }
        }
    }
    None
}

fn graph_dependency_gamebanana_file_id(item: &GraphMod) -> Option<i64> {
    extract_gamebanana_file_id(&item.url).or_else(|| {
        let id = item.mirror_name.trim();
        (!id.is_empty() && id.bytes().all(|byte| byte.is_ascii_digit()))
            .then(|| id.parse::<i64>().ok())
            .flatten()
            .filter(|&value| value > 0)
    })
}

fn resolve_dependency_download_url(
    graph_dependency: Option<&GraphMod>,
    catalog: Option<&everest::ModInfoCached>,
    mirror: Option<DownloadMirror>,
) -> Option<String> {
    let graph_url =
        graph_dependency.and_then(|item| (!item.url.is_empty()).then_some(item.url.as_str()));
    let catalog_url = catalog
        .and_then(|item| (!item.download_url.is_empty()).then_some(item.download_url.as_str()));
    let graph_gb_id = graph_dependency.and_then(graph_dependency_gamebanana_file_id);
    let catalog_gb_id =
        catalog.and_then(|item| (item.game_banana_file_id > 0).then_some(item.game_banana_file_id));
    let gb_id = graph_gb_id.or(catalog_gb_id);

    match mirror {
        Some(DownloadMirror::Wegfan) => {
            if let Some(url) = catalog_url
                && is_wegfan_download_url(url)
                && (graph_gb_id.is_none() || graph_gb_id == catalog_gb_id)
            {
                return Some(url.to_string());
            }
            if let Some(id) = gb_id {
                return Some(format!("{}/{id}", wegfan::MIRROR_GAME_BANANA_FILES_API));
            }
            graph_url.or(catalog_url).map(str::to_string)
        }
        Some(DownloadMirror::ZeroX0ade) => {
            if let Some(id) = gb_id {
                return Some(format!(
                    "https://celestemodupdater.0x0a.de/banana-mirror/{id}.zip"
                ));
            }
            graph_url.or(catalog_url).map(str::to_string)
        }
        Some(DownloadMirror::GameBanana) => graph_url
            .map(str::to_string)
            .or_else(|| gb_id.map(|id| format!("https://gamebanana.com/dl/{id}")))
            .or_else(|| catalog_url.map(str::to_string)),
        None => graph_url.or(catalog_url).map(str::to_string),
    }
}

struct ModDependencyGraphCache {
    graph: Arc<HashMap<String, GraphMod>>,
    loaded_at: SystemTime,
}

fn normalize_mod_key(name: &str) -> String {
    name.trim().to_ascii_lowercase()
}

fn mod_dependency_graph_cache_path() -> Option<PathBuf> {
    dirs::cache_dir().map(|directory| directory.join("CeleMod").join("mod_dependency_graph.yaml"))
}

fn parse_mod_dependency_graph(raw: &str) -> anyhow::Result<Arc<HashMap<String, GraphMod>>> {
    let parsed: HashMap<String, GraphMod> =
        serde_yaml::from_str(raw).context("Failed to parse Mod dependency graph")?;
    Ok(Arc::new(
        parsed
            .into_iter()
            .map(|(name, item)| (normalize_mod_key(&name), item))
            .collect(),
    ))
}

fn read_mod_dependency_graph_cache() -> Option<(String, SystemTime)> {
    let path = mod_dependency_graph_cache_path()?;
    let modified = fs::metadata(&path).ok()?.modified().ok()?;
    let raw = fs::read_to_string(path).ok()?;
    Some((raw, modified))
}

fn save_mod_dependency_graph_cache(raw: &str) {
    let Some(path) = mod_dependency_graph_cache_path() else {
        return;
    };
    if let Some(parent) = path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    if let Err(error) = fs::write(path, raw) {
        crate::logging::warn(format_args!(
            "Failed to save Mod dependency graph cache: {error}"
        ));
    }
}

fn load_mod_dependency_graph() -> anyhow::Result<Arc<HashMap<String, GraphMod>>> {
    let ttl = Duration::from_secs(everest::get_mod_cache_ttl_seconds());
    if let Some(cache) = MOD_DEPENDENCY_GRAPH.lock().unwrap().as_ref()
        && cache.loaded_at.elapsed().unwrap_or(Duration::MAX) <= ttl
    {
        return Ok(Arc::clone(&cache.graph));
    }

    if let Some((raw, modified)) = read_mod_dependency_graph_cache()
        && modified.elapsed().unwrap_or(Duration::MAX) <= ttl
    {
        let graph = parse_mod_dependency_graph(&raw)?;
        *MOD_DEPENDENCY_GRAPH.lock().unwrap() = Some(ModDependencyGraphCache {
            graph: Arc::clone(&graph),
            loaded_at: modified,
        });
        return Ok(graph);
    }

    let network_result = (|| -> anyhow::Result<String> {
        let response =
            ::ureq::get("https://celeste.weg.fan/api/v2/download/mod_dependency_graph.yaml")
                .set("User-Agent", &format!("CeleMod/{}", env!("VERSION")))
                .timeout(Duration::from_secs(20))
                .call()
                .context("Failed to fetch Mod dependency graph")?;
        response
            .into_string()
            .context("Failed to read Mod dependency graph")
    })();
    let raw = match network_result {
        Ok(raw) => {
            save_mod_dependency_graph_cache(&raw);
            raw
        }
        Err(error) => {
            if let Some((raw, _)) = read_mod_dependency_graph_cache() {
                crate::logging::warn(format_args!(
                    "Using stale Mod dependency graph cache after network failure: {error:#}"
                ));
                raw
            } else {
                return Err(error);
            }
        }
    };
    let graph = parse_mod_dependency_graph(&raw)?;
    *MOD_DEPENDENCY_GRAPH.lock().unwrap() = Some(ModDependencyGraphCache {
        graph: Arc::clone(&graph),
        loaded_at: SystemTime::now(),
    });
    Ok(graph)
}

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
enum DownloadStatus {
    Waiting,
    Downloading,
    Finished,
    Failed,
}

#[derive(Serialize, Deserialize, Debug, Clone)]
struct ModTaskInfo {
    name: String,
    url: String,
    dest: String,
    requested: bool,
    dependencies: Vec<String>,
    cancel_key: String,
    status: DownloadStatus,
    /// `data` 里的百分比是「制作镜像」阶段的服务端进度，而不是下载进度。
    mirror_preparing: bool,
    data: String,
    downloaded_bytes: u64,
    total_bytes: u64,
    speed_bytes_per_sec: f64,
}

enum DownloadWorkerMessage {
    Progress {
        index: usize,
        progress: DownloadCallbackInfo,
    },
    /// 下载前的镜像制作进度（weg.fan 镜像才有）。
    Preparing { index: usize, progress: f32 },
    Finished {
        index: usize,
        result: Result<(), String>,
    },
}

fn emit_download_tasks(tasks: &[ModTaskInfo], on_event: &Channel<IpcEvent>, state: &'static str) {
    if state == "failed" {
        for task in tasks.iter().filter(|task| {
            task.status == DownloadStatus::Failed && task.data != "Download canceled"
        }) {
            logged_error(format!(
                "Mod download failed for {} ({}): {}",
                task.name, task.url, task.data
            ));
        }
    }
    let snapshot = serde_json::to_string(tasks).unwrap_or_else(|_| "[]".to_string());
    send_event(
        on_event,
        vec![serde_json::json!(snapshot), serde_json::json!(state)],
    );
}

fn emit_download_failure(
    name: &str,
    url: &str,
    mods_dir: &str,
    error: String,
    on_event: &Channel<IpcEvent>,
) {
    let task = ModTaskInfo {
        name: name.to_string(),
        url: url.to_string(),
        dest: Path::new(mods_dir)
            .join(format!("{}.zip", make_path_compatible_name(name)))
            .to_string_lossy()
            .to_string(),
        requested: true,
        dependencies: Vec::new(),
        cancel_key: name.to_string(),
        status: DownloadStatus::Failed,
        mirror_preparing: false,
        data: error,
        downloaded_bytes: 0,
        total_bytes: 0,
        speed_bytes_per_sec: 0.0,
    };
    emit_download_tasks(&[task], on_event, "failed");
}

fn expand_dependency_graph(
    tasks: &mut Vec<ModTaskInfo>,
    installed: &[LocalMod],
    mod_data: &HashMap<String, everest::ModInfoCached>,
    graph: &HashMap<String, GraphMod>,
    mods_dir: &str,
    mirror: Option<DownloadMirror>,
) -> anyhow::Result<()> {
    let resolved_mirror = mirror
        .or_else(|| DownloadMirror::infer_from_urls(tasks.iter().map(|task| task.url.as_str())));
    let cancel_key = tasks
        .first()
        .map(|task| task.cancel_key.clone())
        .unwrap_or_default();
    for task in tasks.iter_mut() {
        task.cancel_key = cancel_key.clone();
    }
    let mut queued = tasks
        .iter()
        .enumerate()
        .map(|(index, task)| (normalize_mod_key(&task.name), index))
        .collect::<HashMap<_, _>>();
    let mut cursor = 0;

    while cursor < tasks.len() {
        let index = cursor;
        cursor += 1;
        let name = tasks[index].name.clone();
        let key = normalize_mod_key(&name);
        let Some(node) = graph.get(&key) else {
            continue;
        };

        for dependency in &node.dependencies {
            let dependency_key = normalize_mod_key(&dependency.name);
            if dependency_key == "celeste"
                || dependency_key == "everest"
                || dependency_key == "everestcore"
                || installed.iter().any(|item| {
                    normalize_mod_key(&item.name) == dependency_key
                        && compare_version(&item.version, &dependency.version) >= 0
                })
            {
                continue;
            }

            let dependency_index = if let Some(index) = queued.get(&dependency_key).copied() {
                index
            } else {
                let catalog = mod_data.get(&dependency.name).or_else(|| {
                    mod_data
                        .iter()
                        .find(|(name, _)| normalize_mod_key(name) == dependency_key)
                        .map(|(_, value)| value)
                });
                let graph_dependency = graph.get(&dependency_key);
                let url =
                    resolve_dependency_download_url(graph_dependency, catalog, resolved_mirror)
                        .ok_or_else(|| {
                            anyhow::anyhow!("Missing dependency {name}: {}", dependency.name)
                        })?;
                let index = tasks.len();
                queued.insert(dependency_key, index);
                tasks.push(ModTaskInfo {
                    name: dependency.name.clone(),
                    url,
                    dest: Path::new(mods_dir)
                        .join(format!(
                            "{}.zip",
                            make_path_compatible_name(&dependency.name)
                        ))
                        .to_string_lossy()
                        .to_string(),
                    requested: false,
                    dependencies: Vec::new(),
                    cancel_key: cancel_key.clone(),
                    status: DownloadStatus::Waiting,
                    mirror_preparing: false,
                    data: "0".to_string(),
                    downloaded_bytes: 0,
                    total_bytes: 0,
                    speed_bytes_per_sec: 0.0,
                });
                index
            };

            let dependency_name = tasks[dependency_index].name.clone();
            if !tasks[index].dependencies.contains(&dependency_name) {
                tasks[index].dependencies.push(dependency_name);
            }
        }
    }
    Ok(())
}

fn start_waiting_mod_downloads(
    tasks: &mut [ModTaskInfo],
    started_or_finished: &mut HashSet<String>,
    sender: &std::sync::mpsc::Sender<DownloadWorkerMessage>,
    handles: &mut Vec<std::thread::JoinHandle<()>>,
    multi_thread: bool,
    cancel_flag: &Arc<AtomicBool>,
    pause_flag: &Arc<AtomicBool>,
) -> usize {
    let waiting = tasks
        .iter()
        .enumerate()
        .filter_map(|(index, task)| (task.status == DownloadStatus::Waiting).then_some(index))
        .collect::<Vec<_>>();
    let mut started = 0;

    for index in waiting {
        if cancel_flag.load(Ordering::Relaxed) {
            break;
        }

        // 即使入队阶段已经去重，真正启动前仍再次检查，避免同一个名字出现两个
        // Downloading / Finished 任务。
        if started_or_finished.contains(&tasks[index].name) {
            continue;
        }
        started_or_finished.insert(tasks[index].name.clone());
        tasks[index].status = DownloadStatus::Downloading;
        tasks[index].data = "0".to_string();

        let sender = sender.clone();
        let task_url = tasks[index].url.clone();
        let task_dest = tasks[index].dest.clone();
        let cancel_flag = Arc::clone(cancel_flag);
        let pause_flag = Arc::clone(pause_flag);
        handles.push(std::thread::spawn(move || {
            let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                let progress_sender = sender.clone();
                let download_url =
                    resolve_download_url(&task_url, index, &progress_sender, &cancel_flag)?;
                download_mod_file(
                    &download_url,
                    &task_dest,
                    &mut |progress| {
                        let _ = progress_sender
                            .send(DownloadWorkerMessage::Progress { index, progress });
                    },
                    multi_thread,
                    &cancel_flag,
                    &pause_flag,
                )
                .map_err(|error| format!("{error:#}"))
            }))
            .unwrap_or_else(|_| Err("Download worker stopped unexpectedly".to_string()));
            let _ = sender.send(DownloadWorkerMessage::Finished { index, result });
        }));
        started += 1;
    }

    started
}

/// 扁平依赖队列：启动前先根据依赖图展开并去重所有任务，下载过程中不再动态追加依赖。
fn download_mod_queue(
    tasks: &mut Vec<ModTaskInfo>,
    installed: &[LocalMod],
    mod_data: &HashMap<String, everest::ModInfoCached>,
    mods_dir: &str,
    on_event: &Channel<IpcEvent>,
    multi_thread: bool,
    mirror: Option<DownloadMirror>,
    cancel_flag: &Arc<AtomicBool>,
    pause_flag: &Arc<AtomicBool>,
) -> bool {
    let graph = match load_mod_dependency_graph() {
        Ok(graph) => graph,
        Err(error) => {
            if let Some(task) = tasks.first_mut() {
                task.status = DownloadStatus::Failed;
                task.data = format!("{error:#}");
            }
            emit_download_tasks(tasks, on_event, "failed");
            return true;
        }
    };
    if let Err(error) =
        expand_dependency_graph(tasks, installed, mod_data, &graph, mods_dir, mirror)
    {
        if let Some(task) = tasks.first_mut() {
            task.status = DownloadStatus::Failed;
            task.data = format!("{error:#}");
        }
        emit_download_tasks(tasks, on_event, "failed");
        return true;
    }
    let mut started_or_finished = HashSet::new();
    let (sender, receiver) = std::sync::mpsc::channel();
    let mut handles = Vec::new();
    let mut failed = false;
    let mut active = start_waiting_mod_downloads(
        tasks,
        &mut started_or_finished,
        &sender,
        &mut handles,
        multi_thread,
        cancel_flag,
        pause_flag,
    );
    emit_download_tasks(tasks, on_event, "pending");

    while active > 0 {
        let Ok(message) = receiver.recv() else {
            let error = "Download worker channel closed unexpectedly";
            if let Some(task) = tasks
                .iter_mut()
                .find(|task| task.status == DownloadStatus::Downloading)
            {
                task.status = DownloadStatus::Failed;
                task.data = error.to_string();
                task.speed_bytes_per_sec = 0.0;
            } else {
                logged_error(error);
            }
            failed = true;
            break;
        };
        match message {
            DownloadWorkerMessage::Progress { index, progress } => {
                tasks[index].mirror_preparing = false;
                tasks[index].data = format!("{:.2}", progress.progress);
                tasks[index].downloaded_bytes = progress.downloaded_bytes;
                tasks[index].total_bytes = progress.total_bytes;
                tasks[index].speed_bytes_per_sec = progress.speed_bytes_per_sec;
                emit_download_tasks(tasks, on_event, "pending");
            }
            DownloadWorkerMessage::Preparing { index, progress } => {
                tasks[index].mirror_preparing = true;
                tasks[index].data = format!("{progress:.2}");
                tasks[index].downloaded_bytes = 0;
                tasks[index].total_bytes = 0;
                tasks[index].speed_bytes_per_sec = 0.0;
                emit_download_tasks(tasks, on_event, "pending");
            }
            DownloadWorkerMessage::Finished { index, result } => {
                active -= 1;
                tasks[index].mirror_preparing = false;
                match result {
                    Ok(()) => {
                        tasks[index].status = DownloadStatus::Finished;
                        tasks[index].data = "100".to_string();
                        tasks[index].speed_bytes_per_sec = 0.0;
                    }
                    Err(error) => {
                        tasks[index].status = DownloadStatus::Failed;
                        tasks[index].data = error;
                        tasks[index].speed_bytes_per_sec = 0.0;
                        failed = true;
                    }
                }

                // 新依赖一入队就立即启动；不等待其他 active 任务结束。
                active += start_waiting_mod_downloads(
                    tasks,
                    &mut started_or_finished,
                    &sender,
                    &mut handles,
                    multi_thread,
                    cancel_flag,
                    pause_flag,
                );
                emit_download_tasks(tasks, on_event, "pending");
            }
        }
    }

    drop(sender);
    for handle in handles {
        if handle.join().is_err() {
            logged_error("Download worker thread stopped unexpectedly");
            failed = true;
        }
    }

    if cancel_flag.load(Ordering::Relaxed) {
        for task in tasks
            .iter_mut()
            .filter(|task| task.status == DownloadStatus::Waiting)
        {
            task.status = DownloadStatus::Failed;
            task.data = "Download canceled".to_string();
        }
    }

    failed || cancel_flag.load(Ordering::Relaxed)
}

/// 下载前的镜像制作（只有 weg.fan 镜像的下载地址会走到里面）：
/// 先让镜像开始制作文件、轮询服务端进度并把进度发给下载管理，最后返回可以下载
/// 的地址。不是镜像地址时原样返回 URL。
fn prepare_mirror_before_download(
    url: &str,
    index: usize,
    sender: &std::sync::mpsc::Sender<DownloadWorkerMessage>,
    cancel_flag: &Arc<AtomicBool>,
) -> anyhow::Result<String> {
    let prepared = wegfan::prepare_mirror(url, cancel_flag, &mut |current, total| {
        let progress = if total == 0 {
            0.0
        } else {
            100.0 * current as f32 / total as f32
        };
        let _ = sender.send(DownloadWorkerMessage::Preparing { index, progress });
    })?;
    Ok(prepared.unwrap_or_else(|| url.to_string()))
}

/// 制作镜像失败时显示在下载管理里的原因。后面的原始错误来自 wegfan 模块：
/// `/start` 请求失败、`/status` 查不到（接口不可用）、文件未收录、轮询超时等。
fn mirror_prepare_failure(error: &anyhow::Error) -> String {
    format!("制作镜像失败：{error:#}")
}

/// 决定这次任务用哪个 URL 下载。不是 weg.fan 镜像地址（其它镜像、直连）时原样
/// 返回；镜像制作失败时返回失败原因，由调用方把任务置为失败——不再悄悄退回直连。
fn resolve_download_url(
    url: &str,
    index: usize,
    sender: &std::sync::mpsc::Sender<DownloadWorkerMessage>,
    cancel_flag: &Arc<AtomicBool>,
) -> Result<String, String> {
    match prepare_mirror_before_download(url, index, sender, cancel_flag) {
        Ok(url) => Ok(url),
        // 取消依旧保持现有的取消语义（任务进入已取消，而不是失败）。
        Err(error) if cancel_flag.load(Ordering::Relaxed) => Err(error.to_string()),
        Err(error) => Err(mirror_prepare_failure(&error)),
    }
}

#[cfg(test)]
mod download_mirror_tests {
    use super::*;

    /// 其它镜像、直连地址不经过镜像制作，按原样下载。
    #[test]
    fn non_mirror_urls_are_downloaded_directly() {
        let (sender, _receiver) = std::sync::mpsc::channel();
        let cancel_flag = Arc::new(AtomicBool::new(false));
        for url in [
            "https://gamebanana.com/dl/844056",
            "https://celestemodupdater.0x0a.de/banana-mirror/844056.zip",
        ] {
            assert_eq!(
                resolve_download_url(url, 0, &sender, &cancel_flag),
                Ok(url.to_string())
            );
        }
    }

    /// 制作镜像失败时把原因交给下载任务（界面显示「制作镜像失败：…」），
    /// 不再回退到直连下载。
    #[test]
    fn mirror_failure_reports_the_reason() {
        let error = anyhow::anyhow!("Failed to query mirror status of 123: connection refused");
        let message = mirror_prepare_failure(&error);
        assert!(message.starts_with("制作镜像失败："), "{message}");
        assert!(message.contains("connection refused"), "{message}");
    }
}

fn make_path_compatible_name(name: &str) -> String {
    name.replace([' ', ':', '/', '\\', '?', '*', '\"', '<', '>', '|'], "_")
}

#[derive(Debug, Clone, Copy)]
enum LocalPackageKind {
    Mod,
    Everest,
}

impl LocalPackageKind {
    fn as_str(self) -> &'static str {
        match self {
            Self::Mod => "mod",
            Self::Everest => "everest",
        }
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct LocalPackageInstallResult {
    file: String,
    package_type: String,
    success: bool,
    error: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct LocalPackageInstallProgress {
    current: usize,
    total: usize,
    file: String,
    detail: String,
    progress: f32,
}

fn is_celeste_running(game_path: &Path) -> bool {
    use sysinfo::{ProcessExt, System, SystemExt};

    fn comparable_path(path: &Path) -> String {
        let value = path.to_string_lossy().replace('/', "\\");
        #[cfg(target_os = "windows")]
        let value = value.strip_prefix(r"\\?\").unwrap_or(&value).to_lowercase();
        value.trim_end_matches('\\').to_string()
    }

    let game_directory = comparable_path(game_path);
    let mut system = System::new();
    system.refresh_processes();

    system.processes().values().any(|process| {
        let process_name = process.name().to_ascii_lowercase();
        if process_name != "celeste" && process_name != "celeste.exe" {
            return false;
        }

        let executable = process.exe();
        if executable.as_os_str().is_empty() {
            return false;
        }

        let executable_directory = executable.parent().map(comparable_path).unwrap_or_default();
        if executable_directory == game_directory {
            return true;
        }

        #[cfg(target_os = "macos")]
        if game_path.file_name().and_then(|name| name.to_str()) == Some("Resources") {
            let macos_directory = game_path
                .parent()
                .map(|contents| contents.join("MacOS"))
                .map(|path| comparable_path(&path))
                .unwrap_or_default();
            return executable_directory == macos_directory;
        }

        false
    })
}

fn classify_local_package(path: &Path) -> anyhow::Result<LocalPackageKind> {
    if !path.is_file() {
        bail!("Package is not a file");
    }
    if !path
        .extension()
        .and_then(|extension| extension.to_str())
        .map(|extension| extension.eq_ignore_ascii_case("zip"))
        .unwrap_or(false)
    {
        bail!("Only zip packages are supported");
    }

    let file = fs::File::open(path)?;
    let archive = zip::ZipArchive::new(file)?;
    if archive
        .file_names()
        .any(|name| name == "everest.yaml" || name == "everest.yml")
    {
        return Ok(LocalPackageKind::Mod);
    }
    drop(archive);

    if everest::is_everest_install_archive(path)? {
        Ok(LocalPackageKind::Everest)
    } else {
        bail!("The zip is neither a Mod nor an Everest package for this platform")
    }
}

fn replace_local_mod_archive(source: &Path, destination: &Path) -> anyhow::Result<()> {
    let file_name = destination
        .file_name()
        .context("Failed to resolve Mod archive file name")?
        .to_string_lossy();
    let install_id = std::process::id();
    let temporary =
        destination.with_file_name(format!(".{file_name}.celemod-installing-{install_id}"));
    let backup = destination.with_file_name(format!(".{file_name}.celemod-backup-{install_id}"));

    fs::remove_file(&temporary).ok();
    fs::remove_file(&backup).ok();
    fs::copy(source, &temporary).with_context(|| {
        format!(
            "Failed to copy package into {}",
            destination.parent().unwrap_or(destination).display()
        )
    })?;

    let had_existing = destination.exists();
    if had_existing && let Err(error) = fs::rename(destination, &backup) {
        fs::remove_file(&temporary).ok();
        return Err(error).context("Failed to back up the existing Mod archive");
    }

    if let Err(error) = fs::rename(&temporary, destination) {
        if had_existing {
            fs::rename(&backup, destination).ok();
        }
        fs::remove_file(&temporary).ok();
        return Err(error).context("Failed to finish installing the Mod archive");
    }

    fs::remove_file(&backup).ok();
    Ok(())
}

fn install_local_mod(game_path: &Path, package_path: &Path) -> anyhow::Result<(String, String)> {
    let metadata = parse_mod_yaml(package_path)?;
    let mod_name = metadata
        .first()
        .and_then(|metadata| metadata.name.clone())
        .context("everest.yaml is missing the Mod name")?;
    let source_name = package_path
        .file_name()
        .context("Package path has no file name")?;
    let destination_name = source_name.to_string_lossy().to_string();
    let mods_path = game_path.join("Mods");
    fs::create_dir_all(&mods_path)?;
    let destination = mods_path.join(source_name);

    replace_local_mod_archive(package_path, &destination)?;
    Ok((mod_name, destination_name))
}

fn replace_installed_mod_with_fix(
    game_path: &Path,
    package_path: &Path,
    expected_mod_name: &str,
    affected_versions: &[String],
    fixed_version: &str,
) -> anyhow::Result<String> {
    let metadata = parse_mod_yaml(package_path)?;
    let package_metadata = metadata
        .first()
        .context("Fix package everest.yaml contains no Mod metadata")?;
    let package_name = package_metadata
        .name
        .as_deref()
        .context("Fix package everest.yaml is missing the Mod name")?;
    let package_version = package_metadata
        .version
        .as_deref()
        .context("Fix package everest.yaml is missing the Mod version")?;
    if package_name != expected_mod_name {
        bail!("Fix package contains {package_name}, expected {expected_mod_name}");
    }
    if package_version != fixed_version {
        bail!("Fix package version is {package_version}, expected {fixed_version}");
    }

    let installed = get_installed_mods_without_catalog_sync(
        game_path.join("Mods").to_string_lossy().into_owned(),
    );
    let local_mod = installed
        .iter()
        .find(|item| item.name.eq_ignore_ascii_case(expected_mod_name))
        .context("The affected Mod is not installed")?;
    if !affected_versions
        .iter()
        .any(|version| version == &local_mod.version)
    {
        bail!(
            "Installed {expected_mod_name} version {} is not affected",
            local_mod.version
        );
    }

    let destination = game_path.join("Mods").join(&local_mod.file);
    if !destination.is_file()
        || !destination
            .extension()
            .and_then(|extension| extension.to_str())
            .is_some_and(|extension| extension.eq_ignore_ascii_case("zip"))
    {
        bail!("Automatic repair currently supports zip-installed Mods only");
    }
    replace_local_mod_archive(package_path, &destination)?;
    Ok(local_mod.file.clone())
}

fn download_and_install_crash_mod_fix_impl(
    game_path: &Path,
    mod_name: &str,
    affected_versions: &[String],
    fixed_version: &str,
    url: &str,
    sha256: &str,
    progress_callback: &mut dyn FnMut(String, f32),
) -> anyhow::Result<String> {
    let cache_root = dirs::cache_dir()
        .or_else(dirs::data_local_dir)
        .context("Failed to find a cache directory")?
        .join("CeleMod")
        .join("mod-fixes");
    fs::create_dir_all(&cache_root)?;
    let download_path = cache_root.join(format!(
        ".{}-{}.download.zip",
        mod_name
            .chars()
            .filter(|character| character.is_ascii_alphanumeric())
            .collect::<String>(),
        std::process::id()
    ));
    fs::remove_file(&download_path).ok();
    let cancel_flag = Arc::new(AtomicBool::new(false));
    let pause_flag = Arc::new(AtomicBool::new(false));
    let result = (|| {
        ureq::download_file_with_progress(
            url,
            download_path.to_string_lossy().as_ref(),
            &mut |callback| progress_callback("download".to_string(), callback.progress),
            false,
            &cancel_flag,
            &pause_flag,
        )?;
        progress_callback("verify".to_string(), 0.0);
        verify_file_sha256(&download_path, sha256)?;
        progress_callback("verify".to_string(), 100.0);
        classify_local_package(&download_path)
            .context("Downloaded fix is not a valid Mod package")?;
        progress_callback("install".to_string(), 0.0);
        let replaced = replace_installed_mod_with_fix(
            game_path,
            &download_path,
            mod_name,
            affected_versions,
            fixed_version,
        )?;
        progress_callback("install".to_string(), 100.0);
        Ok(replaced)
    })();
    fs::remove_file(download_path).ok();
    result
}

/// Profile names a download should switch Mods in.  The UI may pass a name that
/// no longer exists (its profile state has not been loaded yet, or the active
/// profile was renamed), and an empty list makes `apply_mod_blacklist_profiles`
/// rewrite `blacklist.txt` as a whitelist without a single enabled Mod, which
/// disables every installed Mod.
fn resolve_switch_profile_names(game_path: &str, current_profile_name: &str) -> Vec<String> {
    let profiles = blacklist::get_mod_blacklist_profiles(game_path);
    if !current_profile_name.is_empty()
        && profiles
            .iter()
            .any(|profile| profile.name.eq_ignore_ascii_case(current_profile_name))
    {
        return vec![current_profile_name.to_string()];
    }
    let active = blacklist::get_current_profiles(game_path);
    if !active.is_empty() {
        return active;
    }
    profiles
        .first()
        .map(|profile| vec![profile.name.clone()])
        .unwrap_or_default()
}

fn disable_installed_local_mods(
    game_path: &str,
    installed_mods: &[(String, String)],
    profile_enabled: bool,
    current_profile_name: &str,
    always_on_mods: &[String],
) -> anyhow::Result<()> {
    let installed_mods = installed_mods
        .iter()
        .filter(|(name, _)| !always_on_mods.contains(name))
        .collect::<Vec<_>>();
    if installed_mods.is_empty() {
        return Ok(());
    }
    if !profile_enabled {
        let files = installed_mods
            .iter()
            .map(|installed| installed.1.clone())
            .collect::<Vec<_>>();
        return blacklist::switch_direct_blacklist(game_path, &files, false);
    }

    let names = installed_mods
        .iter()
        .map(|(name, _)| (*name).clone())
        .collect::<Vec<_>>();
    for profile in blacklist::get_mod_blacklist_profiles(game_path) {
        blacklist::switch_mod_profile_mods(game_path, &profile.name, &names, false)?;
    }
    let profiles = resolve_switch_profile_names(game_path, current_profile_name);
    if profiles.is_empty() {
        // No profile owns blacklist.txt yet - the UI creates the default profile
        // on its next reload.  Applying an empty list here would blacklist every
        // installed Mod, including the one that was just downloaded.
        return Ok(());
    }
    blacklist::apply_mod_blacklist_profiles(game_path, &profiles, always_on_mods)?;
    Ok(())
}

/// Enables freshly downloaded Mods in the active profile (or removes them from
/// the direct blacklist). The UI re-applies profiles after every download, and
/// `apply_mod_blacklist_profiles` rebuilds blacklist.txt as a whitelist: a Mod
/// that is never added to `enabled_mods` would be blacklisted on the very next
/// reload, defeating the "enable by default" download setting.
fn enable_installed_local_mods(
    game_path: &str,
    installed_mods: &[(String, String)],
    profile_enabled: bool,
    current_profile_name: &str,
    always_on_mods: &[String],
) -> anyhow::Result<()> {
    let installed_mods = installed_mods
        .iter()
        .filter(|(name, _)| !always_on_mods.contains(name))
        .collect::<Vec<_>>();
    if installed_mods.is_empty() {
        return Ok(());
    }
    if !profile_enabled {
        let files = installed_mods
            .iter()
            .map(|installed| installed.1.clone())
            .collect::<Vec<_>>();
        return blacklist::switch_direct_blacklist(game_path, &files, true);
    }

    let names = installed_mods
        .iter()
        .map(|(name, _)| (*name).clone())
        .collect::<Vec<_>>();
    let profiles = resolve_switch_profile_names(game_path, current_profile_name);
    if profiles.is_empty() {
        // No profile owns blacklist.txt yet - the UI creates the default profile
        // on its next reload.  Applying an empty list here would blacklist every
        // installed Mod, including the one that was just downloaded.
        return Ok(());
    }
    for profile_name in &profiles {
        blacklist::switch_mod_profile_mods(game_path, profile_name, &names, true)?;
    }
    blacklist::apply_mod_blacklist_profiles(game_path, &profiles, always_on_mods)?;
    Ok(())
}

fn collect_required_installed_mods(
    root_names: &[String],
    installed: &[LocalMod],
) -> Vec<(String, String)> {
    let installed_by_name = installed
        .iter()
        .map(|item| (item.name.as_str(), item))
        .collect::<HashMap<_, _>>();
    let mut result = Vec::new();
    let mut visited = HashSet::new();
    let mut pending = root_names.to_vec();
    while let Some(name) = pending.pop() {
        if !visited.insert(name.clone()) {
            continue;
        }
        let Some(item) = installed_by_name.get(name.as_str()) else {
            continue;
        };
        result.push((item.name.clone(), item.file.clone()));
        pending.extend(
            item.deps
                .iter()
                .filter(|dependency| !dependency.optional)
                .map(|dependency| dependency.name.clone()),
        );
    }
    result
}

fn is_newly_installed_mod(name: &str, installed_before: &HashSet<String>) -> bool {
    !installed_before.contains(&name.to_ascii_lowercase())
}

#[cfg(test)]
mod local_package_tests {
    use super::*;
    use std::io::Write;
    use std::time::{SystemTime, UNIX_EPOCH};
    use zip::write::SimpleFileOptions;

    fn test_dir(name: &str) -> PathBuf {
        let unique = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let path =
            std::env::temp_dir().join(format!("celemod-{name}-{}-{unique}", std::process::id()));
        fs::create_dir_all(&path).unwrap();
        path
    }

    fn write_zip(path: &Path, entries: &[(&str, &[u8])]) {
        let file = fs::File::create(path).unwrap();
        let mut writer = zip::ZipWriter::new(file);
        for (name, contents) in entries {
            writer
                .start_file(*name, SimpleFileOptions::default())
                .unwrap();
            writer.write_all(contents).unwrap();
        }
        writer.finish().unwrap();
    }

    /// Creates a directory symlink and reports whether the platform allowed it
    /// (Windows needs developer mode or an elevated shell). Tests that depend on
    /// symlinks return early when this is `false`.
    fn symlink_dir(target: &Path, link: &Path) -> bool {
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(target, link).is_ok()
        }
        #[cfg(windows)]
        {
            std::os::windows::fs::symlink_dir(target, link).is_ok()
        }
    }

    #[test]
    fn download_defaults_only_apply_to_new_mods() {
        let installed_before = HashSet::from(["existing.mod".to_string()]);

        assert!(!is_newly_installed_mod("Existing.Mod", &installed_before));
        assert!(is_newly_installed_mod("New.Mod", &installed_before));
    }

    #[test]
    fn hashes_installed_mod_archives_for_the_update_check() {
        let root = test_dir("mod-archive-hashes");
        let mods = root.join("Mods");
        fs::create_dir_all(&mods).unwrap();
        let archive = mods.join("HashCheck.zip");
        write_zip(
            &archive,
            &[("everest.yaml", b"- Name: HashCheck\n  Version: 0.19.7\n")],
        );
        // Unpacked Mods and non-archive files have no hash to compare.
        fs::create_dir_all(mods.join("UnpackedMod")).unwrap();
        fs::write(mods.join("notes.txt"), b"not a Mod").unwrap();

        let hashes = mod_archive_hashes_sync(mods.to_string_lossy().as_ref());
        assert_eq!(hashes.len(), 1);
        let hash = hashes.get("HashCheck.zip").unwrap();
        assert_eq!(hash, &archive_hash::hash_file(&archive).unwrap());

        // Replacing the archive changes the hash instead of reusing the cache.
        write_zip(
            &archive,
            &[(
                "everest.yaml",
                b"- Name: HashCheck\n  Version: 0.19.8\n  Dependencies:\n    - Name: EverestCore\n      Version: 1.6531.0\n",
            )],
        );
        let replaced = mod_archive_hashes_sync(mods.to_string_lossy().as_ref());
        assert_ne!(replaced.get("HashCheck.zip"), Some(hash));
    }

    #[test]
    fn identifies_and_installs_mod_archives() {
        let root = test_dir("drop-mod");
        let package = root.join("Test Mod.zip");
        let game_path = root.join("game");
        fs::create_dir_all(&game_path).unwrap();
        write_zip(
            &package,
            &[(
                "everest.yaml",
                b"- Name: DropInstallTest\n  Version: 1.0.0\n",
            )],
        );

        assert!(matches!(
            classify_local_package(&package).unwrap(),
            LocalPackageKind::Mod
        ));
        let installed = install_local_mod(&game_path, &package).unwrap();
        assert_eq!(installed.0, "DropInstallTest");
        assert_eq!(installed.1, "Test Mod.zip");
        let installed_path = game_path.join("Mods").join(installed.1);
        assert!(installed_path.is_file());

        write_zip(
            &package,
            &[(
                "everest.yaml",
                b"- Name: DropInstallReplacement\n  Version: 2.0.0\n",
            )],
        );
        install_local_mod(&game_path, &package).unwrap();
        assert_eq!(
            parse_mod_yaml(&installed_path).unwrap()[0].name.as_deref(),
            Some("DropInstallReplacement")
        );

        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn accepts_unquoted_numeric_names_and_versions() {
        let root = test_dir("numeric-mod-metadata");
        let mods_path = root.join("Mods");
        fs::create_dir_all(&mods_path).unwrap();
        let package = mods_path.join("Numeric.zip");
        write_zip(
            &package,
            &[(
                "everest.yaml",
                b"- Name: 1234\n  Version: 1.20\n  Dependencies:\n    - Name: 5678\n      Version: 2.00\n",
            )],
        );

        let metadata = parse_mod_yaml(&package).unwrap();
        assert_eq!(metadata[0].name.as_deref(), Some("1234"));
        assert_eq!(metadata[0].version.as_deref(), Some("1.20"));
        let dependency = &metadata[0].dependencies.as_ref().unwrap()[0];
        assert_eq!(dependency.name.as_deref(), Some("5678"));
        assert_eq!(dependency.version.as_deref(), Some("2.00"));

        let installed =
            get_installed_mods_sync_with_catalog(mods_path.to_string_lossy().into_owned(), None);
        assert_eq!(installed.len(), 1);
        assert_eq!(installed[0].name, "1234");
        assert_eq!(installed[0].version, "1.20");
        assert_eq!(installed[0].deps.len(), 1);
        assert_eq!(installed[0].deps[0].name, "5678");
        assert_eq!(installed[0].deps[0].version, "2.00");

        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn scans_every_metadata_entry_in_one_mod_archive() {
        let root = test_dir("multi-metadata-mod");
        let mods_path = root.join("Mods");
        fs::create_dir_all(&mods_path).unwrap();
        write_zip(
            &mods_path.join("Bundle.zip"),
            &[(
                "everest.yaml",
                b"- Name: Bundle.Main\n  Version: 1.2.0\n  Dependencies:\n    - Name: MainDependency\n      Version: 2.0.0\n- Name: Bundle.Extra\n  Version: 3.4.0\n  OptionalDependencies:\n    - Name: ExtraDependency\n      Version: 1.0.0\n",
            )],
        );

        let installed =
            get_installed_mods_sync_with_catalog(mods_path.to_string_lossy().into_owned(), None);
        assert_eq!(installed.len(), 2);
        let main = installed
            .iter()
            .find(|item| item.name == "Bundle.Main")
            .unwrap();
        assert_eq!(main.file, "Bundle.zip");
        assert_eq!(main.version, "1.2.0");
        assert_eq!(main.deps.len(), 1);
        assert_eq!(main.deps[0].name, "MainDependency");
        assert!(!main.deps[0].optional);

        let extra = installed
            .iter()
            .find(|item| item.name == "Bundle.Extra")
            .unwrap();
        assert_eq!(extra.file, "Bundle.zip");
        assert_eq!(extra.version, "3.4.0");
        assert_eq!(extra.deps.len(), 1);
        assert_eq!(extra.deps[0].name, "ExtraDependency");
        assert!(extra.deps[0].optional);

        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn scans_and_deletes_directory_mods_without_recursive_stats() {
        let root = test_dir("directory-mod");
        let mods_path = root.join("Mods");
        let mod_path = mods_path.join("DirectoryMod");
        let nested_path = mod_path.join("Assets").join("data.bin");
        let yaml = b"- Name: DirectoryMod\n  Version: 2.3.4\n";
        fs::create_dir_all(nested_path.parent().unwrap()).unwrap();
        fs::write(mod_path.join("everest.yaml"), yaml).unwrap();
        fs::write(&nested_path, b"initial").unwrap();
        std::thread::sleep(std::time::Duration::from_millis(20));
        fs::write(&nested_path, b"updated contents").unwrap();

        let installed =
            get_installed_mods_sync_with_catalog(mods_path.to_string_lossy().into_owned(), None);

        assert_eq!(installed.len(), 1);
        assert_eq!(installed[0].name, "DirectoryMod");
        assert_eq!(installed[0].file, "DirectoryMod");
        assert!(installed[0].is_directory);
        assert_eq!(installed[0].size, 0);
        assert!(installed[0].modified_at > 0);

        delete_mod_files_sync(&mods_path.to_string_lossy(), &["DirectoryMod".to_string()]).unwrap();
        assert!(!mod_path.exists());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn lists_symlinked_directory_mods() {
        let root = test_dir("symlinked-directory-mod");
        let source_path = test_dir("symlinked-directory-mod-source");
        let mods_path = root.join("Mods");
        fs::write(
            source_path.join("everest.yaml"),
            b"- Name: HildaSkinMod\n  Version: 1.0.0\n",
        )
        .unwrap();
        fs::create_dir_all(&mods_path).unwrap();
        let mod_path = mods_path.join("hilda_skinmod");
        if !symlink_dir(&source_path, &mod_path) {
            fs::remove_dir_all(root).ok();
            fs::remove_dir_all(source_path).ok();
            return;
        }

        let installed =
            get_installed_mods_sync_with_catalog(mods_path.to_string_lossy().into_owned(), None);

        assert_eq!(installed.len(), 1);
        assert_eq!(installed[0].name, "HildaSkinMod");
        assert_eq!(installed[0].file, "hilda_skinmod");
        assert!(installed[0].is_directory);
        // The link itself is only a few bytes long; the list must describe the
        // linked Mod folder instead.
        assert_eq!(installed[0].size, 0);

        fs::remove_dir_all(root).unwrap();
        // Cleaning the Mods folder removes the link, never the linked sources.
        assert!(source_path.join("everest.yaml").exists());
        fs::remove_dir_all(source_path).unwrap();
    }

    #[test]
    fn replaces_affected_mod_archive_with_verified_fix_package() {
        let root = test_dir("crash-mod-fix");
        let game_path = root.join("game");
        let mods_path = game_path.join("Mods");
        fs::create_dir_all(&mods_path).unwrap();
        let installed = mods_path.join("RushHelper.zip");
        write_zip(
            &installed,
            &[(
                "everest.yaml",
                b"- Name: RushHelper\n  Version: 1.1.1\n  DLL: RushHelper.dll\n",
            )],
        );
        let package = root.join("RushHelper-fix.zip");
        write_zip(
            &package,
            &[(
                "everest.yaml",
                b"- Name: RushHelper\n  Version: 1.1.1+celemodfix.1\n  DLL: RushHelper.dll\n",
            )],
        );

        let replaced = replace_installed_mod_with_fix(
            &game_path,
            &package,
            "RushHelper",
            &["1.1.1".to_string()],
            "1.1.1+celemodfix.1",
        )
        .unwrap();
        assert_eq!(replaced, "RushHelper.zip");
        let metadata = parse_mod_yaml(&installed).unwrap();
        assert_eq!(metadata[0].version.as_deref(), Some("1.1.1+celemodfix.1"));
        assert!(!mods_path.join("RushHelper-fix.zip").exists());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn identifies_platform_everest_archives() {
        #[cfg(target_os = "windows")]
        let installer = if std::env::consts::ARCH == "x86" {
            "main/MiniInstaller-win.exe"
        } else {
            "main/MiniInstaller-win64.exe"
        };
        #[cfg(target_os = "macos")]
        let installer = "main/MiniInstaller-osx";
        #[cfg(target_os = "linux")]
        let installer = "main/MiniInstaller-linux";

        let root = test_dir("drop-everest");
        let package = root.join("everest.zip");
        write_zip(&package, &[(installer, b"installer")]);

        assert!(matches!(
            classify_local_package(&package).unwrap(),
            LocalPackageKind::Everest
        ));

        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn extracts_loenn_archives_and_rejects_unsafe_paths() {
        let root = test_dir("loenn-archive");
        let package = root.join("loenn.zip");
        let destination = root.join("install");
        write_zip(&package, &[("L\u{00f6}nn.exe", b"executable")]);

        extract_loenn_zip(&package, &destination, &mut |_| {}).unwrap();
        assert_eq!(
            fs::read(destination.join("L\u{00f6}nn.exe")).unwrap(),
            b"executable"
        );

        let unsafe_package = root.join("unsafe.zip");
        write_zip(&unsafe_package, &[("../outside.exe", b"unsafe")]);
        assert!(
            extract_loenn_zip(&unsafe_package, &destination, &mut |_| {}).is_err(),
            "path traversal entries must be rejected"
        );
        assert!(!root.join("outside.exe").exists());

        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn uses_a_custom_loenn_install_root() {
        let root = test_dir("custom-loenn-root");
        let root_string = root.to_string_lossy().into_owned();
        // New layout: the install lives directly under the chosen root (no `/current`).
        fs::write(root.join("Loenn.exe"), b"executable").unwrap();
        fs::write(
            root.join("celemod-loenn.json"),
            serde_json::to_vec(&LoennInstallMetadata {
                version: "test-version".to_string(),
                executable: "Loenn.exe".to_string(),
                edition: None,
            })
            .unwrap(),
        )
        .unwrap();

        let state = get_loenn_state_impl(&root_string);
        assert!(state.installed);
        assert_eq!(state.version.as_deref(), Some("test-version"));
        assert_eq!(state.edition, None);
        assert_eq!(state.path.as_deref(), Some(root.to_string_lossy().as_ref()));
        assert!(loenn_root_dir("relative/path").is_err());

        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn detects_legacy_loenn_install_under_current() {
        let root = test_dir("legacy-loenn-root");
        let root_string = root.to_string_lossy().into_owned();
        let legacy = root.join("current");
        fs::create_dir_all(&legacy).unwrap();
        fs::write(legacy.join("Loenn.exe"), b"executable").unwrap();
        fs::write(
            legacy.join("celemod-loenn.json"),
            serde_json::to_vec(&LoennInstallMetadata {
                version: "legacy-version".to_string(),
                executable: "Loenn.exe".to_string(),
                edition: None,
            })
            .unwrap(),
        )
        .unwrap();

        let state = get_loenn_state_impl(&root_string);
        assert!(state.installed);
        assert_eq!(state.version.as_deref(), Some("legacy-version"));
        assert_eq!(state.edition, None);
        assert_eq!(
            state.path.as_deref(),
            Some(legacy.to_string_lossy().as_ref())
        );
        assert_eq!(
            managed_loenn_executable(&root).unwrap(),
            legacy.join("Loenn.exe")
        );

        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn loenn_metadata_supports_edition_and_legacy_json() {
        let root = test_dir("loenn-edition-metadata");
        let root_string = root.to_string_lossy().into_owned();
        fs::write(root.join("L\u{00f6}nn.exe"), b"executable").unwrap();

        // Round-trip with edition = Some("ultra")
        fs::write(
            root.join("celemod-loenn.json"),
            serde_json::to_vec(&LoennInstallMetadata {
                version: "1.1.13".to_string(),
                executable: "L\u{00f6}nn.exe".to_string(),
                edition: normalize_loenn_edition(Some(" ultra ")),
            })
            .unwrap(),
        )
        .unwrap();

        let state = get_loenn_state_impl(&root_string);
        assert!(state.installed);
        assert_eq!(state.version.as_deref(), Some("1.1.13"));
        assert_eq!(state.edition.as_deref(), Some("ultra"));

        // Backward compatibility with legacy metadata JSON lacking `"edition"`
        fs::write(
            root.join("celemod-loenn.json"),
            r#"{"version":"1.0.13","executable":"L\u00f6nn.exe"}"#,
        )
        .unwrap();

        let legacy_state = get_loenn_state_impl(&root_string);
        assert!(legacy_state.installed);
        assert_eq!(legacy_state.version.as_deref(), Some("1.0.13"));
        assert_eq!(legacy_state.edition, None);
        assert_eq!(normalize_loenn_edition(Some("   ")), None);
        assert_eq!(normalize_loenn_edition(None), None);

        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn detects_loenn_ultra_shell_executables_and_infers_edition() {
        let root = test_dir("loenn-ultra-detect");

        // Linux: prefers Lönn.sh over .AppImage and infers "ultra"
        let linux_dir = root.join("linux");
        fs::create_dir_all(&linux_dir).unwrap();
        fs::write(linux_dir.join("Loenn-v1.0.13-linux.AppImage"), b"appimage").unwrap();
        let detected_appimage = detect_loenn_executable_for_platform(&linux_dir, "linux").unwrap();
        assert_eq!(
            detected_appimage,
            linux_dir.join("Loenn-v1.0.13-linux.AppImage")
        );
        assert_eq!(
            infer_loenn_edition_from_executable(&detected_appimage),
            None
        );

        fs::write(linux_dir.join("L\u{00f6}nn.sh"), b"#!/bin/sh").unwrap();
        let detected_linux_sh = detect_loenn_executable_for_platform(&linux_dir, "linux").unwrap();
        assert_eq!(detected_linux_sh, linux_dir.join("L\u{00f6}nn.sh"));
        assert_eq!(
            infer_loenn_edition_from_executable(&detected_linux_sh).as_deref(),
            Some("ultra")
        );

        // macOS: prefers Lönn.app/Contents/MacOS/Lönn.sh over love and infers "ultra"
        let macos_dir = root.join("macos");
        let macos_bin = macos_dir
            .join("L\u{00f6}nn.app")
            .join("Contents")
            .join("MacOS");
        fs::create_dir_all(&macos_bin).unwrap();
        fs::write(macos_bin.join("love"), b"love").unwrap();
        let detected_love = detect_loenn_executable_for_platform(&macos_dir, "macos").unwrap();
        assert_eq!(detected_love, macos_bin.join("love"));
        assert_eq!(infer_loenn_edition_from_executable(&detected_love), None);

        fs::write(macos_bin.join("L\u{00f6}nn.sh"), b"#!/bin/sh").unwrap();
        let detected_macos_sh = detect_loenn_executable_for_platform(&macos_dir, "macos").unwrap();
        assert_eq!(detected_macos_sh, macos_bin.join("L\u{00f6}nn.sh"));
        assert_eq!(
            infer_loenn_edition_from_executable(&detected_macos_sh).as_deref(),
            Some("ultra")
        );

        // Windows: Lönn.exe does not infer ultra
        let win_dir = root.join("windows");
        fs::create_dir_all(&win_dir).unwrap();
        fs::write(win_dir.join("L\u{00f6}nn.exe"), b"exe").unwrap();
        let detected_win = detect_loenn_executable_for_platform(&win_dir, "windows").unwrap();
        assert_eq!(detected_win, win_dir.join("L\u{00f6}nn.exe"));
        assert_eq!(infer_loenn_edition_from_executable(&detected_win), None);

        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn detects_renamed_clover_launchers_and_bundles() {
        let root = test_dir("clover-detect");

        // Linux: v1.1.29 renamed Lönn.sh to Clöver.sh
        let linux_dir = root.join("linux");
        fs::create_dir_all(&linux_dir).unwrap();
        fs::write(linux_dir.join("Cl\u{00f6}ver.sh"), b"#!/bin/sh\n").unwrap();
        let detected_linux = detect_loenn_executable_for_platform(&linux_dir, "linux").unwrap();
        assert_eq!(detected_linux, linux_dir.join("Cl\u{00f6}ver.sh"));
        assert_eq!(
            infer_loenn_edition_from_executable(&detected_linux).as_deref(),
            Some("ultra")
        );

        // macOS: the bundle was renamed to Clover.app while the script inside is Clöver.sh
        let macos_dir = root.join("macos");
        let macos_bin = macos_dir.join("Clover.app").join("Contents").join("MacOS");
        fs::create_dir_all(&macos_bin).unwrap();
        fs::write(macos_bin.join("love"), b"love").unwrap();
        fs::write(macos_bin.join("Cl\u{00f6}ver.sh"), b"#!/bin/sh\n").unwrap();
        let detected_macos = detect_loenn_executable_for_platform(&macos_dir, "macos").unwrap();
        assert_eq!(detected_macos, macos_bin.join("Cl\u{00f6}ver.sh"));
        assert_eq!(
            infer_loenn_edition_from_executable(&detected_macos).as_deref(),
            Some("ultra")
        );

        fs::remove_dir_all(root).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn linux_launcher_reports_missing_love_runtime() {
        let root = test_dir("loenn-love-launcher");
        let launcher = root.join("Cl\u{00f6}ver.sh");
        fs::write(
            &launcher,
            b"#!/bin/sh\ncd $(dirname \"$0\")\nlove --fused Cl\xc3\xb6ver.love\n",
        )
        .unwrap();
        assert!(loenn_launcher_needs_system_love(&launcher));

        // A bundled `love` next to the script is what the macOS launcher uses.
        fs::write(root.join("love"), b"love").unwrap();
        assert!(!loenn_launcher_needs_system_love(&launcher));
        fs::remove_file(root.join("love")).unwrap();

        // An AppImage (vanilla Lönn) carries its own runtime and is left alone.
        let appimage = root.join("L\u{00f6}nn-v1.0.13-linux.AppImage");
        fs::write(&appimage, b"appimage").unwrap();
        assert!(!loenn_launcher_needs_system_love(&appimage));

        fs::remove_dir_all(root).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn resolves_the_love_runtime_for_a_launch_script() {
        use std::os::unix::fs::PermissionsExt;

        let root = test_dir("loenn-love-resolve");
        let launcher = root.join("Cl\u{00f6}ver.sh");
        fs::write(
            &launcher,
            b"#!/bin/sh\ncd $(dirname \"$0\")\nlove --fused Cl\xc3\xb6ver.love\n",
        )
        .unwrap();
        let empty = root.join("empty");
        let local_bin = root.join("local-bin");
        fs::create_dir_all(&empty).unwrap();
        fs::create_dir_all(&local_bin).unwrap();

        // No `love` anywhere: the launch fails with an actionable error instead of silence.
        let missing = love_launch_path_env_with(&launcher, &[empty.clone()], None);
        let error = format!("{:#}", missing.err().unwrap());
        assert!(error.contains("LÖVE"), "unexpected error: {error}");

        let love = local_bin.join("love");
        fs::write(&love, b"love").unwrap();
        // A file named `love` without the executable bit is not a runtime.
        assert!(love_launch_path_env_with(&launcher, &[local_bin.clone()], None).is_err());
        let mut permissions = fs::metadata(&love).unwrap().permissions();
        permissions.set_mode(permissions.mode() | 0o755);
        fs::set_permissions(&love, permissions).unwrap();

        let search_dirs = vec![empty.clone(), local_bin.clone()];
        let path = love_launch_path_env_with(&launcher, &search_dirs, Some("/usr/bin".into()))
            .unwrap()
            .unwrap();
        let entries: Vec<PathBuf> = std::env::split_paths(&path).collect();
        assert_eq!(entries.first(), Some(&local_bin));
        assert!(entries.contains(&PathBuf::from("/usr/bin")));

        // Already on PATH: nothing to change.
        let on_path = std::env::join_paths([local_bin.clone(), PathBuf::from("/usr/bin")]).unwrap();
        assert_eq!(
            love_launch_path_env_with(&launcher, &search_dirs, Some(on_path)).unwrap(),
            None
        );

        // `love2d` (some distros ship the command under that name) works as well.
        fs::rename(&love, local_bin.join("love2d")).unwrap();
        assert!(
            love_launch_path_env_with(&launcher, &search_dirs, None)
                .unwrap()
                .is_some()
        );

        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn adopts_an_existing_loenn_install_without_metadata() {
        let root = test_dir("adopted-loenn-root");
        let root_string = root.to_string_lossy().into_owned();

        #[cfg(target_os = "windows")]
        let expected = {
            fs::write(root.join("L\u{00f6}nn.exe"), b"executable").unwrap();
            root.join("L\u{00f6}nn.exe")
        };
        #[cfg(target_os = "linux")]
        let expected = {
            fs::write(root.join("Loenn.AppImage"), b"executable").unwrap();
            root.join("Loenn.AppImage")
        };
        #[cfg(target_os = "macos")]
        let expected = {
            let inner = root.join("L\u{00f6}nn.app").join("Contents/MacOS");
            fs::create_dir_all(&inner).unwrap();
            fs::write(inner.join("love"), b"executable").unwrap();
            inner.join("love")
        };

        assert_eq!(detect_loenn_executable(&root), Some(expected.clone()));
        let state = get_loenn_state_impl(&root_string);
        assert!(state.installed);
        assert_eq!(state.version, None);
        assert_eq!(state.edition, None);
        assert_eq!(state.path.as_deref(), Some(root.to_string_lossy().as_ref()));

        fs::remove_dir_all(root).unwrap();
    }

    /// Creates a directory the editor accepts as a Celeste install.
    fn write_fake_celeste_dir(path: &Path) {
        fs::create_dir_all(path.join("Content").join("Graphics").join("Atlases")).unwrap();
        fs::write(path.join("Celeste.exe"), b"executable").unwrap();
        fs::write(
            path.join("Content")
                .join("Graphics")
                .join("Atlases")
                .join("Gameplay.meta"),
            b"meta",
        )
        .unwrap();
    }

    fn escaped_for_lua(path: &Path) -> String {
        path.to_string_lossy().replace('\\', "\\\\")
    }

    #[test]
    fn prefills_the_loenn_game_directory_in_a_fresh_settings_file() {
        let root = test_dir("loenn-prefill-fresh");
        let game = root.join("Celeste");
        write_fake_celeste_dir(&game);
        let settings = root.join("Loenn").join("loenn2-settings.conf");

        assert!(prefill_loenn_game_directory(&settings, game.to_string_lossy().as_ref()).unwrap());

        let written = fs::read_to_string(&settings).unwrap();
        assert!(written.contains(&format!(
            "celesteGameDirectory = \"{}\"",
            escaped_for_lua(&game)
        )));
        assert_eq!(
            find_lua_top_level_string(&written, "celesteGameDirectory")
                .unwrap()
                .value
                .as_deref(),
            Some(game.to_string_lossy().as_ref())
        );
        assert!(
            !PathBuf::from(format!("{}.saving", settings.display())).exists(),
            "the staged settings file must be swapped in"
        );

        // Already configured: a later launch must leave the file untouched.
        assert!(!prefill_loenn_game_directory(&settings, game.to_string_lossy().as_ref()).unwrap());
        assert_eq!(fs::read_to_string(&settings).unwrap(), written);

        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn loenn_prefill_keeps_the_rest_of_the_settings_file() {
        let root = test_dir("loenn-prefill-existing");
        let game = root.join("Celeste");
        write_fake_celeste_dir(&game);
        let settings = root.join("settings.conf");
        let original = concat!(
            "{\n",
            "    backups = {\n",
            "        enabled = true\n",
            "    },\n",
            "    celesteGameDirectory = \"D:\\\\Old\\\\Celeste\",\n",
            "    editor = {\n",
            "        celesteGameDirectory = \"nested-value\",\n",
            "        sortRoomsOnSave = true\n",
            "    }\n",
            "}\n"
        );
        fs::write(&settings, original).unwrap();

        assert!(prefill_loenn_game_directory(&settings, game.to_string_lossy().as_ref()).unwrap());
        let written = fs::read_to_string(&settings).unwrap();

        // Only the stale top-level entry is replaced; everything else stays byte for byte.
        assert!(!written.contains("D:\\\\Old\\\\Celeste"));
        assert!(written.contains(&format!(
            "celesteGameDirectory = \"{}\"",
            escaped_for_lua(&game)
        )));
        assert!(written.contains("celesteGameDirectory = \"nested-value\""));
        assert!(written.contains("sortRoomsOnSave = true"));
        assert!(written.contains("backups = {\n        enabled = true\n    },"));

        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn loenn_prefill_keeps_a_game_directory_the_user_already_set() {
        let root = test_dir("loenn-prefill-kind");
        let user_game = root.join("Celeste");
        write_fake_celeste_dir(&user_game);
        let listed_game = root.join("ListedCeleste");
        write_fake_celeste_dir(&listed_game);
        let settings = root.join("loenn2-settings.conf");
        let original = format!(
            "{{\n    celesteGameDirectory = \"{}\"\n}}\n",
            escaped_for_lua(&user_game)
        );
        fs::write(&settings, &original).unwrap();

        assert!(
            !prefill_loenn_game_directory(&settings, listed_game.to_string_lossy().as_ref())
                .unwrap()
        );
        assert_eq!(fs::read_to_string(&settings).unwrap(), original);

        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn selects_the_loenn_settings_file_the_installed_edition_reads() {
        let root = test_dir("loenn-settings-file");
        let storage = root.join("Loenn");
        fs::create_dir_all(&storage).unwrap();

        assert_eq!(
            loenn_settings_file(&storage, None),
            storage.join("settings.conf")
        );
        assert_eq!(
            loenn_settings_file(&storage, Some("ultra")),
            storage.join("loenn2-settings.conf")
        );

        // Ultra migrates the shared file while its own file is missing.
        fs::write(storage.join("settings.conf"), "{\n}\n").unwrap();
        assert_eq!(
            loenn_settings_file(&storage, Some("ultra")),
            storage.join("settings.conf")
        );

        fs::write(storage.join("loenn2-settings.conf"), "{\n}\n").unwrap();
        assert_eq!(
            loenn_settings_file(&storage, Some("ultra")),
            storage.join("loenn2-settings.conf")
        );

        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn resolves_the_loenn_game_directory_like_the_editor_does() {
        let root = test_dir("loenn-cleanup-path");
        let game = root.join("Celeste");
        write_fake_celeste_dir(&game);
        fs::create_dir_all(game.join("orig")).unwrap();

        // A file inside the install resolves to the install directory.
        let executable = game.join("Celeste.exe");
        assert_eq!(
            loenn_game_directory(executable.to_string_lossy().as_ref()),
            game
        );
        // Everest's unmodified copy resolves to the real game directory above it.
        let orig = game.join("orig");
        assert_eq!(loenn_game_directory(orig.to_string_lossy().as_ref()), game);

        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn rejects_unrecognized_zip_archives() {
        let root = test_dir("drop-unknown");
        let package = root.join("unknown.zip");
        write_zip(&package, &[("readme.txt", b"not a package")]);

        assert!(classify_local_package(&package).is_err());

        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn cleans_stale_mod_download_sidecars() {
        let root = test_dir("download-cleanup");
        let mods = root.join("Mods");
        fs::create_dir_all(&mods).unwrap();
        fs::write(mods.join("Example.zip.celemod"), b"partial").unwrap();
        fs::write(mods.join("Keep.zip"), b"installed").unwrap();
        fs::write(mods.join("Keep.celemod"), b"unrelated").unwrap();

        assert_eq!(cleanup_mod_download_temp_files_impl(&mods).unwrap(), 1);
        assert!(!mods.join("Example.zip.celemod").exists());
        assert!(mods.join("Keep.zip").exists());
        assert!(mods.join("Keep.celemod").exists());

        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn invalid_mod_update_keeps_the_installed_archive() {
        let root = test_dir("invalid-mod-update");
        let mods = root.join("Mods");
        fs::create_dir_all(&mods).unwrap();
        let destination = mods.join("CanvasContest.zip");
        let temporary = mod_download_sidecar_path(&destination);
        write_zip(
            &destination,
            &[
                ("everest.yaml", b"- Name: CanvasContest\n  Version: 1.0.8\n"),
                ("Maps/CanvasContest/old.bin", b"old map"),
            ],
        );
        write_zip(&temporary, &[("readme.txt", b"incomplete update")]);

        assert!(commit_downloaded_mod_archive(&temporary, &destination).is_err());
        let installed = parse_mod_yaml(&destination).unwrap();
        assert_eq!(installed[0].version.as_deref(), Some("1.0.8"));
        let mut archive = zip::ZipArchive::new(fs::File::open(&destination).unwrap()).unwrap();
        assert!(archive.by_name("Maps/CanvasContest/old.bin").is_ok());

        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn valid_mod_update_replaces_the_installed_archive_after_validation() {
        let root = test_dir("valid-mod-update");
        let mods = root.join("Mods");
        fs::create_dir_all(&mods).unwrap();
        let destination = mods.join("CanvasContest.zip");
        let temporary = mod_download_sidecar_path(&destination);
        write_zip(
            &destination,
            &[("everest.yaml", b"- Name: CanvasContest\n  Version: 1.0.8\n")],
        );
        write_zip(
            &temporary,
            &[
                ("everest.yaml", b"- Name: CanvasContest\n  Version: 1.0.9\n"),
                ("Maps/CanvasContest/new.bin", b"new map"),
            ],
        );

        let metadata = commit_downloaded_mod_archive(&temporary, &destination).unwrap();
        assert_eq!(metadata[0].version.as_deref(), Some("1.0.9"));
        assert!(!temporary.exists());
        let mut archive = zip::ZipArchive::new(fs::File::open(&destination).unwrap()).unwrap();
        assert!(archive.by_name("Maps/CanvasContest/new.bin").is_ok());

        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn deletes_mod_archives_and_directories() {
        let root = test_dir("delete-mod-files");
        let archive = root.join("Archive.zip");
        let directory = root.join("DirectoryMod");
        fs::write(&archive, b"archive").unwrap();
        fs::create_dir_all(directory.join("nested")).unwrap();
        fs::write(directory.join("nested").join("file.txt"), b"folder mod").unwrap();

        delete_mod_files_sync(
            root.to_str().unwrap(),
            &["Archive.zip".to_string(), "DirectoryMod".to_string()],
        )
        .unwrap();

        assert!(!archive.exists());
        assert!(!directory.exists());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn dependency_graph_flattens_and_deduplicates_tasks() {
        let root = test_dir("dependency-graph");
        let graph = HashMap::from([
            (
                "a".to_string(),
                GraphMod {
                    url: "https://example.invalid/a.zip".to_string(),
                    mirror_name: String::new(),
                    dependencies: vec![GraphDependency {
                        name: "Shared".to_string(),
                        version: "1.0.0".to_string(),
                    }],
                    _optional_dependencies: Vec::new(),
                },
            ),
            (
                "b".to_string(),
                GraphMod {
                    url: "https://example.invalid/b.zip".to_string(),
                    mirror_name: String::new(),
                    dependencies: vec![GraphDependency {
                        name: "shared".to_string(),
                        version: "1.0.0".to_string(),
                    }],
                    _optional_dependencies: Vec::new(),
                },
            ),
            (
                "shared".to_string(),
                GraphMod {
                    url: "https://example.invalid/shared.zip".to_string(),
                    mirror_name: String::new(),
                    dependencies: Vec::new(),
                    _optional_dependencies: Vec::new(),
                },
            ),
        ]);
        let mut tasks = vec![
            ModTaskInfo {
                name: "A".to_string(),
                url: graph["a"].url.clone(),
                dest: root.join("A.zip").to_string_lossy().to_string(),
                requested: true,
                dependencies: Vec::new(),
                cancel_key: "A".to_string(),
                status: DownloadStatus::Waiting,
                mirror_preparing: false,
                data: "0".to_string(),
                downloaded_bytes: 0,
                total_bytes: 0,
                speed_bytes_per_sec: 0.0,
            },
            ModTaskInfo {
                name: "B".to_string(),
                url: graph["b"].url.clone(),
                dest: root.join("B.zip").to_string_lossy().to_string(),
                requested: true,
                dependencies: Vec::new(),
                cancel_key: "A".to_string(),
                status: DownloadStatus::Waiting,
                mirror_preparing: false,
                data: "0".to_string(),
                downloaded_bytes: 0,
                total_bytes: 0,
                speed_bytes_per_sec: 0.0,
            },
        ];
        expand_dependency_graph(
            &mut tasks,
            &[],
            &HashMap::new(),
            &graph,
            root.to_string_lossy().as_ref(),
            None,
        )
        .unwrap();
        assert_eq!(tasks.len(), 3);
        assert_eq!(tasks[0].dependencies, vec!["Shared"]);
        assert_eq!(tasks[1].dependencies, vec!["Shared"]);
        assert!(!tasks[2].requested);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn dependency_graph_uses_selected_mirror_instead_of_direct_gamebanana() {
        let root = test_dir("dependency-graph-mirror");
        let graph = parse_mod_dependency_graph(concat!(
            "StrawberryJam2021:\n",
            "  URL: https://gamebanana.com/mmdl/1823799\n",
            "  MirrorName: '1823799'\n",
            "  Dependencies:\n",
            "  - Name: StrawberryJam2021Assets\n",
            "    Version: 1.0.1\n",
            "  - Name: StrawberryJam2021AudioA\n",
            "    Version: 1.0.4\n",
            "  OptionalDependencies: []\n",
            "StrawberryJam2021Assets:\n",
            "  URL: https://gamebanana.com/mmdl/941090\n",
            "  MirrorName: '941090'\n",
            "  Dependencies: []\n",
            "  OptionalDependencies: []\n",
            "StrawberryJam2021AudioA:\n",
            "  URL: https://gamebanana.com/mmdl/1060720\n",
            "  MirrorName: '1060720'\n",
            "  Dependencies: []\n",
            "  OptionalDependencies: []\n",
        ))
        .unwrap();
        let mod_data = HashMap::from([(
            "StrawberryJam2021Assets".to_string(),
            everest::ModInfoCached {
                name: "StrawberryJam2021Assets".to_string(),
                version: "1.0.1".to_string(),
                game_banana_id: 424541,
                game_banana_file_id: 941090,
                download_url: "https://celeste.weg.fan/api/v2/download/files/111111".to_string(),
                xx_hash: Vec::new(),
            },
        )]);

        let make_root = |url: &str| {
            vec![ModTaskInfo {
                name: "StrawberryJam2021".to_string(),
                url: url.to_string(),
                dest: root
                    .join("StrawberryJam2021.zip")
                    .to_string_lossy()
                    .to_string(),
                requested: true,
                dependencies: Vec::new(),
                cancel_key: "StrawberryJam2021".to_string(),
                status: DownloadStatus::Waiting,
                mirror_preparing: false,
                data: "0".to_string(),
                downloaded_bytes: 0,
                total_bytes: 0,
                speed_bytes_per_sec: 0.0,
            }]
        };

        // weg.fan mirror: matching catalog entry uses direct files/{id}; uncached falls back to gamebanana-files/{gb_id}.
        let mut wegfan_tasks =
            make_root("https://celeste.weg.fan/api/v2/download/gamebanana-files/1823799");
        expand_dependency_graph(
            &mut wegfan_tasks,
            &[],
            &mod_data,
            &graph,
            root.to_string_lossy().as_ref(),
            None,
        )
        .unwrap();
        assert_eq!(
            wegfan_tasks[1].url,
            "https://celeste.weg.fan/api/v2/download/files/111111"
        );
        assert_eq!(
            wegfan_tasks[2].url,
            "https://celeste.weg.fan/api/v2/download/gamebanana-files/1060720"
        );

        // 0x0a.de mirror rewrites GameBanana dependency URLs to banana-mirror.
        let mut jade_tasks =
            make_root("https://celestemodupdater.0x0a.de/banana-mirror/1823799.zip");
        expand_dependency_graph(
            &mut jade_tasks,
            &[],
            &mod_data,
            &graph,
            root.to_string_lossy().as_ref(),
            Some(DownloadMirror::ZeroX0ade),
        )
        .unwrap();
        assert_eq!(
            jade_tasks[1].url,
            "https://celestemodupdater.0x0a.de/banana-mirror/941090.zip"
        );
        assert_eq!(
            jade_tasks[2].url,
            "https://celestemodupdater.0x0a.de/banana-mirror/1060720.zip"
        );

        // Direct GameBanana keeps the graph's mmdl URL.
        let mut gb_tasks = make_root("https://gamebanana.com/dl/1823799");
        expand_dependency_graph(
            &mut gb_tasks,
            &[],
            &mod_data,
            &graph,
            root.to_string_lossy().as_ref(),
            Some(DownloadMirror::GameBanana),
        )
        .unwrap();
        assert_eq!(gb_tasks[1].url, "https://gamebanana.com/mmdl/941090");
        assert_eq!(gb_tasks[2].url, "https://gamebanana.com/mmdl/1060720");

        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn dependency_graph_parses_uppercase_url_field() {
        let graph = parse_mod_dependency_graph(
            "Demo:\n  URL: https://example.invalid/demo.zip\n  MirrorName: '42'\n  Dependencies: []\n  OptionalDependencies: []\n",
        )
        .unwrap();
        assert_eq!(graph["demo"].url, "https://example.invalid/demo.zip");
    }

    #[test]
    fn dependency_graph_preserves_apostrophe_names_and_edges() {
        let graph = parse_mod_dependency_graph(
            "Monika's D-Sides:\n  URL: https://example.invalid/root.zip\n  Dependencies:\n  - Name: Monika's D-Sides Audio\n    Version: 1.4.0\n  OptionalDependencies: []\nMonika's D-Sides Audio:\n  URL: https://example.invalid/audio.zip\n  Dependencies: []\n  OptionalDependencies: []\n",
        )
        .unwrap();
        assert_eq!(
            graph["monika's d-sides"].dependencies[0].name,
            "Monika's D-Sides Audio"
        );
    }

    #[test]
    fn enable_downloaded_mod_adds_it_to_active_profile() {
        let root = test_dir("download-default-enable-profile");
        let game_path = root.join("game");
        fs::create_dir_all(game_path.join("Mods")).unwrap();
        let game_path_string = game_path.to_string_lossy().into_owned();

        blacklist::new_mod_blacklist_profile(&game_path_string, "Default").unwrap();
        blacklist::apply_mod_blacklist_profiles(&game_path_string, &["Default".into()], &[])
            .unwrap();

        let package = root.join("New Mod.zip");
        write_zip(
            &package,
            &[("everest.yaml", b"- Name: NewMod\n  Version: 1.0.0\n")],
        );
        let installed = install_local_mod(&game_path, &package).unwrap();

        enable_installed_local_mods(
            &game_path_string,
            std::slice::from_ref(&installed),
            true,
            "Default",
            &[],
        )
        .unwrap();

        let profiles = blacklist::get_mod_blacklist_profiles(&game_path_string);
        let default_profile = profiles
            .iter()
            .find(|profile| profile.name == "Default")
            .unwrap();
        assert!(
            default_profile
                .enabled_mods
                .iter()
                .any(|name| name == &installed.0),
            "downloaded Mod should be enabled in the active profile"
        );
        let blacklist = fs::read_to_string(game_path.join("Mods").join("blacklist.txt")).unwrap();
        assert!(
            !blacklist
                .lines()
                .any(|line| line.trim().eq_ignore_ascii_case(&installed.1)),
            "enabled Mod must not be blacklisted"
        );

        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn enabling_downloaded_mod_also_enables_installed_required_dependencies() {
        let root = test_dir("download-default-enable-dependencies");
        let game_path = root.join("game");
        fs::create_dir_all(game_path.join("Mods")).unwrap();
        let game_path_string = game_path.to_string_lossy().into_owned();

        blacklist::new_mod_blacklist_profile(&game_path_string, "Default").unwrap();
        blacklist::apply_mod_blacklist_profiles(&game_path_string, &["Default".into()], &[])
            .unwrap();

        let dependency_package = root.join("Dependency.zip");
        write_zip(
            &dependency_package,
            &[("everest.yaml", b"- Name: Dependency\n  Version: 1.0.0\n")],
        );
        install_local_mod(&game_path, &dependency_package).unwrap();

        let root_package = root.join("Root.zip");
        write_zip(
            &root_package,
            &[(
                "everest.yaml",
                b"- Name: Root\n  Version: 1.0.0\n  Dependencies:\n    - Name: Dependency\n      Version: 1.0.0\n",
            )],
        );
        install_local_mod(&game_path, &root_package).unwrap();

        let installed = get_installed_mods_sync(game_path.join("Mods").to_string_lossy().into());
        let enabled = collect_required_installed_mods(&["Root".to_string()], &installed);
        enable_installed_local_mods(&game_path_string, &enabled, true, "Default", &[]).unwrap();

        let profiles = blacklist::get_mod_blacklist_profiles(&game_path_string);
        let default_profile = profiles
            .iter()
            .find(|profile| profile.name == "Default")
            .unwrap();
        assert!(
            default_profile
                .enabled_mods
                .iter()
                .any(|name| name == "Root")
        );
        assert!(
            default_profile
                .enabled_mods
                .iter()
                .any(|name| name == "Dependency")
        );

        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn disable_downloaded_mod_blacklists_it_in_profile_mode() {
        let root = test_dir("download-default-disable-profile");
        let game_path = root.join("game");
        fs::create_dir_all(game_path.join("Mods")).unwrap();
        let game_path_string = game_path.to_string_lossy().into_owned();

        blacklist::new_mod_blacklist_profile(&game_path_string, "Default").unwrap();
        blacklist::apply_mod_blacklist_profiles(&game_path_string, &["Default".into()], &[])
            .unwrap();

        let package = root.join("New Mod.zip");
        write_zip(
            &package,
            &[("everest.yaml", b"- Name: NewMod\n  Version: 1.0.0\n")],
        );
        let installed = install_local_mod(&game_path, &package).unwrap();

        disable_installed_local_mods(
            &game_path_string,
            std::slice::from_ref(&installed),
            true,
            "Default",
            &[],
        )
        .unwrap();

        let blacklist = fs::read_to_string(game_path.join("Mods").join("blacklist.txt")).unwrap();
        assert!(
            blacklist
                .lines()
                .any(|line| line.trim().eq_ignore_ascii_case(&installed.1)),
            "disabled Mod must be blacklisted"
        );
        let profiles = blacklist::get_mod_blacklist_profiles(&game_path_string);
        let default_profile = profiles
            .iter()
            .find(|profile| profile.name == "Default")
            .unwrap();
        assert!(
            !default_profile
                .enabled_mods
                .iter()
                .any(|name| name == &installed.0),
            "disabled Mod must leave the active profile"
        );

        fs::remove_dir_all(root).unwrap();
    }

    fn install_mod(game_path: &Path, root: &Path, file: &str, name: &str) {
        let package = root.join(file);
        write_zip(
            &package,
            &[(
                "everest.yaml",
                format!("- Name: {name}\n  Version: 1.0.0\n").as_bytes(),
            )],
        );
        install_local_mod(game_path, &package).unwrap();
    }

    /// A fresh game folder has no profiles yet, so the UI passes no profile name
    /// and profile mode is on by default.  The download must not rewrite
    /// blacklist.txt as an empty whitelist, which would disable every Mod.
    #[test]
    fn downloaded_mod_stays_enabled_without_any_profile() {
        let root = test_dir("download-no-profile");
        let game_path = root.join("game");
        fs::create_dir_all(game_path.join("Mods")).unwrap();
        let game_path_string = game_path.to_string_lossy().into_owned();

        install_mod(&game_path, &root, "Existing.zip", "Existing");
        let installed = {
            let package = root.join("New Mod.zip");
            write_zip(
                &package,
                &[("everest.yaml", b"- Name: NewMod\n  Version: 1.0.0\n")],
            );
            install_local_mod(&game_path, &package).unwrap()
        };

        enable_installed_local_mods(
            &game_path_string,
            std::slice::from_ref(&installed),
            true,
            "",
            &[],
        )
        .unwrap();

        let blacklist =
            fs::read_to_string(game_path.join("Mods").join("blacklist.txt")).unwrap_or_default();
        assert!(
            !blacklist
                .lines()
                .any(|line| line.trim().eq_ignore_ascii_case(&installed.1)),
            "a downloaded Mod must not be blacklisted when no profile exists yet"
        );
        assert!(
            !blacklist
                .lines()
                .any(|line| line.trim().eq_ignore_ascii_case("Existing.zip")),
            "existing Mods must not be blacklisted either"
        );

        fs::remove_dir_all(root).unwrap();
    }

    /// The profile exists on disk but the UI has not loaded its state yet (fresh
    /// start, or the first load failed), so it passes an empty name.
    #[test]
    fn downloaded_mod_is_enabled_when_profile_state_is_not_loaded() {
        let root = test_dir("download-profile-not-loaded");
        let game_path = root.join("game");
        fs::create_dir_all(game_path.join("Mods")).unwrap();
        let game_path_string = game_path.to_string_lossy().into_owned();

        blacklist::new_mod_blacklist_profile(&game_path_string, "Default").unwrap();
        blacklist::apply_mod_blacklist_profiles(&game_path_string, &["Default".into()], &[])
            .unwrap();

        install_mod(&game_path, &root, "New Mod.zip", "NewMod");
        let installed = get_installed_mods_sync(game_path.join("Mods").to_string_lossy().into())
            .into_iter()
            .map(|mod_info| (mod_info.name, mod_info.file))
            .find(|(name, _)| name == "NewMod")
            .unwrap();

        enable_installed_local_mods(
            &game_path_string,
            std::slice::from_ref(&installed),
            true,
            "",
            &[],
        )
        .unwrap();

        let profiles = blacklist::get_mod_blacklist_profiles(&game_path_string);
        let default_profile = profiles.iter().find(|p| p.name == "Default").unwrap();
        assert!(
            default_profile
                .enabled_mods
                .iter()
                .any(|name| name == &installed.0),
            "the downloaded Mod must be enabled in the only profile"
        );

        fs::remove_dir_all(root).unwrap();
    }

    /// The name the UI kept can be stale (renamed or deleted profile); the Mod
    /// must still land in a profile that exists instead of failing silently.
    #[test]
    fn downloaded_mod_is_enabled_when_profile_name_is_stale() {
        let root = test_dir("download-profile-stale-name");
        let game_path = root.join("game");
        fs::create_dir_all(game_path.join("Mods")).unwrap();
        let game_path_string = game_path.to_string_lossy().into_owned();

        blacklist::new_mod_blacklist_profile(&game_path_string, "Default").unwrap();
        blacklist::apply_mod_blacklist_profiles(&game_path_string, &["Default".into()], &[])
            .unwrap();

        install_mod(&game_path, &root, "New Mod.zip", "NewMod");
        let installed = get_installed_mods_sync(game_path.join("Mods").to_string_lossy().into())
            .into_iter()
            .map(|mod_info| (mod_info.name, mod_info.file))
            .find(|(name, _)| name == "NewMod")
            .unwrap();

        enable_installed_local_mods(
            &game_path_string,
            std::slice::from_ref(&installed),
            true,
            "Removed Profile",
            &[],
        )
        .unwrap();

        let profiles = blacklist::get_mod_blacklist_profiles(&game_path_string);
        assert!(
            profiles
                .iter()
                .any(|profile| profile.enabled_mods.iter().any(|name| name == &installed.0)),
            "a stale profile name must fall back to a profile that exists"
        );

        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn enable_downloaded_mod_removes_direct_blacklist_entry() {
        let root = test_dir("download-default-enable-direct");
        let game_path = root.join("game");
        fs::create_dir_all(game_path.join("Mods")).unwrap();
        let game_path_string = game_path.to_string_lossy().into_owned();

        let package = root.join("New Mod.zip");
        write_zip(
            &package,
            &[("everest.yaml", b"- Name: NewMod\n  Version: 1.0.0\n")],
        );
        let installed = install_local_mod(&game_path, &package).unwrap();
        fs::write(
            game_path.join("Mods").join("blacklist.txt"),
            format!("{}\n", installed.1),
        )
        .unwrap();

        enable_installed_local_mods(
            &game_path_string,
            std::slice::from_ref(&installed),
            false,
            "",
            &[],
        )
        .unwrap();

        let blacklist = fs::read_to_string(game_path.join("Mods").join("blacklist.txt")).unwrap();
        assert!(
            !blacklist
                .lines()
                .any(|line| line.trim().eq_ignore_ascii_case(&installed.1)),
            "enabled Mod must be removed from the direct blacklist"
        );

        fs::remove_dir_all(root).unwrap();
    }
}

#[tauri::command]
async fn cancel_mod_download(name: String) -> bool {
    if let Some(flag) = DOWNLOAD_CANCEL_FLAGS.lock().unwrap().get(&name) {
        flag.store(true, Ordering::Relaxed);
        true
    } else {
        false
    }
}

#[tauri::command]
async fn set_mod_download_paused(name: String, paused: bool) -> bool {
    if let Some(flag) = DOWNLOAD_PAUSE_FLAGS.lock().unwrap().get(&name) {
        flag.store(paused, Ordering::Relaxed);
        true
    } else {
        false
    }
}

#[tauri::command]
async fn cleanup_mod_download_temp_files(game_path: String) -> Result<usize, String> {
    run_blocking_result(move || {
        cleanup_game_mod_download_temp_files(Path::new(&game_path))
            .map_err(|error| format!("{error:#}"))
    })
    .await
}

/// Starts watching `<game_path>/Mods` so the frontend can reload the Mod list
/// when Everest or another tool installs Mods behind CeleMod's back. Passing an
/// empty path stops watching.
#[tauri::command]
async fn configure_mods_watcher(app: tauri::AppHandle, game_path: String) -> Result<String, String> {
    run_blocking_result(move || {
        let game_path = game_path.trim();
        if game_path.is_empty() {
            mods_watch::stop();
            return Ok(String::new());
        }
        let game_path = normalize_game_path_impl(game_path);
        mods_watch::watch(Path::new(&game_path), move |event| {
            if let Err(error) = app.emit(mods_watch::MODS_CHANGED_EVENT, &event) {
                crate::logging::warn(format_args!(
                    "Failed to report Mods folder changes: {error}"
                ));
            }
        })
        .map_err(|error| {
            let message = format!("Failed to watch the Mods folder: {error:#}");
            crate::logging::warn(format_args!("{message}"));
            message
        })?;
        Ok(game_path)
    })
    .await
}

#[tauri::command]
async fn get_celeste_dirs() -> Result<String, String> {
    run_blocking(|| {
        if is_test_mode() {
            return get_test_game_path().to_string_lossy().to_string();
        }
        get_celestes()
            .iter()
            .filter_map(|game| game.path.as_ref())
            .map(|path| normalize_game_path_buf(path))
            .map(|path| path.to_string_lossy().to_string())
            .collect::<Vec<_>>()
            .join("\n")
    })
    .await
}

fn start_game_directly_with_loader_impl(
    path: String,
    origin: bool,
    legacy_loader: bool,
) -> anyhow::Result<()> {
    #[cfg(target_os = "android")]
    return crate::android::launch(&path, origin, legacy_loader);
    #[cfg(not(target_os = "android"))]
    {
        let path = normalize_game_path_impl(&path);
        let path = Path::new(&path);

        #[cfg(windows)]
        let game = path.join("Celeste.exe");
        #[cfg(all(unix, not(target_os = "macos")))]
        let game = path.join("Celeste");
        #[cfg(target_os = "macos")]
        let game = {
            let direct = path.join("Celeste");
            if direct.exists() {
                direct
            } else if path.file_name().and_then(|name| name.to_str()) == Some("Resources") {
                path.parent().unwrap_or(path).join("MacOS").join("Celeste")
            } else {
                direct
            }
        };

        let game_origin = path.join("orig").join(
            game.file_name()
                .unwrap_or_else(|| std::ffi::OsStr::new("Celeste")),
        );
        let executable = if origin && game_origin.exists() {
            &game_origin
        } else {
            &game
        };
        let mut command = std::process::Command::new(executable);
        if origin && game_origin.exists() {
            command.arg("--vanilla");
        }
        if legacy_loader {
            configure_legacy_loader_environment(&mut command);
        }
        command.spawn()?;
        Ok(())
    }
}

const EVEREST_ULTRA_SLOW_START_ENVIRONMENT: [(&str, &str); 3] = [
    ("EVEREST_PARALLEL_LOAD", "0"),
    ("EVEREST_ILHOOK_STARTUP_TRANSACTION", "0"),
    ("EVEREST_LOADER_PGO_REORDER", "0"),
];

fn configure_legacy_loader_environment(command: &mut std::process::Command) {
    // EverestUltra reads these switches from the launched Celeste process. Keep
    // them process-local so a slow start does not change the user's normal setup.
    command.envs(EVEREST_ULTRA_SLOW_START_ENVIRONMENT);
}

fn start_game_directly_impl(path: String, origin: bool) -> anyhow::Result<()> {
    start_game_directly_with_loader_impl(path, origin, false)
}

fn stop_celeste_for_restart(game_path: &Path) -> anyhow::Result<usize> {
    use sysinfo::{ProcessExt, System, SystemExt};

    fn comparable_path(path: &Path) -> String {
        let value = path.to_string_lossy().replace('/', "\\");
        #[cfg(target_os = "windows")]
        let value = value.strip_prefix(r"\\?\").unwrap_or(&value).to_lowercase();
        value.trim_end_matches('\\').to_string()
    }

    let game_directory = comparable_path(game_path);
    let mut system = System::new();
    system.refresh_processes();
    let mut stopped = 0;
    for process in system.processes().values() {
        let process_name = process.name().to_ascii_lowercase();
        if process_name != "celeste" && process_name != "celeste.exe" {
            continue;
        }
        let executable = process.exe();
        let executable_directory = executable.parent().map(comparable_path).unwrap_or_default();
        let matches_game = executable_directory == game_directory || {
            #[cfg(target_os = "macos")]
            {
                game_path.file_name().and_then(|name| name.to_str()) == Some("Resources")
                    && game_path
                        .parent()
                        .map(|contents| comparable_path(&contents.join("MacOS")))
                        .is_some_and(|directory| executable_directory == directory)
            }
            #[cfg(not(target_os = "macos"))]
            {
                false
            }
        };
        if matches_game && process.kill() {
            stopped += 1;
        }
    }
    if stopped > 0 {
        std::thread::sleep(Duration::from_millis(450));
    }
    Ok(stopped)
}

fn restart_game_with_loader_impl(game_path: String, legacy_loader: bool) -> anyhow::Result<()> {
    let game_path = normalize_game_path_impl(&game_path);
    stop_celeste_for_restart(Path::new(&game_path))?;
    start_game_directly_with_loader_impl(game_path, false, legacy_loader)
}

#[derive(Deserialize, Serialize)]
struct LoennInstallMetadata {
    version: String,
    executable: String,
    #[serde(default)]
    edition: Option<String>,
}

struct LoennPackage<'a> {
    version: &'a str,
    url: &'a str,
    package_type: &'a str,
    file_name: &'a str,
    executable: &'a str,
    sha256: &'a str,
    edition: Option<&'a str>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct LoennState {
    installed: bool,
    version: Option<String>,
    edition: Option<String>,
    path: Option<String>,
}

fn normalize_loenn_edition(edition: Option<&str>) -> Option<String> {
    edition
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(ToString::to_string)
}

fn infer_loenn_edition_from_executable(executable: &Path) -> Option<String> {
    let is_sh = executable
        .file_name()
        .and_then(|name| name.to_str())
        .is_some_and(|name| name.ends_with(".sh"));
    is_sh.then(|| "ultra".to_string())
}

fn default_loenn_root_dir() -> anyhow::Result<PathBuf> {
    let data_dir = dirs::data_local_dir()
        .or_else(dirs::data_dir)
        .context("Failed to find the local application data directory")?;
    Ok(data_dir.join("CeleMod").join("Loenn"))
}

fn loenn_root_dir(install_root: &str) -> anyhow::Result<PathBuf> {
    let install_root = install_root.trim();
    if install_root.is_empty() {
        return default_loenn_root_dir();
    }
    let path = PathBuf::from(install_root);
    if !path.is_absolute() {
        bail!("Loenn installation path must be absolute");
    }
    if path.is_file() {
        bail!(
            "Loenn installation path points to a file: {}",
            path.display()
        );
    }
    Ok(path)
}

const LOENN_METADATA_FILE: &str = "celemod-loenn.json";

fn read_loenn_metadata_at(install_dir: &Path) -> anyhow::Result<LoennInstallMetadata> {
    let metadata_path = install_dir.join(LOENN_METADATA_FILE);
    let metadata = std::fs::read_to_string(&metadata_path)
        .with_context(|| format!("Failed to read {}", metadata_path.display()))?;
    serde_json::from_str(&metadata).context("Invalid Loenn installation metadata")
}

fn safe_relative_path(value: &str) -> anyhow::Result<PathBuf> {
    let path = Path::new(value);
    if path.is_absolute()
        || path
            .components()
            .any(|component| !matches!(component, std::path::Component::Normal(_)))
    {
        bail!("Invalid relative path: {value}");
    }
    Ok(path.to_path_buf())
}

/// Resolves the executable of a CeleMod-managed Lönn install. The current layout
/// keeps everything directly under `root`; older CeleMod builds nested it under
/// `root/current`, so fall back to that for forward compatibility.
fn managed_loenn_executable(root: &Path) -> Option<PathBuf> {
    let legacy = root.join("current");
    for install_dir in [root, legacy.as_path()] {
        if let Ok(metadata) = read_loenn_metadata_at(install_dir)
            && let Ok(relative) = safe_relative_path(&metadata.executable)
        {
            let executable = install_dir.join(relative);
            if executable.is_file() {
                return Some(executable);
            }
        }
    }
    None
}

fn detect_loenn_executable_for_platform(dir: &Path, target_os: &str) -> Option<PathBuf> {
    match target_os {
        "windows" => {
            for name in ["L\u{00f6}nn.exe", "Lonn.exe"] {
                let candidate = dir.join(name);
                if candidate.is_file() {
                    return Some(candidate);
                }
            }
        }
        "linux" => {
            // Clöver (formerly Loenn Ultra) renamed its launcher from Lönn.sh to Clöver.sh in
            // v1.1.29, so accept both spellings as well as their ASCII variants.
            for name in ["L\u{00f6}nn.sh", "Lonn.sh", "Cl\u{00f6}ver.sh", "Clover.sh"] {
                let candidate = dir.join(name);
                if candidate.is_file() {
                    return Some(candidate);
                }
            }
            if let Ok(entries) = std::fs::read_dir(dir) {
                for entry in entries.flatten() {
                    let path = entry.path();
                    let is_appimage = path
                        .file_name()
                        .and_then(|name| name.to_str())
                        .is_some_and(|name| name.ends_with(".AppImage"));
                    if path.is_file() && is_appimage {
                        return Some(path);
                    }
                }
            }
        }
        "macos" => {
            // The editor lives in an `.app` bundle whose name changed across releases
            // (Lönn.app, LoennUltra.app, Clover.app), so look inside every bundle instead of
            // hardcoding one name. Prefer the launcher script over the bundled `love` binary.
            let entries = std::fs::read_dir(dir).ok()?;
            let mut bundles: Vec<PathBuf> = entries
                .flatten()
                .map(|entry| entry.path())
                .filter(|path| {
                    path.is_dir()
                        && path
                            .file_name()
                            .and_then(|name| name.to_str())
                            .is_some_and(|name| name.ends_with(".app"))
                })
                .collect();
            bundles.sort();
            for bundle in bundles {
                let macos_dir = bundle.join("Contents").join("MacOS");
                for name in [
                    "L\u{00f6}nn.sh",
                    "Lonn.sh",
                    "Cl\u{00f6}ver.sh",
                    "Clover.sh",
                    "love",
                ] {
                    let candidate = macos_dir.join(name);
                    if candidate.is_file() {
                        return Some(candidate);
                    }
                }
            }
        }
        _ => {}
    }
    None
}

/// Best-effort detection of an existing Lönn install CeleMod did not create (no
/// `celemod-loenn.json`), so the user can adopt a folder they already have.
fn detect_loenn_executable(dir: &Path) -> Option<PathBuf> {
    detect_loenn_executable_for_platform(dir, std::env::consts::OS)
}

const LOENN_SETTINGS_FILE: &str = "settings.conf";
const LOENN_ULTRA_SETTINGS_FILE: &str = "loenn2-settings.conf";

/// Directory holding Loenn's own settings, mirrors `file_locations.getStorageDir()`.
fn loenn_storage_dir() -> Option<PathBuf> {
    match std::env::consts::OS {
        "windows" => dirs::data_local_dir().map(|dir| dir.join("Loenn")),
        "macos" => dirs::data_dir().map(|dir| dir.join("L\u{00f6}nn")),
        "linux" => match std::env::var_os("XDG_CONFIG_HOME").filter(|value| !value.is_empty()) {
            Some(config_dir) => Some(PathBuf::from(config_dir).join("L\u{00f6}nn")),
            None => dirs::home_dir().map(|home| home.join(".config").join("L\u{00f6}nn")),
        },
        _ => None,
    }
}

/// Loenn Ultra keeps its settings in a fork-specific file and copies the shared
/// `settings.conf` over when that file is still missing, so an Ultra install has to be
/// prefilled in the shared file in that one case to survive the migration.
fn loenn_settings_file(storage: &Path, edition: Option<&str>) -> PathBuf {
    let shared = storage.join(LOENN_SETTINGS_FILE);
    let fork = storage.join(LOENN_ULTRA_SETTINGS_FILE);
    if edition == Some("ultra") && !fork.is_file() && shared.is_file() {
        // The Ultra fork copies the shared file over on first start, so that copy is what
        // carries the prefilled directory (and keeps the user's existing settings).
        return shared;
    }
    if edition == Some("ultra") {
        return fork;
    }
    shared
}

/// Edition recorded by CeleMod for the install rooted at `root`.
fn installed_loenn_edition(root: &Path) -> Option<String> {
    let legacy = root.join("current");
    for install_dir in [root, legacy.as_path()] {
        if let Ok(metadata) = read_loenn_metadata_at(install_dir) {
            return normalize_loenn_edition(metadata.edition.as_deref());
        }
    }
    None
}

/// Mirrors Loenn's `startup.verifyCelesteDir`: what the editor accepts as a game folder
/// when deciding whether its first-start prompt can be skipped.
fn is_loenn_celeste_dir(path: &Path) -> bool {
    if !path.is_dir() {
        return false;
    }
    let has_game = path.join("Celeste.exe").is_file() || path.join("Celeste.dll").is_file();
    has_game
        && path
            .join("Content")
            .join("Graphics")
            .join("Atlases")
            .join("Gameplay.meta")
            .is_file()
}

/// Mirrors Loenn's `startup.cleanupPath`, which the editor applies before storing the
/// directory: the configured path has to be the game root, not a file or Everest's `orig`.
fn loenn_game_directory(game_path: &str) -> PathBuf {
    let path = normalize_game_path_buf(Path::new(game_path));
    let path = if path.is_file() {
        path.parent().map(Path::to_path_buf).unwrap_or(path)
    } else {
        path
    };
    match path.parent() {
        Some(parent) if parent.join("orig").is_dir() => parent.to_path_buf(),
        _ => path,
    }
}

fn lua_escaped_string(value: &str) -> String {
    let mut escaped = String::with_capacity(value.len());
    for character in value.chars() {
        match character {
            '\\' => escaped.push_str("\\\\"),
            '"' => escaped.push_str("\\\""),
            '\n' => escaped.push_str("\\n"),
            '\r' => escaped.push_str("\\r"),
            other => escaped.push(other),
        }
    }
    escaped
}

fn lua_unescaped_string(value: &str) -> String {
    let mut unescaped = String::with_capacity(value.len());
    let mut characters = value.chars();
    while let Some(character) = characters.next() {
        if character != '\\' {
            unescaped.push(character);
            continue;
        }
        match characters.next() {
            Some('n') => unescaped.push('\n'),
            Some('r') => unescaped.push('\r'),
            Some('t') => unescaped.push('\t'),
            Some(other) => unescaped.push(other),
            None => unescaped.push('\\'),
        }
    }
    unescaped
}

struct LuaAssignment {
    span: std::ops::Range<usize>,
    value: Option<String>,
}

/// Skips a quoted Lua string starting at `start`, returning the position right after the
/// closing quote together with the raw (still escaped) body.
fn skip_lua_string_literal(content: &str, start: usize, quote: u8) -> (usize, &str) {
    let bytes = content.as_bytes();
    let body_start = start + 1;
    let mut cursor = body_start;
    while cursor < bytes.len() {
        match bytes[cursor] {
            // Both bytes of an escape pair belong to the string body; only ASCII quotes can
            // end it, so stepping over a multi-byte character cannot misfire.
            b'\\' => cursor = (cursor + 2).min(bytes.len()),
            byte if byte == quote => return (cursor + 1, &content[body_start..cursor]),
            _ => cursor += 1,
        }
    }
    (bytes.len(), &content[body_start..])
}

/// Finds one top-level `key = "value"` entry of a Loenn settings file, which is a serialized
/// Lua table constructor, and reports its source span so it can be replaced in place.
fn find_lua_top_level_string(content: &str, key: &str) -> Option<LuaAssignment> {
    let bytes = content.as_bytes();
    let mut depth = 0i32;
    let mut index = 0;

    while index < bytes.len() {
        match bytes[index] {
            b'-' if bytes.get(index + 1) == Some(&b'-') => {
                while index < bytes.len() && bytes[index] != b'\n' {
                    index += 1;
                }
            }
            quote @ (b'"' | b'\'') => {
                index = skip_lua_string_literal(content, index, quote).0;
            }
            b'{' => {
                depth += 1;
                index += 1;
            }
            b'}' => {
                depth -= 1;
                index += 1;
            }
            byte if depth == 1 && (byte.is_ascii_alphabetic() || byte == b'_') => {
                let identifier_start = index;
                while index < bytes.len()
                    && (bytes[index].is_ascii_alphanumeric() || bytes[index] == b'_')
                {
                    index += 1;
                }
                if &content[identifier_start..index] != key {
                    continue;
                }

                let mut cursor = index;
                while bytes
                    .get(cursor)
                    .is_some_and(|byte| byte.is_ascii_whitespace())
                {
                    cursor += 1;
                }
                if bytes.get(cursor) != Some(&b'=') {
                    continue;
                }
                cursor += 1;
                while bytes
                    .get(cursor)
                    .is_some_and(|byte| byte.is_ascii_whitespace())
                {
                    cursor += 1;
                }

                let value_start = cursor;
                match bytes.get(cursor).copied() {
                    Some(quote @ (b'"' | b'\'')) => {
                        let (end, raw) = skip_lua_string_literal(content, cursor, quote);
                        return Some(LuaAssignment {
                            span: identifier_start..end,
                            value: Some(lua_unescaped_string(raw)),
                        });
                    }
                    Some(_) => {
                        while cursor < bytes.len() && !matches!(bytes[cursor], b',' | b'\n' | b'}')
                        {
                            cursor += 1;
                        }
                        let value = content[value_start..cursor].trim();
                        return Some(LuaAssignment {
                            span: identifier_start..cursor,
                            value: (!value.is_empty() && value != "nil").then(|| value.to_string()),
                        });
                    }
                    None => return None,
                }
            }
            _ => index += 1,
        }
    }

    None
}

/// Rewrites `celesteGameDirectory` inside an existing settings file, keeping every other
/// entry byte for byte.
fn upsert_loenn_game_directory(content: &str, game_directory: &str) -> String {
    let assignment = format!(
        "celesteGameDirectory = \"{}\"",
        lua_escaped_string(game_directory)
    );

    if let Some(existing) = find_lua_top_level_string(content, "celesteGameDirectory") {
        let mut updated = String::with_capacity(content.len() + assignment.len());
        updated.push_str(&content[..existing.span.start]);
        updated.push_str(&assignment);
        updated.push_str(&content[existing.span.end..]);
        return updated;
    }

    match content.find('{') {
        Some(position) => {
            let mut updated = String::with_capacity(content.len() + assignment.len() + 8);
            updated.push_str(&content[..=position]);
            updated.push_str("\n    ");
            updated.push_str(&assignment);
            updated.push(',');
            updated.push_str(&content[position + 1..]);
            updated
        }
        None => format!("{{\n    {assignment}\n}}\n"),
    }
}

/// Writes the settings file the same way Loenn does: stage the whole file first, then swap
/// it in, so a crash cannot leave a half written config behind.
fn write_loenn_settings(path: &Path, content: &str) -> anyhow::Result<()> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let staging = PathBuf::from(format!("{}.saving", path.display()));
    fs::write(&staging, content)
        .with_context(|| format!("Failed to write {}", staging.display()))?;
    if path.is_file() {
        fs::remove_file(path).with_context(|| format!("Failed to replace {}", path.display()))?;
    }
    fs::rename(&staging, path).with_context(|| format!("Failed to move {}", staging.display()))?;
    Ok(())
}

/// Prefills `celesteGameDirectory` so Loenn does not stop at its first-start prompt.
/// Reports whether the settings file was rewritten.
fn prefill_loenn_game_directory(settings_path: &Path, game_path: &str) -> anyhow::Result<bool> {
    let game_directory = loenn_game_directory(game_path);
    if !is_loenn_celeste_dir(&game_directory) {
        return Ok(false);
    }

    let content = match fs::read_to_string(settings_path) {
        Ok(content) => content,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => String::new(),
        Err(error) => {
            return Err(error)
                .with_context(|| format!("Failed to read {}", settings_path.display()));
        }
    };

    // Never override a directory the user picked and the editor accepts.
    let configured_valid = find_lua_top_level_string(&content, "celesteGameDirectory")
        .and_then(|existing| existing.value)
        .is_some_and(|value| is_loenn_celeste_dir(Path::new(&value)));
    if configured_valid {
        return Ok(false);
    }

    let game_directory = game_directory.to_string_lossy();
    let updated = upsert_loenn_game_directory(&content, &game_directory);
    if updated == content {
        return Ok(false);
    }
    write_loenn_settings(settings_path, &updated)?;
    Ok(true)
}

fn ensure_loenn_game_directory(root: &Path, game_path: &str) -> anyhow::Result<Option<PathBuf>> {
    let Some(storage) = loenn_storage_dir() else {
        return Ok(None);
    };
    let edition = installed_loenn_edition(root);
    let settings_path = loenn_settings_file(&storage, edition.as_deref());
    if prefill_loenn_game_directory(&settings_path, game_path)? {
        Ok(Some(settings_path))
    } else {
        Ok(None)
    }
}

fn get_loenn_state_impl(install_root: &str) -> LoennState {
    let Ok(root) = loenn_root_dir(install_root) else {
        return LoennState {
            installed: false,
            version: None,
            edition: None,
            path: None,
        };
    };

    let legacy = root.join("current");
    for install_dir in [root.as_path(), legacy.as_path()] {
        if let Ok(metadata) = read_loenn_metadata_at(install_dir) {
            let executable = safe_relative_path(&metadata.executable)
                .ok()
                .map(|relative| install_dir.join(relative));
            return LoennState {
                installed: executable.as_ref().is_some_and(|path| path.is_file()),
                version: Some(metadata.version),
                edition: metadata.edition,
                path: Some(install_dir.to_string_lossy().into_owned()),
            };
        }
    }

    // Adopt an existing install: recognizable executable, no CeleMod metadata.
    if let Some(executable) = detect_loenn_executable(&root) {
        return LoennState {
            installed: true,
            version: None,
            edition: infer_loenn_edition_from_executable(&executable),
            path: Some(root.to_string_lossy().into_owned()),
        };
    }

    LoennState {
        installed: false,
        version: None,
        edition: None,
        path: Some(root.to_string_lossy().into_owned()),
    }
}

fn verify_file_sha256(path: &Path, expected: &str) -> anyhow::Result<()> {
    if expected.trim().is_empty() {
        return Ok(());
    }
    let mut file = std::fs::File::open(path)?;
    let mut hasher = Sha256::new();
    let mut buffer = [0u8; 64 * 1024];
    loop {
        let count = file.read(&mut buffer)?;
        if count == 0 {
            break;
        }
        hasher.update(&buffer[..count]);
    }
    let actual = format!("{:x}", hasher.finalize());
    if !actual.eq_ignore_ascii_case(expected.trim()) {
        bail!("SHA-256 mismatch: expected {expected}, got {actual}");
    }
    Ok(())
}

fn extract_loenn_zip(
    archive_path: &Path,
    destination: &Path,
    on_progress: &mut dyn FnMut(f32),
) -> anyhow::Result<()> {
    let mut archive = zip::ZipArchive::new(std::fs::File::open(archive_path)?)?;
    let count = archive.len().max(1);
    for index in 0..archive.len() {
        let mut entry = archive.by_index(index)?;
        let relative_path = entry
            .enclosed_name()
            .context("Loenn package contains an unsafe path")?
            .to_path_buf();
        let output_path = destination.join(relative_path);
        if entry.is_dir() {
            std::fs::create_dir_all(&output_path)?;
        } else {
            if let Some(parent) = output_path.parent() {
                std::fs::create_dir_all(parent)?;
            }
            {
                let mut output = std::fs::File::create(&output_path)?;
                std::io::copy(&mut entry, &mut output)?;
                output.flush()?;
            }
            #[cfg(unix)]
            if let Some(mode) = entry.unix_mode()
                && mode & 0o111 != 0
            {
                use std::os::unix::fs::PermissionsExt;
                std::fs::set_permissions(
                    &output_path,
                    std::fs::Permissions::from_mode((mode & 0o777) | 0o755),
                )?;
            }
        }
        on_progress(((index + 1) as f32 / count as f32) * 100.0);
    }
    Ok(())
}

fn install_loenn(
    install_root: &str,
    package: LoennPackage<'_>,
    progress_callback: &mut dyn FnMut(String, f32),
) -> anyhow::Result<()> {
    let root = loenn_root_dir(install_root)?;
    let parent = root
        .parent()
        .context("Loenn install path must be inside a directory")?;
    std::fs::create_dir_all(parent)?;

    // Stage the download and extraction in a workspace beside `root` so the final
    // swap (rename) stays on the same filesystem; cross-volume renames are not atomic.
    let unique = format!(
        "{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos()
    );
    let workspace = parent.join(format!(".celemod-loenn-{unique}"));
    let download_path = workspace.join("loenn.download");
    let staging_dir = workspace.join("installing");
    std::fs::create_dir_all(&staging_dir)?;

    let cancel_flag = Arc::new(AtomicBool::new(false));
    let pause_flag = Arc::new(AtomicBool::new(false));
    ureq::download_file_with_progress(
        package.url,
        download_path.to_string_lossy().as_ref(),
        &mut |callback| {
            progress_callback("download".to_string(), callback.progress);
        },
        false,
        &cancel_flag,
        &pause_flag,
    )?;
    progress_callback("verify".to_string(), 0.0);
    verify_file_sha256(&download_path, package.sha256)?;
    progress_callback("verify".to_string(), 100.0);

    match package.package_type {
        "zip" => extract_loenn_zip(&download_path, &staging_dir, &mut |progress| {
            progress_callback("extract".to_string(), progress);
        })?,
        "file" => {
            let relative_file = safe_relative_path(package.file_name)?;
            let destination = staging_dir.join(relative_file);
            if let Some(parent) = destination.parent() {
                std::fs::create_dir_all(parent)?;
            }
            std::fs::rename(&download_path, &destination)?;
            progress_callback("extract".to_string(), 100.0);
        }
        value => bail!("Unsupported Loenn package type: {value}"),
    }

    let executable_relative = safe_relative_path(package.executable)?;
    let staged_executable = staging_dir.join(&executable_relative);
    if !staged_executable.is_file() {
        bail!(
            "Loenn executable was not found after extraction: {}",
            staged_executable.display()
        );
    }

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let ensure_executable = |path: &Path| -> anyhow::Result<()> {
            let mut permissions = std::fs::metadata(path)?.permissions();
            permissions.set_mode(permissions.mode() | 0o755);
            std::fs::set_permissions(path, permissions)?;
            Ok(())
        };
        ensure_executable(&staged_executable)?;
        // macOS bundles renamed across releases (Lönn.app → LoennUltra.app → Clover.app) and
        // the zips store every entry as an MS-DOS entry, so the unix mode bits are lost on
        // extraction. Fix up every bundle's `Contents/MacOS` instead of one hardcoded name.
        if let Ok(entries) = std::fs::read_dir(&staging_dir) {
            for entry in entries.flatten() {
                let bundle = entry.path();
                let is_app_bundle = bundle.is_dir()
                    && bundle
                        .file_name()
                        .and_then(|name| name.to_str())
                        .is_some_and(|name| name.ends_with(".app"));
                if !is_app_bundle {
                    continue;
                }
                let macos_dir = bundle.join("Contents").join("MacOS");
                let Ok(macos_entries) = std::fs::read_dir(&macos_dir) else {
                    continue;
                };
                for file in macos_entries.flatten() {
                    if !file.file_type().is_ok_and(|file_type| file_type.is_file()) {
                        continue;
                    }
                    let path = file.path();
                    let name = file.file_name();
                    let name = name.to_string_lossy();
                    if name == "love" || name.ends_with(".sh") {
                        ensure_executable(&path)?;
                    }
                }
            }
        }
    }

    let metadata = LoennInstallMetadata {
        version: package.version.to_string(),
        executable: package.executable.to_string(),
        edition: normalize_loenn_edition(package.edition),
    };
    std::fs::write(
        staging_dir.join(LOENN_METADATA_FILE),
        serde_json::to_vec_pretty(&metadata)?,
    )?;

    if root.exists() {
        let backup = parent.join(format!(".celemod-loenn-backup-{unique}"));
        std::fs::rename(&root, &backup)
            .context("Failed to move the existing Loenn install aside")?;
        if let Err(error) = std::fs::rename(&staging_dir, &root) {
            let _ = std::fs::rename(&backup, &root);
            return Err(error).context("Failed to move the staged Loenn install into place");
        }
        let _ = std::fs::remove_dir_all(&backup);
    } else {
        std::fs::rename(&staging_dir, &root)
            .context("Failed to move the staged Loenn install into place")?;
    }
    let _ = std::fs::remove_dir_all(&workspace);
    progress_callback("install".to_string(), 100.0);
    Ok(())
}

#[tauri::command]
async fn runtime_platform() -> &'static str {
    std::env::consts::OS
}

#[tauri::command]
async fn android_steam(request: serde_json::Value) -> Result<serde_json::Value, String> {
    #[cfg(target_os = "android")]
    return tauri::async_runtime::spawn_blocking(move || crate::android::steam(request))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| format!("{e:#}"));
    #[cfg(not(target_os = "android"))]
    {
        let _ = request;
        Err("Android only".into())
    }
}

#[tauri::command]
async fn android_runtime_settings(
    joystick: Option<bool>,
    game_rumble: Option<bool>,
) -> Result<serde_json::Value, String> {
    #[cfg(target_os = "android")]
    return tauri::async_runtime::spawn_blocking(move || {
        crate::android::settings(joystick, game_rumble)
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(|e| format!("{e:#}"));
    #[cfg(not(target_os = "android"))]
    {
        let _ = (joystick, game_rumble);
        Err("Android only".into())
    }
}

#[tauri::command]
async fn android_read_log(source: String) -> Result<serde_json::Value, String> {
    #[cfg(target_os = "android")]
    return tauri::async_runtime::spawn_blocking(move || {
        crate::android::read_log(&source).and_then(|log| Ok(serde_json::to_value(log)?))
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(|e| format!("{e:#}"));
    #[cfg(not(target_os = "android"))]
    {
        let _ = source;
        Err("Android only".into())
    }
}

#[tauri::command]
async fn android_pick_package() -> Result<serde_json::Value, String> {
    #[cfg(target_os = "android")]
    return tauri::async_runtime::spawn_blocking(crate::android::pick_package)
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| format!("{e:#}"));
    #[cfg(not(target_os = "android"))]
    Err("Android only".into())
}

#[tauri::command]
async fn android_pick_game_dir() -> Result<serde_json::Value, String> {
    #[cfg(target_os = "android")]
    return tauri::async_runtime::spawn_blocking(crate::android::pick_game_dir)
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| format!("{e:#}"));
    #[cfg(not(target_os = "android"))]
    Err("Android only".into())
}

#[tauri::command]
async fn get_loenn_state(install_root: String) -> Result<LoennState, String> {
    run_blocking(move || get_loenn_state_impl(&install_root)).await
}

// Tauri deserializes these separate fields; combining them would break the existing IPC protocol.
#[allow(clippy::too_many_arguments)]
#[tauri::command]
async fn download_and_install_loenn(
    install_root: String,
    version: String,
    url: String,
    package_type: String,
    file_name: String,
    executable: String,
    sha256: String,
    edition: Option<String>,
    on_event: Channel<IpcEvent>,
) -> Result<(), String> {
    run_blocking(move || {
        if is_test_mode() {
            send_event(
                &on_event,
                vec![serde_json::json!("success"), serde_json::json!(100.0)],
            );
            return;
        }
        let result = install_loenn(
            &install_root,
            LoennPackage {
                version: &version,
                url: &url,
                package_type: &package_type,
                file_name: &file_name,
                executable: &executable,
                sha256: &sha256,
                edition: edition.as_deref(),
            },
            &mut |state, progress| {
                send_event(
                    &on_event,
                    vec![serde_json::json!(state), serde_json::json!(progress)],
                );
            },
        );
        match result {
            Ok(()) => send_event(
                &on_event,
                vec![serde_json::json!("success"), serde_json::json!(100.0)],
            ),
            Err(error) => {
                let error = logged_error(format!("Failed to install Loenn: {error:#}"));
                send_event(
                    &on_event,
                    vec![serde_json::json!("failed"), serde_json::json!(error)],
                );
            }
        }
    })
    .await
}

/// Linux Lönn / Clöver packages ship a `.sh` launcher that runs the system LÖVE runtime
/// (`love`), while the macOS bundle carries its own `love` binary next to the script. A
/// launcher without a bundled `love` therefore only works when LÖVE is installed somewhere
/// the script can find it.
#[cfg(unix)]
fn loenn_launcher_needs_system_love(executable: &Path) -> bool {
    let is_launcher_script = executable
        .file_name()
        .and_then(|name| name.to_str())
        .is_some_and(|name| name.ends_with(".sh"));
    if !is_launcher_script {
        return false;
    }
    let dir = executable.parent().unwrap_or_else(|| Path::new("."));
    if ["love", "love2d"]
        .iter()
        .any(|name| dir.join(name).is_file())
    {
        return false;
    }
    let Ok(script) = std::fs::read_to_string(executable) else {
        return false;
    };
    script.lines().any(|line| {
        let line = line.trim();
        if line.starts_with('#') {
            return false;
        }
        line.split_whitespace().any(|token| {
            let token = token.trim_matches(|c: char| "\"'();&|".contains(c));
            token == "love" || token == "love2d"
        })
    })
}

/// Looks for a LÖVE runtime in the given directories, in order.
#[cfg(unix)]
fn find_love_executable_in(dirs: &[PathBuf]) -> Option<PathBuf> {
    use std::os::unix::fs::PermissionsExt;
    let is_executable = |path: &Path| {
        std::fs::metadata(path)
            .is_ok_and(|metadata| metadata.is_file() && metadata.permissions().mode() & 0o111 != 0)
    };
    for dir in dirs {
        for name in ["love", "love2d"] {
            let candidate = dir.join(name);
            if is_executable(&candidate) {
                return Some(candidate);
            }
        }
    }
    None
}

/// Directories where a Linux LÖVE install usually lives. GUI-launched apps often get a
/// trimmed PATH (for example without `~/.local/bin`), so the usual locations are searched
/// as well.
#[cfg(unix)]
fn love_search_dirs() -> Vec<PathBuf> {
    let mut dirs: Vec<PathBuf> = std::env::var_os("PATH")
        .map(|path| std::env::split_paths(&path).collect())
        .unwrap_or_default();
    let mut fallbacks = vec![
        PathBuf::from("/usr/local/bin"),
        PathBuf::from("/usr/bin"),
        PathBuf::from("/snap/bin"),
        PathBuf::from("/home/linuxbrew/.linuxbrew/bin"),
    ];
    if let Some(home) = dirs::home_dir() {
        fallbacks.insert(0, home.join(".local").join("bin"));
        fallbacks.push(home.join(".linuxbrew").join("bin"));
    }
    for dir in fallbacks {
        if !dirs.contains(&dir) {
            dirs.push(dir);
        }
    }
    dirs
}

/// PATH for the launch script: when `love` was found outside PATH (a common case for apps
/// started from a desktop launcher), its directory is prepended so the stock `.sh` works.
/// Fails with install instructions when no LÖVE runtime exists at all.
#[cfg(unix)]
fn love_launch_path_env_with(
    executable: &Path,
    search_dirs: &[PathBuf],
    current_path: Option<std::ffi::OsString>,
) -> anyhow::Result<Option<std::ffi::OsString>> {
    if !loenn_launcher_needs_system_love(executable) {
        return Ok(None);
    }
    let Some(love) = find_love_executable_in(search_dirs) else {
        bail!(
            "未找到 LÖVE 运行时（love）：Clöver / Lönn 的 Linux 启动脚本需要用系统的 LÖVE 才能运行。\
             请先安装 LÖVE 11（Debian / Ubuntu：sudo apt install love；Fedora：sudo dnf install love；\
             Arch：sudo pacman -S love），装好后再回来点启动。"
        );
    };
    let Some(love_dir) = love.parent() else {
        return Ok(None);
    };
    let current_path = current_path.unwrap_or_default();
    if std::env::split_paths(&current_path).any(|entry| entry == love_dir) {
        return Ok(None);
    }
    let path = std::env::join_paths(
        std::iter::once(love_dir.to_path_buf()).chain(std::env::split_paths(&current_path)),
    )
    .context("Failed to extend PATH for the LÖVE runtime")?;
    Ok(Some(path))
}

#[cfg(unix)]
fn love_launch_path_env(executable: &Path) -> anyhow::Result<Option<std::ffi::OsString>> {
    love_launch_path_env_with(executable, &love_search_dirs(), std::env::var_os("PATH"))
}

#[tauri::command]
async fn start_loenn(install_root: String, game_path: Option<String>) -> Result<(), String> {
    run_blocking_result(move || {
        let root = loenn_root_dir(&install_root).map_err(|error| format!("{error:#}"))?;
        let executable = managed_loenn_executable(&root)
            .or_else(|| detect_loenn_executable(&root))
            .ok_or_else(|| format!("No Lönn executable found in {}", root.display()))?;

        // Lönn stops at a first-start prompt until its Celeste directory is set, so fill it in
        // from the install CeleMod already manages. Never let this block the launch.
        if let Some(game_path) = game_path
            .as_deref()
            .map(str::trim)
            .filter(|value| !value.is_empty())
            && !is_test_mode()
        {
            match ensure_loenn_game_directory(&root, game_path) {
                Ok(Some(settings_path)) => crate::logging::info(format_args!(
                    "Prefilled the Lönn game directory in {}",
                    settings_path.display()
                )),
                Ok(None) => {}
                Err(error) => crate::logging::warn(format_args!(
                    "Failed to prefill the Lönn game directory: {error:#}"
                )),
            }
        }

        let working_dir = executable.parent().unwrap_or(&root);
        let mut command = std::process::Command::new(&executable);
        command.current_dir(working_dir);
        // Unix launcher scripts run the system LÖVE runtime (`love`). Without it the script
        // exits immediately and the launch silently does nothing, so resolve it up front.
        #[cfg(unix)]
        if let Some(path) =
            love_launch_path_env(&executable).map_err(|error| format!("{error:#}"))?
        {
            crate::logging::info(format_args!(
                "Added the LÖVE runtime directory to PATH for {}",
                executable.display()
            ));
            command.env("PATH", path);
        }
        command
            .spawn()
            .map_err(|error| format!("Failed to start {}: {error}", executable.display()))?;
        Ok(())
    })
    .await
}

#[tauri::command]
async fn start_game(path: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || start_game_impl(path))
        .await
        .map_err(|error| format!("Game launch worker failed: {error}"))?
}

fn start_game_impl(path: String) -> Result<(), String> {
    #[cfg(target_os = "android")]
    return crate::android::launch(&path, false, false).map_err(|e| format!("{e:#}"));
    #[cfg(not(target_os = "android"))]
    {
        let path = normalize_game_path_impl(&path);
        let celestes = get_celestes();
        if let Some(game) = celestes.iter().find(|game| {
            game.path
                .as_ref()
                .map(|game_path| normalize_game_path_buf(game_path).to_string_lossy() == path)
                .unwrap_or(false)
        }) {
            game_scanner::manager::launch_game(game).map_err(|error| error.to_string())
        } else {
            start_game_directly_impl(path, false).map_err(|error| format!("{error:#}"))
        }
    }
}

#[tauri::command]
async fn start_game_directly(
    path: String,
    origin: bool,
    legacy_loader: bool,
) -> Result<(), String> {
    // run_mobile_plugin waits for Kotlin to resolve the invocation, including cloud
    // sync. Never block the IPC/event-loop thread: it also delivers progress and cancel.
    tauri::async_runtime::spawn_blocking(move || {
        start_game_directly_with_loader_impl(path, origin, legacy_loader)
            .map_err(|error| format!("{error:#}"))
    })
    .await
    .map_err(|error| format!("Game launch worker failed: {error}"))?
}

#[tauri::command]
async fn check_everest_crash(
    game_path: String,
) -> Result<Option<crash_analysis::CrashAnalysis>, String> {
    let game_path = normalize_game_path_impl(&game_path);
    tauri::async_runtime::spawn_blocking(move || crash_analysis::analyze_latest_crash(&game_path))
        .await
        .map_err(|error| format!("Crash analysis worker failed: {error}"))?
        .map_err(|error| format!("{error:#}"))
}

#[tauri::command]
async fn stop_game_for_restart(game_path: String) -> Result<usize, String> {
    run_blocking_result(move || {
        let game_path = normalize_game_path_impl(&game_path);
        stop_celeste_for_restart(Path::new(&game_path)).map_err(|error| format!("{error:#}"))
    })
    .await
}

#[tauri::command]
async fn restart_game_with_loader(game_path: String, legacy_loader: bool) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        restart_game_with_loader_impl(game_path, legacy_loader)
            .map_err(|error| format!("{error:#}"))
    })
    .await
    .map_err(|error| format!("Game restart worker failed: {error}"))?
}

#[tauri::command]
async fn reveal_crash_report(path: String) -> Result<(), String> {
    run_blocking_result(move || {
        crash_analysis::reveal_report(&path).map_err(|error| format!("{error:#}"))
    })
    .await
}

fn open_url_impl(url: String) -> Result<(), String> {
    #[cfg(target_os = "android")]
    return crate::android::open_url(&url).map_err(|e| format!("{e:#}"));
    #[cfg(not(target_os = "android"))]
    // `open::that` waits for the launcher process on Windows, so a failing
    // launch (the shell error dialog) would otherwise block the window.
    open::that(url).map_err(|error| error.to_string())
}

#[tauri::command]
async fn open_url(url: String) -> Result<(), String> {
    run_blocking_result(move || open_url_impl(url)).await
}

#[tauri::command]
async fn write_text_file(path: String, contents: String) -> Result<(), String> {
    run_blocking_result(move || fs::write(path, contents).map_err(|error| error.to_string())).await
}

#[tauri::command]
async fn verify_celeste_install(path: String) -> Result<bool, String> {
    run_blocking(move || {
        if is_test_mode() && path == get_test_game_path().to_string_lossy() {
            return true;
        }
        let path = normalize_game_path_impl(&path);
        let path = Path::new(&path);
        if ["Celeste.exe", "Celeste", "Celeste.dll"]
            .iter()
            .any(|file| path.join(file).exists())
        {
            return true;
        }
        #[cfg(target_os = "macos")]
        if path.file_name().and_then(|name| name.to_str()) == Some("Resources")
            && path
                .parent()
                .map(|contents| contents.join("MacOS").join("Celeste").exists())
                .unwrap_or(false)
        {
            return true;
        }
        false
    })
    .await
}

#[tauri::command]
async fn normalize_game_path(path: String) -> Result<String, String> {
    run_blocking(move || normalize_game_path_impl(&path)).await
}

#[tauri::command]
async fn celemod_version() -> String {
    env!("VERSION").to_string()
}

#[tauri::command]
async fn celemod_hash() -> String {
    env!("GIT_HASH").to_string()
}

#[cfg(target_os = "windows")]
fn find_windows_snap_overlay_hwnd(
    parent: winapi::shared::windef::HWND,
) -> Option<winapi::shared::windef::HWND> {
    use winapi::um::winuser::FindWindowExW;

    // `"TboSnapOverlay\0"` as UTF-16, matching `tauri-plugin-window-controls`.
    const SNAP_OVERLAY_CLASS: &[u16] = &[
        0x54, 0x62, 0x6f, 0x53, 0x6e, 0x61, 0x70, 0x4f, 0x76, 0x65, 0x72, 0x6c, 0x61, 0x79, 0x00,
    ];

    let overlay = unsafe {
        FindWindowExW(
            parent,
            std::ptr::null_mut(),
            SNAP_OVERLAY_CLASS.as_ptr(),
            SNAP_OVERLAY_CLASS.as_ptr(),
        )
    };
    if overlay.is_null() {
        None
    } else {
        Some(overlay)
    }
}

#[cfg(target_os = "windows")]
unsafe extern "system" fn windows_snap_overlay_visibility_subclass_proc(
    hwnd: winapi::shared::windef::HWND,
    message: winapi::shared::minwindef::UINT,
    wparam: winapi::shared::minwindef::WPARAM,
    lparam: winapi::shared::minwindef::LPARAM,
    subclass_id: winapi::shared::basetsd::UINT_PTR,
    _ref_data: winapi::shared::basetsd::DWORD_PTR,
) -> winapi::shared::minwindef::LRESULT {
    use winapi::um::{
        commctrl::{DefSubclassProc, RemoveWindowSubclass},
        winuser::{SW_HIDE, ShowWindow, WM_DPICHANGED, WM_NCDESTROY, WM_SIZE},
    };

    if message == WM_NCDESTROY {
        WINDOWS_SNAP_OVERLAY_HIDDEN.store(false, Ordering::Release);
        unsafe {
            RemoveWindowSubclass(
                hwnd,
                Some(windows_snap_overlay_visibility_subclass_proc),
                subclass_id,
            );
        }
        return unsafe { DefSubclassProc(hwnd, message, wparam, lparam) };
    }

    let result = unsafe { DefSubclassProc(hwnd, message, wparam, lparam) };

    if matches!(message, WM_SIZE | WM_DPICHANGED)
        && WINDOWS_SNAP_OVERLAY_HIDDEN.load(Ordering::Acquire)
        && let Some(overlay) = find_windows_snap_overlay_hwnd(hwnd)
    {
        unsafe {
            ShowWindow(overlay, SW_HIDE);
        }
    }

    result
}

#[tauri::command]
async fn enable_window_controls(window: tauri::WebviewWindow) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        use tauri_plugin_window_controls::WindowControlsExt;

        run_on_window_main_thread(&window, move |window| {
            window
                .set_title_bar_height(45)
                .map_err(|error| error.to_string())?;
            window
                .set_title_bar_overlay(true)
                .map_err(|error| error.to_string())?;
            Ok(())
        })
        .await
    }

    #[cfg(not(target_os = "windows"))]
    {
        let _ = window;
        Ok(())
    }
}

#[tauri::command]
async fn show_main_window(
    window: tauri::WebviewWindow,
    background_color: Option<[u8; 4]>,
) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    if let Some(color) = background_color {
        apply_windows_webview_background_color(&window, color);
    }

    #[cfg(not(target_os = "windows"))]
    let _ = background_color;

    #[cfg(desktop)]
    reveal_main_window(&window);

    #[cfg(not(desktop))]
    let _ = window;

    Ok(())
}

#[tauri::command]
async fn set_webview_background_color(
    window: tauri::WebviewWindow,
    color: [u8; 4],
) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    apply_windows_webview_background_color(&window, color);

    #[cfg(not(target_os = "windows"))]
    let _ = (window, color);

    Ok(())
}

#[tauri::command]
async fn set_window_controls_overlay_visible(
    window: tauri::WebviewWindow,
    visible: bool,
) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        use winapi::{
            shared::windef::HWND,
            um::{
                commctrl::{RemoveWindowSubclass, SetWindowSubclass},
                winuser::{SW_HIDE, SW_SHOWNA, ShowWindow},
            },
        };

        const SNAP_VISIBILITY_SUBCLASS_ID: usize = 0x4345_4C46;
        WINDOWS_SNAP_OVERLAY_HIDDEN.store(!visible, Ordering::Release);
        let hwnd = window
            .hwnd()
            .map_err(|error| format!("failed to get the Windows window handle: {error}"))?
            .0 as isize;
        run_on_window_main_thread(&window, move |_| {
            let hwnd = hwnd as HWND;
            unsafe {
                RemoveWindowSubclass(
                    hwnd,
                    Some(windows_snap_overlay_visibility_subclass_proc),
                    SNAP_VISIBILITY_SUBCLASS_ID,
                );
                SetWindowSubclass(
                    hwnd,
                    Some(windows_snap_overlay_visibility_subclass_proc),
                    SNAP_VISIBILITY_SUBCLASS_ID,
                    0,
                );
            }
            if let Some(overlay) = find_windows_snap_overlay_hwnd(hwnd) {
                let hidden = WINDOWS_SNAP_OVERLAY_HIDDEN.load(Ordering::Acquire);
                unsafe {
                    ShowWindow(overlay, if hidden { SW_HIDE } else { SW_SHOWNA });
                }
            }
            Ok(())
        })
        .await?;
    }

    #[cfg(not(target_os = "windows"))]
    let _ = (window, visible);

    Ok(())
}

const SYSTEM_ACCENT_CHANGED_EVENT: &str = "celemod://system-accent-changed";

#[cfg(target_os = "windows")]
static SYSTEM_ACCENT_APP_HANDLE: std::sync::OnceLock<tauri::AppHandle> = std::sync::OnceLock::new();

#[cfg(target_os = "windows")]
fn read_windows_registry_bytes(subkey: &str, value_name: &str) -> Option<Vec<u8>> {
    use winapi::um::winreg::{HKEY_CURRENT_USER, RRF_RT_REG_BINARY, RegGetValueW};

    let subkey_w: Vec<u16> = subkey.encode_utf16().chain(std::iter::once(0)).collect();
    let value_w: Vec<u16> = value_name
        .encode_utf16()
        .chain(std::iter::once(0))
        .collect();
    let mut size: u32 = 0;
    let status = unsafe {
        RegGetValueW(
            HKEY_CURRENT_USER,
            subkey_w.as_ptr(),
            value_w.as_ptr(),
            RRF_RT_REG_BINARY,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            &mut size,
        )
    };
    if status != 0 || size == 0 {
        return None;
    }
    let mut buf = vec![0u8; size as usize];
    let status = unsafe {
        RegGetValueW(
            HKEY_CURRENT_USER,
            subkey_w.as_ptr(),
            value_w.as_ptr(),
            RRF_RT_REG_BINARY,
            std::ptr::null_mut(),
            buf.as_mut_ptr() as *mut _,
            &mut size,
        )
    };
    if status != 0 {
        return None;
    }
    buf.truncate(size as usize);
    Some(buf)
}

#[cfg(target_os = "windows")]
fn read_windows_registry_dword(subkey: &str, value_name: &str) -> Option<u32> {
    use winapi::um::winreg::{HKEY_CURRENT_USER, RRF_RT_REG_DWORD, RegGetValueW};

    let subkey_w: Vec<u16> = subkey.encode_utf16().chain(std::iter::once(0)).collect();
    let value_w: Vec<u16> = value_name
        .encode_utf16()
        .chain(std::iter::once(0))
        .collect();
    let mut data: u32 = 0;
    let mut size: u32 = std::mem::size_of::<u32>() as u32;
    let status = unsafe {
        RegGetValueW(
            HKEY_CURRENT_USER,
            subkey_w.as_ptr(),
            value_w.as_ptr(),
            RRF_RT_REG_DWORD,
            std::ptr::null_mut(),
            (&mut data as *mut u32) as *mut _,
            &mut size,
        )
    };
    (status == 0).then_some(data)
}

#[cfg(target_os = "windows")]
fn read_system_accent_color() -> Option<String> {
    // Explorer\Accent\AccentPalette stores 8 RGBA shades:
    // [Light3, Light2, Light1, Accent, Dark1, Dark2, Dark3, Unused].
    // Index 1 (AccentLight2) is Windows 11's dark-mode primary accent color.
    if let Some(palette) = read_windows_registry_bytes(
        "Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\Accent",
        "AccentPalette",
    ) && palette.len() >= 16
    {
        let (r, g, b) = (palette[4], palette[5], palette[6]);
        if (r, g, b) != (0, 0, 0) {
            return Some(format!("#{r:02x}{g:02x}{b:02x}"));
        }
    }
    // DWM\AccentColor is stored in 0xAABBGGRR format.
    if let Some(abgr) =
        read_windows_registry_dword("Software\\Microsoft\\Windows\\DWM", "AccentColor")
    {
        let r = (abgr & 0xff) as u8;
        let g = ((abgr >> 8) & 0xff) as u8;
        let b = ((abgr >> 16) & 0xff) as u8;
        return Some(format!("#{r:02x}{g:02x}{b:02x}"));
    }
    // DWM\ColorizationColor is stored in 0xAARRGGBB format.
    if let Some(argb) =
        read_windows_registry_dword("Software\\Microsoft\\Windows\\DWM", "ColorizationColor")
    {
        let r = ((argb >> 16) & 0xff) as u8;
        let g = ((argb >> 8) & 0xff) as u8;
        let b = (argb & 0xff) as u8;
        return Some(format!("#{r:02x}{g:02x}{b:02x}"));
    }
    None
}

#[cfg(target_os = "macos")]
fn read_system_accent_color() -> Option<String> {
    let output = std::process::Command::new("defaults")
        .args(["read", "-g", "AppleAccentColor"])
        .output()
        .ok()?;
    if !output.status.success() {
        return Some("#007aff".to_string());
    }
    let code = String::from_utf8_lossy(&output.stdout).trim().to_string();
    let hex = match code.as_str() {
        "-1" => "#8e8e93",
        "0" => "#ff3b30",
        "1" => "#ff9500",
        "2" => "#ffcc00",
        "3" => "#34c759",
        "4" => "#007aff",
        "5" => "#af52de",
        "6" => "#ff2d55",
        _ => "#007aff",
    };
    Some(hex.to_string())
}

#[cfg(target_os = "linux")]
fn read_system_accent_color() -> Option<String> {
    if let Ok(output) = std::process::Command::new("gdbus")
        .args([
            "call",
            "--session",
            "--dest",
            "org.freedesktop.portal.Desktop",
            "--object-path",
            "/org/freedesktop/portal/desktop",
            "--method",
            "org.freedesktop.portal.Settings.Read",
            "org.freedesktop.appearance",
            "accent-color",
        ])
        .output()
        && output.status.success()
    {
        let text = String::from_utf8_lossy(&output.stdout);
        let floats: Vec<f64> = text
            .split(|c: char| !c.is_ascii_digit() && c != '.' && c != '-')
            .filter_map(|token| token.parse::<f64>().ok())
            .collect();
        if floats.len() >= 3
            && floats[..3]
                .iter()
                .all(|value| value.is_finite() && (0.0..=1.0).contains(value))
        {
            let r = (floats[0] * 255.0).round() as u8;
            let g = (floats[1] * 255.0).round() as u8;
            let b = (floats[2] * 255.0).round() as u8;
            return Some(format!("#{r:02x}{g:02x}{b:02x}"));
        }
    }
    if let Ok(output) = std::process::Command::new("gsettings")
        .args(["get", "org.gnome.desktop.interface", "accent-color"])
        .output()
        && output.status.success()
    {
        let raw = String::from_utf8_lossy(&output.stdout);
        let name = raw.trim().trim_matches('\'');
        let hex = match name {
            "blue" => Some("#3584e4"),
            "teal" => Some("#2190a4"),
            "green" => Some("#3a944a"),
            "yellow" => Some("#c88800"),
            "orange" => Some("#ed5b00"),
            "red" => Some("#e62d42"),
            "pink" => Some("#d56199"),
            "purple" => Some("#9141ac"),
            "slate" => Some("#6f8396"),
            _ => None,
        };
        if let Some(hex) = hex {
            return Some(hex.to_string());
        }
    }
    if let Some(config_dir) = dirs::config_dir()
        && let Ok(content) = fs::read_to_string(config_dir.join("kdeglobals"))
    {
        for line in content.lines() {
            if let Some(rest) = line.trim().strip_prefix("AccentColor=") {
                let parts: Vec<u8> = rest
                    .split(',')
                    .filter_map(|p| p.trim().parse::<u8>().ok())
                    .collect();
                if parts.len() >= 3 {
                    return Some(format!("#{:02x}{:02x}{:02x}", parts[0], parts[1], parts[2]));
                }
            }
        }
    }
    None
}

#[cfg(target_os = "android")]
fn read_system_accent_color() -> Option<String> {
    crate::android::system_accent_color()
}

#[cfg(not(any(
    target_os = "windows",
    target_os = "macos",
    target_os = "linux",
    target_os = "android"
)))]
fn read_system_accent_color() -> Option<String> {
    None
}

#[cfg(target_os = "windows")]
unsafe extern "system" fn windows_accent_change_subclass_proc(
    hwnd: winapi::shared::windef::HWND,
    message: winapi::shared::minwindef::UINT,
    wparam: winapi::shared::minwindef::WPARAM,
    lparam: winapi::shared::minwindef::LPARAM,
    subclass_id: winapi::shared::basetsd::UINT_PTR,
    _ref_data: winapi::shared::basetsd::DWORD_PTR,
) -> winapi::shared::minwindef::LRESULT {
    use winapi::um::{
        commctrl::{DefSubclassProc, RemoveWindowSubclass},
        winuser::{WM_NCDESTROY, WM_SETTINGCHANGE},
    };

    const WM_DWMCOLORIZATIONCOLORCHANGED: u32 = 0x0320;

    if message == WM_NCDESTROY {
        unsafe {
            RemoveWindowSubclass(hwnd, Some(windows_accent_change_subclass_proc), subclass_id);
        }
        return unsafe { DefSubclassProc(hwnd, message, wparam, lparam) };
    }

    if (message == WM_DWMCOLORIZATIONCOLORCHANGED || message == WM_SETTINGCHANGE)
        && let Some(app) = SYSTEM_ACCENT_APP_HANDLE.get().cloned()
    {
        tauri::async_runtime::spawn_blocking(move || {
            let color = read_system_accent_color();
            let _ = app.emit(SYSTEM_ACCENT_CHANGED_EVENT, color);
        });
    }

    unsafe { DefSubclassProc(hwnd, message, wparam, lparam) }
}

#[cfg(target_os = "windows")]
fn install_windows_accent_change_listener(
    app: &tauri::AppHandle,
    window: &tauri::WebviewWindow,
) -> Result<(), String> {
    use winapi::{shared::windef::HWND, um::commctrl::SetWindowSubclass};

    const ACCENT_SUBCLASS_ID: usize = 0x4345_4C47;
    let _ = SYSTEM_ACCENT_APP_HANDLE.set(app.clone());
    let hwnd = window
        .hwnd()
        .map_err(|error| format!("failed to get the Windows window handle: {error}"))?
        .0 as HWND;
    let installed = unsafe {
        SetWindowSubclass(
            hwnd,
            Some(windows_accent_change_subclass_proc),
            ACCENT_SUBCLASS_ID,
            0,
        )
    };
    if installed == 0 {
        Err("failed to install the Windows system accent change listener".into())
    } else {
        Ok(())
    }
}

#[tauri::command]
async fn get_system_accent_color() -> Result<Option<String>, String> {
    run_blocking(read_system_accent_color).await
}

#[tauri::command]
async fn set_catalog_offline(offline: bool) {
    everest::set_catalog_offline(offline);
}

#[tauri::command]
async fn is_catalog_offline() -> bool {
    everest::is_catalog_offline()
}

#[tauri::command]
async fn is_mod_catalog_downloading() -> bool {
    everest::is_catalog_downloading()
}

#[tauri::command]
async fn is_using_cache() -> bool {
    everest::is_using_cache()
}

#[tauri::command]
async fn configure_mod_cache(ttl_seconds: u64) {
    everest::set_mod_cache_ttl(ttl_seconds);
}

#[tauri::command]
async fn get_mod_catalog(force_refresh: bool) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || everest::get_mod_catalog_json(force_refresh))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|error| format!("{error:#}"))
}

#[tauri::command]
async fn get_mod_cache_status() -> Result<everest::ModCacheStatus, String> {
    tauri::async_runtime::spawn_blocking(everest::get_mod_catalog_status)
        .await
        .map_err(|e| e.to_string())?
        .map_err(|error| format!("{error:#}"))
}

#[tauri::command]
async fn show_log_window() -> Result<(), String> {
    run_blocking_result(|| {
        let path = crate::logging::path();
        #[cfg(windows)]
        let result = match open::that(path) {
            Ok(()) => Ok(()),
            Err(default_error) => std::process::Command::new("notepad.exe")
                .arg(path)
                .spawn()
                .map(|_| ())
                .map_err(|notepad_error| {
                    format!(
                        "default opener failed: {default_error}; Notepad fallback failed: {notepad_error}"
                    )
                }),
        };
        #[cfg(not(windows))]
        let result = open::that(path).map_err(|error| error.to_string());

        result.map_err(|error| {
            let message = format!("Failed to open CeleMod log {}: {error}", path.display());
            crate::logging::error(format_args!("{message}"));
            message
        })
    })
    .await
}

#[tauri::command]
async fn write_frontend_log(level: String, message: String) -> Result<(), String> {
    run_blocking(move || {
        crate::logging::frontend(&level, &message);
    })
    .await
}

#[tauri::command]
async fn get_database_path() -> Result<String, String> {
    run_blocking(|| {
        let Some(home_dir) = dirs::home_dir() else {
            return "./cele-mod.db".to_string();
        };
        let celemod_dir = home_dir.join(".celemod");
        let new_path = celemod_dir.join("cele-mod.db");
        let old_cwd_path = Path::new("./cele-mod.db").to_path_buf();
        let old_parent_path = Path::new("../../cele-mod.db").to_path_buf();
        let _ = fs::create_dir_all(&celemod_dir);
        let old_db_path = if old_parent_path.exists() {
            Some(old_parent_path)
        } else if old_cwd_path.exists() {
            Some(old_cwd_path)
        } else {
            None
        };
        if let Some(old_path) = old_db_path
            && !new_path.exists()
            && fs::copy(&old_path, &new_path).is_ok()
        {
            let _ = fs::remove_file(old_path);
        }
        new_path.to_string_lossy().to_string()
    })
    .await
}

#[tauri::command]
async fn get_installed_mod_ids(mods_folder_path: String) -> Result<String, String> {
    run_blocking(move || {
        get_installed_mods_sync(mods_folder_path)
            .into_iter()
            .map(|item| item.game_banana_id.to_string())
            .collect::<Vec<_>>()
            .join("\n")
    })
    .await
}

#[tauri::command]
async fn get_installed_miaonet(mods_folder_path: String) -> Result<bool, String> {
    run_blocking(move || {
        get_installed_mods_sync(mods_folder_path)
            .into_iter()
            .any(|item| item.name == "MiaoNet")
    })
    .await
}

#[tauri::command]
async fn get_installed_mods(mods_folder_path: String) -> Result<String, String> {
    run_blocking(move || {
        let installed = get_installed_mods_sync(mods_folder_path);
        serde_json::to_string(&installed).unwrap_or_else(|_| "[]".to_string())
    })
    .await
}

#[tauri::command]
async fn get_invalid_zip_mod_files(mods_folder_path: String) -> Result<String, String> {
    run_blocking(move || {
        let invalid = get_invalid_zip_mod_files_sync(&mods_folder_path);
        serde_json::to_string(&invalid).unwrap_or_else(|_| "[]".to_string())
    })
    .await
}

#[tauri::command]
async fn check_all_mod_contents(
    mods_folder_path: String,
    on_event: Channel<IpcEvent>,
) -> Result<(), String> {
    run_blocking(move || {
        check_all_mod_contents_sync(&mods_folder_path, &mut |progress| {
            if let Ok(payload) = serde_json::to_string(&progress) {
                send_event(&on_event, vec![serde_json::json!(payload)]);
            }
        });
    })
    .await
}

#[tauri::command]
async fn get_blacklist_profiles(game_path: String) -> Result<String, String> {
    run_blocking(move || {
        let game_path = normalize_game_path_impl(&game_path);
        let profiles = blacklist::get_mod_blacklist_profiles(&game_path);
        serde_json::to_string(&profiles).unwrap_or_else(|_| "[]".to_string())
    })
    .await
}

#[tauri::command]
async fn get_blacklist_profile_count(game_path: String) -> Result<usize, String> {
    run_blocking(move || {
        let game_path = normalize_game_path_impl(&game_path);
        blacklist::get_blacklist_profile_count(&game_path)
    })
    .await
}

#[tauri::command]
async fn get_direct_blacklist_profile(game_path: String) -> Result<String, String> {
    run_blocking(move || {
        let game_path = normalize_game_path_impl(&game_path);
        let profile = blacklist::get_direct_blacklist_profile(&game_path);
        profile
            .and_then(|profile| serde_json::to_string(&profile).map_err(Into::into))
            .unwrap_or_default()
    })
    .await
}

#[tauri::command]
async fn switch_direct_blacklist(
    game_path: String,
    mod_files: String,
    enabled: bool,
) -> Result<String, String> {
    run_blocking(move || {
        let game_path = normalize_game_path_impl(&game_path);
        let mod_files: Vec<String> = match serde_json::from_str(&mod_files) {
            Ok(value) => value,
            Err(error) => return logged_error(format!("Failed to parse Mod files: {error}")),
        };
        match blacklist::switch_direct_blacklist(&game_path, &mod_files, enabled) {
            Ok(()) => "Success".to_string(),
            Err(error) => logged_error(format!("Failed to update blacklist.txt: {error}")),
        }
    })
    .await
}

#[tauri::command]
async fn update_blacklist_mod_file(
    game_path: String,
    mod_name: String,
    old_file: String,
    new_file: String,
    profile_enabled: bool,
    always_on_mods: String,
) -> Result<String, String> {
    run_blocking(move || {
        let game_path = normalize_game_path_impl(&game_path);
        let always_on_mods: Vec<String> = match serde_json::from_str(&always_on_mods) {
            Ok(value) => value,
            Err(error) => {
                return logged_error(format!("Failed to parse always-on Mods: {error}"));
            }
        };
        match blacklist::update_blacklist_mod_file(
            &game_path,
            &mod_name,
            &old_file,
            &new_file,
            profile_enabled,
            &always_on_mods,
        ) {
            Ok(()) => "Success".to_string(),
            Err(error) => logged_error(format!("Failed to update blacklist Mod file: {error}")),
        }
    })
    .await
}

#[tauri::command]
async fn apply_mod_profiles(
    game_path: String,
    profile_names: String,
    always_on_mods: String,
) -> Result<String, String> {
    run_blocking(move || {
        let game_path = normalize_game_path_impl(&game_path);
        let profile_names: Vec<String> = match serde_json::from_str(&profile_names) {
            Ok(value) => value,
            Err(error) => return logged_error(format!("Failed to parse profile names: {error}")),
        };
        let always_on_mods: Vec<String> = match serde_json::from_str(&always_on_mods) {
            Ok(value) => value,
            Err(error) => {
                return logged_error(format!("Failed to parse always-on Mods: {error}"));
            }
        };
        match blacklist::apply_mod_blacklist_profiles(&game_path, &profile_names, &always_on_mods) {
            Ok(_) => "Success".to_string(),
            Err(error) => logged_error(format!("Failed to apply profiles: {error}")),
        }
    })
    .await
}

#[tauri::command]
async fn get_mod_options_order(game_path: String) -> Result<String, String> {
    run_blocking(move || {
        let game_path = normalize_game_path_impl(&game_path);
        serde_json::to_string(&blacklist::get_mod_options_order(&game_path))
            .unwrap_or_else(|_| "[]".to_string())
    })
    .await
}

#[tauri::command]
async fn set_mod_options_order(game_path: String, order: String) -> Result<String, String> {
    run_blocking(move || {
        let game_path = normalize_game_path_impl(&game_path);
        let order: Vec<String> = match serde_json::from_str(&order) {
            Ok(value) => value,
            Err(error) => {
                return logged_error(format!("Failed to parse Mod Options order: {error}"));
            }
        };
        match blacklist::set_mod_options_order(&game_path, &order) {
            Ok(()) => "Success".to_string(),
            Err(error) => logged_error(format!("Failed to write Mod Options order: {error}")),
        }
    })
    .await
}

#[tauri::command]
async fn get_active_profile_mods(
    game_path: String,
    always_on_mods: String,
) -> Result<String, String> {
    run_blocking(move || {
        let game_path = normalize_game_path_impl(&game_path);
        let always_on_mods: Vec<String> = match serde_json::from_str(&always_on_mods) {
            Ok(value) => value,
            Err(error) => {
                return logged_error(format!("Failed to parse always-on Mods: {error}"));
            }
        };
        serde_json::to_string(&blacklist::get_active_profile_mods(
            &game_path,
            &always_on_mods,
        ))
        .unwrap_or_else(|_| "[]".to_string())
    })
    .await
}

#[tauri::command]
async fn switch_mod_profile_mods(
    game_path: String,
    profile_name: String,
    mod_names: String,
    enabled: bool,
) -> Result<String, String> {
    run_blocking(move || {
        let game_path = normalize_game_path_impl(&game_path);
        let mod_names: Vec<String> = match serde_json::from_str(&mod_names) {
            Ok(value) => value,
            Err(error) => return logged_error(format!("Failed to parse Mod names: {error}")),
        };
        match blacklist::switch_mod_profile_mods(&game_path, &profile_name, &mod_names, enabled) {
            Ok(()) => "Success".to_string(),
            Err(error) => logged_error(format!("Failed to update profile: {error}")),
        }
    })
    .await
}

#[tauri::command]
async fn resolve_duplicate_mod_files(
    game_path: String,
    mod_name: String,
    keep_file: String,
    disabled_files: String,
    profile_enabled: bool,
    profile_name: String,
) -> Result<String, String> {
    run_blocking(move || {
        let game_path = normalize_game_path_impl(&game_path);
        let disabled_files: Vec<String> = match serde_json::from_str(&disabled_files) {
            Ok(value) => value,
            Err(error) => {
                return logged_error(format!("Failed to parse duplicate Mod files: {error}"));
            }
        };
        let profile_name = profile_name.trim();
        let profile = (profile_enabled && !profile_name.is_empty()).then_some(profile_name);
        match blacklist::resolve_duplicate_mod_files(
            &game_path,
            &mod_name,
            &keep_file,
            &disabled_files,
            profile,
        ) {
            Ok(()) => "Success".to_string(),
            Err(error) => logged_error(format!("Failed to resolve duplicate Mod files: {error}")),
        }
    })
    .await
}

#[tauri::command]
async fn get_current_profiles(game_path: String) -> Result<String, String> {
    run_blocking(move || {
        let game_path = normalize_game_path_impl(&game_path);
        serde_json::to_string(&blacklist::get_current_profiles(&game_path))
            .unwrap_or_else(|_| "[]".to_string())
    })
    .await
}

#[tauri::command]
async fn get_olympus_presets(game_path: String) -> Result<String, String> {
    run_blocking(move || {
        let game_path = normalize_game_path_impl(&game_path);
        match blacklist::get_olympus_presets(&game_path) {
            Ok(profiles) => serde_json::to_string(&profiles).unwrap_or_else(|_| "[]".to_string()),
            Err(error) => {
                logged_error(format!("Failed to load Olympus presets: {error}"));
                "[]".to_string()
            }
        }
    })
    .await
}

#[tauri::command]
async fn preview_olympus_profiles(
    game_path: String,
    profile_names: String,
) -> Result<String, String> {
    run_blocking(move || {
        let game_path = normalize_game_path_impl(&game_path);
        let profile_names: Vec<String> = match serde_json::from_str(&profile_names) {
            Ok(value) => value,
            Err(error) => {
                return logged_error(format!("Failed to parse Olympus profile names: {error}"));
            }
        };
        match blacklist::preview_olympus_profiles(&game_path, &profile_names) {
            Ok(result) => serde_json::to_string(&result).unwrap_or_else(|_| "{}".to_string()),
            Err(error) => logged_error(format!("Failed to preview Olympus presets: {error}")),
        }
    })
    .await
}

#[tauri::command]
async fn preview_mod_profiles_json(game_path: String, contents: String) -> Result<String, String> {
    run_blocking(move || {
        let game_path = normalize_game_path_impl(&game_path);
        match blacklist::preview_mod_profiles_json(&game_path, &contents) {
            Ok(result) => serde_json::to_string(&result).unwrap_or_else(|_| "{}".to_string()),
            Err(error) => logged_error(format!("Failed to preview profiles: {error}")),
        }
    })
    .await
}

#[tauri::command]
async fn preview_mod_profiles(game_path: String, source_path: String) -> Result<String, String> {
    run_blocking(move || {
        let game_path = normalize_game_path_impl(&game_path);
        match blacklist::preview_mod_profiles(&game_path, &source_path) {
            Ok(result) => serde_json::to_string(&result).unwrap_or_else(|_| "{}".to_string()),
            Err(error) => logged_error(format!("Failed to preview profiles: {error}")),
        }
    })
    .await
}

#[tauri::command]
async fn commit_mod_profiles(game_path: String, profiles: String) -> Result<String, String> {
    run_blocking(move || {
        let game_path = normalize_game_path_impl(&game_path);
        let profiles = match serde_json::from_str::<Vec<blacklist::ModBlacklistProfile>>(&profiles)
        {
            Ok(value) => value,
            Err(error) => return logged_error(format!("Failed to parse profiles: {error}")),
        };
        match blacklist::commit_profile_import(&game_path, profiles) {
            Ok(result) => serde_json::to_string(&result).unwrap_or_else(|_| "{}".to_string()),
            Err(error) => logged_error(format!("Failed to import profiles: {error}")),
        }
    })
    .await
}

#[tauri::command]
async fn export_mod_profile(
    game_path: String,
    profile_name: String,
    destination: String,
    enabled_mods: Option<String>,
    auto_deps: bool,
) -> Result<String, String> {
    run_blocking(move || {
        let game_path = normalize_game_path_impl(&game_path);
        let enabled_mods = match enabled_mods {
            Some(value) => match serde_json::from_str::<Vec<String>>(&value) {
                Ok(value) => Some(value),
                Err(error) => {
                    return logged_error(format!("Failed to parse exported Mod names: {error}"));
                }
            },
            None => None,
        };
        match blacklist::export_mod_profile(
            &game_path,
            &profile_name,
            &destination,
            enabled_mods,
            auto_deps,
        ) {
            Ok(()) => "Success".to_string(),
            Err(error) => logged_error(format!("Failed to export profile: {error}")),
        }
    })
    .await
}

#[tauri::command]
async fn expand_mod_profile_dependencies(
    game_path: String,
    profile_name: String,
) -> Result<String, String> {
    run_blocking(move || {
        let game_path = normalize_game_path_impl(&game_path);
        match blacklist::expand_mod_profile_dependencies(&game_path, &profile_name) {
            Ok(()) => "Success".to_string(),
            Err(error) => logged_error(format!("Failed to expand profile dependencies: {error}")),
        }
    })
    .await
}

#[tauri::command]
async fn new_mod_blacklist_profile(
    game_path: String,
    profile_name: String,
) -> Result<String, String> {
    run_blocking(move || {
        let game_path = normalize_game_path_impl(&game_path);
        match blacklist::new_mod_blacklist_profile(&game_path, &profile_name) {
            Ok(()) => "Success".to_string(),
            Err(error) => logged_error(format!("Failed to create blacklist profile: {error}")),
        }
    })
    .await
}

#[tauri::command]
async fn rename_mod_blacklist_profile(
    game_path: String,
    old_name: String,
    new_name: String,
) -> Result<String, String> {
    run_blocking(move || {
        let game_path = normalize_game_path_impl(&game_path);
        match blacklist::rename_mod_blacklist_profile(&game_path, &old_name, &new_name) {
            Ok(()) => "Success".to_string(),
            Err(error) => logged_error(format!("Failed to rename profile: {error}")),
        }
    })
    .await
}

#[tauri::command]
async fn get_current_profile(game_path: String) -> Result<String, String> {
    run_blocking(move || {
        let game_path = normalize_game_path_impl(&game_path);
        blacklist::get_current_profile(&game_path)
            .unwrap_or_else(|error| logged_error(format!("Failed to get current profile: {error}")))
    })
    .await
}

#[tauri::command]
async fn remove_mod_blacklist_profile(
    game_path: String,
    profile_name: String,
) -> Result<String, String> {
    run_blocking(move || {
        let game_path = normalize_game_path_impl(&game_path);
        match blacklist::remove_mod_blacklist_profile(&game_path, &profile_name) {
            Ok(()) => "Success".to_string(),
            Err(error) => logged_error(format!("Failed to remove profile: {error}")),
        }
    })
    .await
}

#[tauri::command]
async fn get_mod_update(name: String) -> Result<String, String> {
    run_blocking(move || match get_mod_cached_new() {
        Ok(mods) => mods
            .get(&name)
            .map(|item| {
                (
                    item.game_banana_file_id.to_string(),
                    item.version.clone(),
                    item.download_url.clone(),
                )
            })
            .and_then(|value| serde_json::to_string(&value).ok())
            .unwrap_or_default(),
        Err(error) => {
            logged_error(format!("Failed to get update info for {name}: {error:#}"));
            String::new()
        }
    })
    .await
}

#[tauri::command]
async fn get_mod_latest_info() -> Result<String, String> {
    run_blocking(|| {
        let values: Vec<(String, String, String, String, Vec<String>)> = match get_mod_cached_new()
        {
            Ok(mods) => mods
                .iter()
                .map(|(name, item)| {
                    (
                        name.clone(),
                        item.version.clone(),
                        item.game_banana_file_id.to_string(),
                        item.download_url.clone(),
                        item.xx_hash.clone(),
                    )
                })
                .collect(),
            Err(error) => {
                logged_error(format!("Failed to get latest Mod info: {error:#}"));
                Vec::new()
            }
        };
        serde_json::to_string(&values).unwrap_or_else(|_| "[]".to_string())
    })
    .await
}

/// Hashes the archives of a `Mods` folder, keyed by file name.
///
/// The UI compares these with the catalog's `xxHash` entries to find Mods whose
/// newest release does not bump the version in `everest.yaml`.  Results are
/// cached per file, so calling this repeatedly only stats the archives.
fn mod_archive_hashes_sync(mods_folder_path: &str) -> HashMap<String, String> {
    let mut hashes = HashMap::new();
    let Ok(entries) = fs::read_dir(mods_folder_path) else {
        return hashes;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if !path
            .extension()
            .is_some_and(|extension| extension.eq_ignore_ascii_case("zip"))
        {
            continue;
        }
        let Ok(metadata) = fs::metadata(&path) else {
            continue;
        };
        if !metadata.is_file() {
            continue;
        }
        match archive_hash::ensure_hash(&path, metadata.len(), modified_at_millis(&metadata)) {
            Ok(hash) => {
                hashes.insert(entry.file_name().to_string_lossy().to_string(), hash);
            }
            Err(error) => crate::logging::warn(format_args!(
                "[ WARNING ] Failed to hash {:?}: {error:#}",
                entry.file_name()
            )),
        }
    }
    hashes
}

#[tauri::command]
async fn get_mod_archive_hashes(mods_folder_path: String) -> Result<String, String> {
    run_blocking(move || {
        let hashes = mod_archive_hashes_sync(&mods_folder_path);
        serde_json::to_string(&hashes).unwrap_or_else(|_| "{}".to_string())
    })
    .await
}

#[tauri::command]
async fn rm_mod(mods_folder_path: String, mod_name: String) -> Result<(), String> {
    run_blocking_result(move || {
        rm_mod_sync(&mods_folder_path, &mod_name).map_err(|error| format!("{error:#}"))
    })
    .await
}

#[tauri::command]
async fn delete_mods(game_path: String, mod_names: String) -> Result<String, String> {
    run_blocking(move || {
        let game_path = normalize_game_path_impl(&game_path);
        let mods_folder_path = Path::new(&game_path)
            .join("Mods")
            .to_string_lossy()
            .to_string();
        let names: Vec<String> = match serde_json::from_str(&mod_names) {
            Ok(names) => names,
            Err(error) => {
                return logged_error(format!("Failed to parse Mods to remove: {error}"));
            }
        };
        let failed = names
            .iter()
            .filter_map(|name| {
                rm_mod_sync(&mods_folder_path, name)
                    .err()
                    .map(|error| format!("{name}: {error}"))
            })
            .collect::<Vec<_>>();
        if failed.is_empty() {
            "Success".to_string()
        } else {
            logged_error(format!("Failed to remove some Mods: {}", failed.join(", ")))
        }
    })
    .await
}

#[tauri::command]
async fn delete_mod_files(mods_folder_path: String, file_names: String) -> Result<String, String> {
    run_blocking(move || {
        let names: Vec<String> = match serde_json::from_str(&file_names) {
            Ok(names) => names,
            Err(error) => {
                return logged_error(format!("Failed to parse Mod files to remove: {error}"));
            }
        };
        delete_mod_files_sync(&mods_folder_path, &names)
            .map(|_| "Success".to_string())
            .unwrap_or_else(|error| logged_error(format!("Failed to remove some files: {error}")))
    })
    .await
}

#[tauri::command]
async fn get_everest_version(game_path: String) -> Result<(String, bool), String> {
    run_blocking(move || {
        let game_path = normalize_game_path_impl(&game_path);
        if is_test_mode() {
            ("4000".to_string(), false)
        } else {
            let version = everest::get_everest_version(&game_path)
                .map(|value| value.to_string())
                .unwrap_or_default();
            (version, everest::is_everest_ultra(Path::new(&game_path)))
        }
    })
    .await
}

fn new_keyboard_input_enabled(content: &str) -> bool {
    content.lines().any(|line| {
        let line = line.trim();
        if line.is_empty() || line.starts_with('#') {
            return false;
        }
        line.split_once('=').is_some_and(|(key, value)| {
            key.trim() == "EVEREST_NEW_KEYBOARD_INPUT" && value.trim() == "1"
        })
    })
}

fn without_new_keyboard_input_enabled(content: &str) -> String {
    let lines = content
        .lines()
        .filter(|line| {
            let trimmed = line.trim();
            trimmed.starts_with('#')
                || trimmed
                    .split_once('=')
                    .is_none_or(|(key, _)| key.trim() != "EVEREST_NEW_KEYBOARD_INPUT")
        })
        .collect::<Vec<_>>();
    if lines.is_empty() {
        String::new()
    } else {
        format!("{}\n", lines.join("\n"))
    }
}

#[tauri::command]
async fn has_new_keyboard_input_enabled(game_path: String) -> Result<bool, String> {
    run_blocking(move || {
        let game_path = normalize_game_path_impl(&game_path);
        fs::read_to_string(Path::new(&game_path).join("everest-env.txt"))
            .is_ok_and(|content| new_keyboard_input_enabled(&content))
    })
    .await
}

#[tauri::command]
async fn remove_new_keyboard_input(game_path: String) -> Result<(), String> {
    run_blocking_result(move || {
        let game_path = normalize_game_path_impl(&game_path);
        let path = Path::new(&game_path).join("everest-env.txt");
        let content = match fs::read_to_string(&path) {
            Ok(content) => content,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
            Err(error) => return Err(error.to_string()),
        };
        fs::write(path, without_new_keyboard_input_enabled(&content))
            .map_err(|error| error.to_string())
    })
    .await
}

/// A file the install has to replace was still open in another process. The raw
/// OS error ("being used by another process") does not tell the user what to do,
/// and MiniInstaller stops in the middle of the update: tell them that closing
/// everything that uses the game files and re-running the install is the fix.
fn with_file_in_use_hint(message: String) -> String {
    const IN_USE_MARKERS: [&str; 2] = ["being used by another process", "另一个程序正在使用此文件"];
    if !IN_USE_MARKERS.iter().any(|marker| message.contains(marker)) {
        return message;
    }
    format!(
        "{message}\n\n请确认游戏已经完全退出（任务管理器里没有 Celeste.exe），然后重新安装一次 Everest。\
         上一次中断留下的半成品文件会被这次安装覆盖掉。"
    )
}

/// MiniInstaller died in native code (again, after the automatic retry in
/// `everest::install_everest_archive_with_steps`). The stack belongs to the
/// runtime, not to the game: `MonoModder.FindType` compares dependency names
/// with a culture-sensitive `String.StartsWith`, .NET routes that through ICU,
/// and dotnet/runtime#132702 is the same crash with the runtime team's verdict
/// that this path is the earliest *victim* of heap corruption written elsewhere.
/// The raw stack makes people think their game or CeleMod is broken, so point at
/// what actually helps and at the manual install as the fallback.
fn with_installer_crash_hint(message: String) -> String {
    if !everest::is_installer_native_crash(&message) {
        return message;
    }
    format!(
        "{message}\n\n这不是游戏文件坏了：安装程序跑的时候被系统里的东西打断了（CeleMod 已经自动重装过一遍，还是崩）。\
         这类崩溃常常是偶发的，再点一次安装往往就过了；连着几次都崩，就临时关掉杀毒软件/安全卫士的实时防护、\
         显卡驱动的游戏内覆盖层再装；还是不行就手动装：去 everestapi.github.io 下载 Everest 的 Main.zip，\
         解压到游戏目录（和 Celeste.exe 放在一起），再双击运行里面的 MiniInstaller-win64.exe。"
    )
}

#[tauri::command]
async fn download_and_install_everest(
    game_path: String,
    url: String,
    on_event: Channel<IpcEvent>,
) -> Result<(), String> {
    run_blocking(move || {
        if is_test_mode() {
            send_event(
                &on_event,
                vec![serde_json::json!("Success"), serde_json::json!(100.0)],
            );
            return;
        }
        let game_path = normalize_game_path_impl(&game_path);
        // The install replaces the native libraries the running game has loaded,
        // and MiniInstaller only checks Celeste.exe / Celeste.dll for that, so it
        // dies halfway through on lib64-win-x64\fmod64.dll and leaves the game
        // behind in a half-updated state. Refuse early, like the local package
        // install path does.
        if is_celeste_running(Path::new(&game_path)) {
            let error = logged_error(
                "请先退出 Celeste 再安装 Everest：更新会替换游戏正在使用的 dll（如 lib64-win-x64 里的音频库）。".to_string(),
            );
            send_event(
                &on_event,
                vec![serde_json::json!("Failed"), serde_json::json!(error)],
            );
            return;
        }
        let result =
            everest::download_and_install_everest(&game_path, &url, &mut |message, progress| {
                send_event(
                    &on_event,
                    vec![serde_json::json!(message), serde_json::json!(progress)],
                );
            });
        match result {
            Ok(()) => send_event(
                &on_event,
                vec![serde_json::json!("Success"), serde_json::json!(100.0)],
            ),
            Err(error) => {
                let error = logged_error(format!("Failed to install Everest: {error:#}"));
                let error = with_installer_crash_hint(with_file_in_use_hint(error));
                send_event(
                    &on_event,
                    vec![serde_json::json!("Failed"), serde_json::json!(error)],
                );
            }
        }
    })
    .await
}

#[tauri::command]
async fn download_and_install_crash_mod_fix(
    game_path: String,
    mod_name: String,
    affected_versions: String,
    fixed_version: String,
    url: String,
    sha256: String,
    on_event: Channel<IpcEvent>,
) -> Result<(), String> {
    run_blocking(move || {
        if is_test_mode() {
            send_event(
                &on_event,
                vec![serde_json::json!("Success"), serde_json::json!(100.0)],
            );
            return;
        }
        let game_path = normalize_game_path_impl(&game_path);
        let affected_versions = match serde_json::from_str::<Vec<String>>(&affected_versions) {
            Ok(versions) => versions,
            Err(error) => {
                logged_error(format!(
                    "Failed to parse affected versions for crash Mod fix: {error}"
                ));
                Vec::new()
            }
        };
        let result = download_and_install_crash_mod_fix_impl(
            Path::new(&game_path),
            &mod_name,
            &affected_versions,
            &fixed_version,
            &url,
            &sha256,
            &mut |state, progress| {
                send_event(
                    &on_event,
                    vec![serde_json::json!(state), serde_json::json!(progress)],
                );
            },
        );
        match result {
            Ok(file) => send_event(
                &on_event,
                vec![serde_json::json!("Success"), serde_json::json!(file)],
            ),
            Err(error) => {
                let error = logged_error(format!("Failed to install crash Mod fix: {error:#}"));
                send_event(
                    &on_event,
                    vec![serde_json::json!("Failed"), serde_json::json!(error)],
                );
            }
        }
    })
    .await
}

#[tauri::command]
async fn install_local_packages(
    game_path: String,
    package_paths: String,
    auto_disable_new_mods: bool,
    profile_enabled: bool,
    current_profile_name: String,
    always_on_mods: String,
    on_event: Channel<IpcEvent>,
) -> Result<(), String> {
    run_blocking(move || {
        let always_on_mods: Vec<String> = match serde_json::from_str(&always_on_mods) {
            Ok(mods) => mods,
            Err(error) => {
                logged_error(format!(
                    "Failed to parse always-on Mods while installing local packages: {error}"
                ));
                Vec::new()
            }
        };
        let paths: Vec<String> = match serde_json::from_str(&package_paths) {
            Ok(paths) => paths,
            Err(error) => {
                let error = logged_error(format!("Invalid package list: {error}"));
                send_event(
                    &on_event,
                    vec![serde_json::json!("failed"), serde_json::json!(error)],
                );
                return;
            }
        };
        if paths.is_empty() {
            let error = logged_error("No packages were dropped");
            send_event(
                &on_event,
                vec![serde_json::json!("failed"), serde_json::json!(error)],
            );
            return;
        }
        let game_path = normalize_game_path_impl(&game_path);
        let normalized_game_path = Path::new(&game_path);
        if !normalized_game_path.is_dir() {
            let error = logged_error("The selected Celeste folder does not exist");
            send_event(
                &on_event,
                vec![serde_json::json!("failed"), serde_json::json!(error)],
            );
            return;
        }
        if !is_test_mode() && is_celeste_running(normalized_game_path) {
            let error = logged_error(
                "Celeste is currently running. Exit the game before installing packages.",
            );
            send_event(
                &on_event,
                vec![serde_json::json!("failed"), serde_json::json!(error)],
            );
            return;
        }
        let total = paths.len();
        let mut results = Vec::with_capacity(total);
        let mut installed_mods = Vec::new();
        for (index, path) in paths.iter().enumerate() {
            let package_path = Path::new(path);
            let file_name = package_path
                .file_name()
                .map(|name| name.to_string_lossy().to_string())
                .unwrap_or_else(|| path.clone());
            let current = index + 1;
            let progress = LocalPackageInstallProgress {
                current,
                total,
                file: file_name.clone(),
                detail: "Inspecting package".to_string(),
                progress: 0.0,
            };
            send_event(
                &on_event,
                vec![
                    serde_json::json!("progress"),
                    serde_json::json!(serde_json::to_string(&progress).unwrap()),
                ],
            );
            let kind = classify_local_package(package_path);
            let package_type = kind
                .as_ref()
                .map(|kind| kind.as_str())
                .unwrap_or("unknown")
                .to_string();
            let install_result = match kind {
                Ok(LocalPackageKind::Mod) => install_local_mod(normalized_game_path, package_path)
                    .map(|installed| installed_mods.push(installed)),
                Ok(LocalPackageKind::Everest) if is_test_mode() => Ok(()),
                Ok(LocalPackageKind::Everest) => everest::install_everest_archive(
                    &game_path,
                    package_path,
                    &mut |detail, value| {
                        let progress = LocalPackageInstallProgress {
                            current,
                            total,
                            file: file_name.clone(),
                            detail,
                            progress: value,
                        };
                        send_event(
                            &on_event,
                            vec![
                                serde_json::json!("progress"),
                                serde_json::json!(serde_json::to_string(&progress).unwrap()),
                            ],
                        );
                    },
                ),
                Err(error) => Err(error),
            };
            results.push(match install_result {
                Ok(()) => LocalPackageInstallResult {
                    file: file_name,
                    package_type,
                    success: true,
                    error: String::new(),
                },
                Err(error) => {
                    let error = logged_error(format!(
                        "Failed to install local package {file_name}: {error:#}"
                    ));
                    let error = with_installer_crash_hint(error);
                    LocalPackageInstallResult {
                        file: file_name,
                        package_type,
                        success: false,
                        error,
                    }
                }
            });
        }
        if auto_disable_new_mods
            && let Err(error) = disable_installed_local_mods(
                &game_path,
                &installed_mods,
                profile_enabled,
                &current_profile_name,
                &always_on_mods,
            )
        {
            crate::logging::error(format_args!(
                "Failed to auto-disable dropped Mods: {error:#}"
            ));
        }
        send_event(
            &on_event,
            vec![
                serde_json::json!("finished"),
                serde_json::json!(serde_json::to_string(&results).unwrap()),
            ],
        );
    })
    .await
}

// Tauri deserializes these separate fields; combining them would break the existing IPC protocol.
#[allow(clippy::too_many_arguments)]
#[tauri::command]
async fn download_mod_batch(
    roots: String,
    mods_dir: String,
    download_type_defaults: String,
    profile_enabled: bool,
    current_profile_name: String,
    always_on_mods: String,
    on_event: Channel<IpcEvent>,
    use_cn_proxy: bool,
    multi_thread: bool,
    mirror: Option<String>,
) -> Result<(), String> {
    let roots = match serde_json::from_str::<Vec<(String, String)>>(&roots) {
        Ok(roots) if !roots.is_empty() => roots,
        Ok(_) => {
            emit_download_failure(
                "batch",
                "",
                &mods_dir,
                "No Mods to download".to_string(),
                &on_event,
            );
            return Ok(());
        }
        Err(error) => {
            emit_download_failure(
                "batch",
                "",
                &mods_dir,
                format!("Invalid Mod download list: {error}"),
                &on_event,
            );
            return Ok(());
        }
    };
    download_mod_with_roots(
        roots,
        mods_dir,
        download_type_defaults,
        profile_enabled,
        current_profile_name,
        always_on_mods,
        on_event,
        use_cn_proxy,
        multi_thread,
        mirror,
    )
    .await
}

#[allow(clippy::too_many_arguments)]
async fn download_mod_with_roots(
    roots: Vec<(String, String)>,
    mods_dir: String,
    download_type_defaults: String,
    profile_enabled: bool,
    current_profile_name: String,
    always_on_mods: String,
    on_event: Channel<IpcEvent>,
    use_cn_proxy: bool,
    multi_thread: bool,
    mirror: Option<String>,
) -> Result<(), String> {
    let _ = use_cn_proxy;
    let resolved_mirror = mirror
        .as_deref()
        .and_then(DownloadMirror::parse)
        .or_else(|| DownloadMirror::infer_from_urls(roots.iter().map(|(_, url)| url.as_str())));
    run_blocking(move || {
        let (name, url) = roots.first().cloned().unwrap_or_default();
        let always_on_mods: Vec<String> = match serde_json::from_str(&always_on_mods) {
            Ok(mods) => mods,
            Err(error) => {
                logged_error(format!(
                    "Failed to parse always-on Mods for download {name}: {error}"
                ));
                Vec::new()
            }
        };
        let download_type_defaults =
            match serde_json::from_str::<HashMap<String, bool>>(&download_type_defaults) {
                Ok(defaults) => defaults,
                Err(error) => {
                    logged_error(format!(
                        "Failed to parse Mod type defaults for download {name}: {error}"
                    ));
                    HashMap::new()
                }
            };
        let default_enabled = download_type_defaults
            .get("__default")
            .copied()
            .unwrap_or(true);
        if let Err(error) = fs::create_dir_all(&mods_dir) {
            emit_download_failure(
                &name,
                &url,
                &mods_dir,
                format!("Failed to create Mods directory: {error}"),
                &on_event,
            );
            return;
        }
        let cancel_flag = Arc::new(AtomicBool::new(false));
        let pause_flag = Arc::new(AtomicBool::new(false));
        DOWNLOAD_CANCEL_FLAGS
            .lock()
            .unwrap()
            .insert(name.clone(), Arc::clone(&cancel_flag));
        DOWNLOAD_PAUSE_FLAGS
            .lock()
            .unwrap()
            .insert(name.clone(), Arc::clone(&pause_flag));
        let mod_data = match get_mod_cached_new() {
            Ok(data) => data,
            Err(error) => {
                emit_download_failure(
                    &name,
                    &url,
                    &mods_dir,
                    format!("Failed to get Mod data: {error}"),
                    &on_event,
                );
                DOWNLOAD_CANCEL_FLAGS.lock().unwrap().remove(&name);
                DOWNLOAD_PAUSE_FLAGS.lock().unwrap().remove(&name);
                return;
            }
        };
        let installed = get_installed_mods_sync(mods_dir.clone());
        let mut tasks = Vec::new();
        for (root_name, root_url) in &roots {
            let destination_file = installed
                .iter()
                .find(|item| {
                    item.name == *root_name
                        && Path::new(&mods_dir).join(&item.file).is_file()
                        && Path::new(&item.file)
                            .extension()
                            .is_some_and(|extension| extension.eq_ignore_ascii_case("zip"))
                })
                .map(|item| item.file.clone())
                .unwrap_or_else(|| format!("{}.zip", make_path_compatible_name(root_name)));
            tasks.push(ModTaskInfo {
                name: root_name.clone(),
                url: root_url.clone(),
                dest: Path::new(&mods_dir)
                    .join(&destination_file)
                    .to_string_lossy()
                    .to_string(),
                requested: true,
                dependencies: Vec::new(),
                cancel_key: name.clone(),
                status: DownloadStatus::Waiting,
                mirror_preparing: false,
                data: String::new(),
                downloaded_bytes: 0,
                total_bytes: 0,
                speed_bytes_per_sec: 0.0,
            });
        }
        let installed_before = installed
            .iter()
            .map(|item| item.name.to_ascii_lowercase())
            .collect::<HashSet<_>>();
        let failed = download_mod_queue(
            &mut tasks,
            &installed,
            &mod_data,
            &mods_dir,
            &on_event,
            multi_thread,
            resolved_mirror,
            &cancel_flag,
            &pause_flag,
        );
        if !failed {
            let game_path = Path::new(&mods_dir)
                .parent()
                .unwrap_or(Path::new(&mods_dir))
                .to_string_lossy()
                .to_string();
            let installed = get_installed_mods_sync(mods_dir.clone());
            let mut to_disable = Vec::new();
            let mut to_enable = Vec::new();
            for task in tasks
                .iter()
                .filter(|task| task.status == DownloadStatus::Finished)
            {
                if !is_newly_installed_mod(&task.name, &installed_before) {
                    continue;
                }
                let enabled = everest::get_mod_category(&task.name)
                    .and_then(|category| download_type_defaults.get(&category).copied())
                    .unwrap_or(default_enabled);
                let Some(item) = installed.iter().find(|item| item.name == task.name) else {
                    continue;
                };
                let entry = (item.name.clone(), item.file.clone());
                if enabled {
                    to_enable.push(entry);
                } else {
                    to_disable.push(entry);
                }
            }
            if let Err(error) = disable_installed_local_mods(
                &game_path,
                &to_disable,
                profile_enabled,
                &current_profile_name,
                &always_on_mods,
            ) {
                crate::logging::error(format_args!(
                    "Failed to apply downloaded Mod defaults: {error:#}"
                ));
            }
            let enabled_with_dependencies = collect_required_installed_mods(
                &to_enable
                    .iter()
                    .map(|(name, _)| name.clone())
                    .collect::<Vec<_>>(),
                &installed,
            );
            if let Err(error) = enable_installed_local_mods(
                &game_path,
                &enabled_with_dependencies,
                profile_enabled,
                &current_profile_name,
                &always_on_mods,
            ) {
                crate::logging::error(format_args!("Failed to enable downloaded Mods: {error:#}"));
            }
        }
        emit_download_tasks(
            &tasks,
            &on_event,
            if failed { "failed" } else { "finished" },
        );
        DOWNLOAD_CANCEL_FLAGS.lock().unwrap().remove(&name);
        DOWNLOAD_PAUSE_FLAGS.lock().unwrap().remove(&name);
    })
    .await
}

#[tauri::command]
async fn do_self_update(url: String, on_event: Channel<IpcEvent>) -> Result<(), String> {
    run_blocking(move || {
        let tmp = std::env::temp_dir().join(if cfg!(windows) {
            "cele-mod.exe"
        } else {
            "cele-mod"
        });
        let cancel_flag = Arc::new(AtomicBool::new(false));
        let pause_flag = Arc::new(AtomicBool::new(false));
        let result = ureq::download_file_with_progress(
            &url,
            tmp.to_string_lossy().as_ref(),
            &mut |progress| {
                send_event(
                    &on_event,
                    vec![
                        serde_json::json!("downloading"),
                        serde_json::json!(progress.progress),
                    ],
                )
            },
            false,
            &cancel_flag,
            &pause_flag,
        );
        match result {
            Ok(()) => {
                let current_exe = match std::env::current_exe() {
                    Ok(path) => path,
                    Err(error) => {
                        let error = logged_error(format!(
                            "Failed to locate the current executable during self-update: {error}"
                        ));
                        send_event(
                            &on_event,
                            vec![serde_json::json!("failed"), serde_json::json!(error)],
                        );
                        return;
                    }
                };
                let mut command = std::process::Command::new(&tmp);
                command.arg("/update").arg(current_exe);
                if let Err(error) = command.spawn() {
                    let error = logged_error(format!(
                        "Failed to start the downloaded CeleMod updater: {error}"
                    ));
                    send_event(
                        &on_event,
                        vec![serde_json::json!("failed"), serde_json::json!(error)],
                    );
                } else {
                    std::process::exit(0);
                }
            }
            Err(error) => {
                let error = logged_error(format!("Failed to download CeleMod update: {error:#}"));
                send_event(
                    &on_event,
                    vec![serde_json::json!("failed"), serde_json::json!(error)],
                );
            }
        }
    })
    .await
}
#[cfg(test)]
mod miaonet_oauth_tests {
    use super::*;

    #[test]
    fn callback_page_escapes_errors_and_returns_without_credentials() {
        let page = miaonet_callback_page("<bad>", "<script>alert('x')</script>&", true);
        assert!(!page.contains("<script>"));
        assert!(page.contains("&lt;script&gt;"));
        assert!(page.contains("href=\"celemod-auth://return\""));
        assert!(!miaonet_callback_page("Done", "Done", false).contains("celemod-auth"));
    }

    #[test]
    fn status_survives_a_callback_without_a_page_subscriber() {
        let channel = Channel::<IpcEvent>::new(|_| Ok(()));
        let path = Path::new("/test/miaonet-status");
        miaonet_oauth_event(path, &channel, "failed", Some("Test failure"));
        let saved = MIAONET_AUTHORIZATION.lock().clone().unwrap();
        assert_eq!(saved.0, path);
        assert_eq!(saved.1.state, "failed");
        assert_eq!(saved.1.detail.as_deref(), Some("Test failure"));
        assert!(saved.1.revision > 0);
        miaonet_oauth_event(path, &channel, "waiting_browser", None);
        assert!(MIAONET_AUTHORIZATION.lock().as_ref().unwrap().1.revision > saved.1.revision);
    }

    #[test]
    fn actual_loopback_callback_rejects_wrong_state_then_reports_denial() {
        for host in ["127.0.0.1", "::1"] {
            let listener = match TcpListener::bind((host, 0)) {
                Ok(listener) => listener,
                Err(_) if host == "::1" => continue,
                Err(error) => panic!("IPv4 loopback unavailable: {error}"),
            };
            let address = listener.local_addr().unwrap();
            listener.set_nonblocking(true).unwrap();
            let worker = std::thread::spawn(move || {
                run_miaonet_oauth_listener(
                    vec![listener],
                    "test-state",
                    Path::new("/test/game"),
                    [0, 0, 0],
                    &Channel::new(|_| Ok(())),
                    Duration::from_secs(3),
                )
            });
            for (state, expected) in [("wrong", "授权请求已失效"), ("test-state", "未完成授权")]
            {
                let mut stream =
                    TcpStream::connect_timeout(&address, Duration::from_secs(1)).unwrap();
                stream
                    .set_read_timeout(Some(Duration::from_secs(2)))
                    .unwrap();
                write!(stream, "GET /auth?state={state}&error=access_denied HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n").unwrap();
                let mut response = String::new();
                stream.read_to_string(&mut response).unwrap();
                assert!(response.starts_with("HTTP/1.1 400 Bad Request"));
                assert!(response.contains(expected));
                assert!(response.contains("Referrer-Policy: no-referrer"));
            }
            assert!(
                worker
                    .join()
                    .unwrap()
                    .unwrap_err()
                    .contains("access_denied")
            );
        }
    }
}

#[cfg(test)]
mod miaonet_settings_tests {
    use super::*;

    #[test]
    fn android_settings_are_per_game_not_app_wide_linux_settings() {
        for game in [
            "/storage/emulated/0/Android/data/cc.microblock.celemod/files/games/Steam-123",
            "/storage/emulated/0/Android/data/cc.microblock.celemod/files/games/imported",
        ] {
            let game = Path::new(game);
            assert_eq!(
                miaonet_settings_directories_for_platform(game, true),
                vec![game.join("Saves")]
            );
        }
    }

    #[test]
    fn first_login_creates_saves_and_preserves_settings_on_reauthorization() {
        let root = std::env::temp_dir().join(format!(
            "celemod-miaonet-login-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let path = root.join("game/Saves/modsettings-MiaoNet.celeste");
        assert!(!path.parent().unwrap().exists());
        save_miaonet_login_at_path(&path, b"test-authentication-data", Some("Test player"))
            .unwrap();
        let mut document = read_miaonet_settings_document(&path).unwrap();
        assert!(
            yaml_string_property(&document, "TokenDataEncrypted")
                .is_some_and(|token| !token.is_empty())
        );
        assert_eq!(
            yaml_string_property(&document, "LastName").as_deref(),
            Some("Test player")
        );
        apply_miaonet_settings_update(&mut document, &sample_update()).unwrap();
        fs::write(&path, serde_yaml::to_string(&document).unwrap()).unwrap();
        save_miaonet_login_at_path(
            &path,
            b"replacement-authentication-data",
            Some("Other player"),
        )
        .unwrap();
        let document = read_miaonet_settings_document(&path).unwrap();
        assert_eq!(
            yaml_string_property(&document, "LastName").as_deref(),
            Some("Other player")
        );
        let settings = miaonet_settings_from_document(&document).unwrap();
        assert!(!settings.show_avatar);
        assert_eq!(settings.player_opacity, 7);
        fs::remove_dir_all(root).unwrap();
    }

    fn sample_update() -> MiaoNetSettingsUpdate {
        MiaoNetSettingsUpdate {
            connect_on_game_start: true,
            show_avatar: false,
            show_own_name: false,
            player_light: true,
            player_interactions: false,
            enable_emote_wheel: false,
            player_presence_messages: false,
            player_opacity: 7,
            player_name_opacity: 6,
            off_screen_player_name_opacity: 3,
            self_name_opacity: 9,
            distance_based_opacity: true,
            min_player_opacity_multiplier: 2,
            emote_opacity: 6,
            emotes: vec!["Hi!".to_string(), "p:granny/laugh".to_string()],
        }
    }

    #[test]
    fn reads_upstream_defaults_when_settings_are_missing() {
        let document = serde_yaml::Value::Mapping(serde_yaml::Mapping::new());
        let settings =
            miaonet_settings_from_document(&document).expect("default settings should load");

        assert!(settings.show_avatar);
        assert!(settings.show_own_name);
        assert!(settings.player_interactions);
        assert!(settings.enable_emote_wheel);
        assert_eq!(settings.player_opacity, 8);
        assert_eq!(settings.min_player_opacity_multiplier, 2);
        assert_eq!(settings.emote_opacity, 10);
        assert_eq!(settings.emotes, settings.default_emotes);
        assert_eq!(settings.emotes.len(), 8);
    }

    #[test]
    fn updates_managed_settings_without_removing_login_or_unknown_values() {
        let mut document: serde_yaml::Value = serde_yaml::from_str(
            "TokenDataEncrypted: secret\nLastName: Maddy\nUnknownOption: keep\nshowavatar: true\n",
        )
        .expect("test yaml should parse");

        apply_miaonet_settings_update(&mut document, &sample_update())
            .expect("settings update should apply");

        assert_eq!(
            yaml_string_property(&document, "TokenDataEncrypted").as_deref(),
            Some("secret")
        );
        assert_eq!(
            yaml_string_property(&document, "LastName").as_deref(),
            Some("Maddy")
        );
        assert_eq!(
            yaml_string_property(&document, "UnknownOption").as_deref(),
            Some("keep")
        );
        let settings =
            miaonet_settings_from_document(&document).expect("updated settings should load");
        assert_eq!(settings.emotes, vec!["Hi!", "p:granny/laugh"]);
        assert_eq!(settings.emote_opacity, 6);
        assert_eq!(settings.player_opacity, 7);
        assert_eq!(settings.player_name_opacity, 6);
        assert!(settings.distance_based_opacity);
        assert_eq!(settings.min_player_opacity_multiplier, 2);
        assert!(!settings.show_avatar);
        assert!(!settings.enable_emote_wheel);
    }

    #[test]
    fn external_emotes_override_legacy_yaml_emotes() {
        let document: serde_yaml::Value =
            serde_yaml::from_str("Emotes:\n  - legacy\n").expect("test yaml should parse");
        let settings = miaonet_settings_from_document_with_emotes(
            &document,
            Some(vec!["new first".to_string(), "new second".to_string()]),
        )
        .expect("settings with external emotes should load");

        assert_eq!(settings.emotes, vec!["new first", "new second"]);
    }

    #[test]
    fn parses_miaonet_emotes_text_as_one_emote_per_line() {
        assert_eq!(
            parse_miaonet_emotes_file("\u{feff}Hi!\r\np:granny/laugh\r\n\r\n"),
            vec!["Hi!", "p:granny/laugh", ""]
        );
        assert!(parse_miaonet_emotes_file("").is_empty());
    }

    #[test]
    fn writes_and_reads_separate_miaonet_emotes_file() {
        let root = std::env::temp_dir().join(format!(
            "celemod-miaonet-emotes-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .expect("system clock should be valid")
                .as_nanos()
        ));
        let path = root.join(MIAONET_EMOTES_FILE_NAME);
        let emotes = vec!["Hi!".to_string(), "p:granny/laugh".to_string()];

        write_miaonet_emotes_file(&path, &emotes).expect("emotes file should be written");
        assert_eq!(
            read_miaonet_emotes_file(&path).expect("emotes file should be read"),
            Some(emotes)
        );

        fs::remove_dir_all(root).expect("test directory should be removed");
    }

    #[test]
    fn rejects_out_of_range_emote_opacity() {
        let mut document = serde_yaml::Value::Mapping(serde_yaml::Mapping::new());
        let mut update = sample_update();
        update.emote_opacity = 0;
        assert!(apply_miaonet_settings_update(&mut document, &update).is_err());
    }
}

#[cfg(test)]
mod keyboard_input_tests {
    use super::{new_keyboard_input_enabled, without_new_keyboard_input_enabled};

    #[test]
    fn parses_new_keyboard_input_environment_setting() {
        assert!(new_keyboard_input_enabled(
            "# Everest settings\nEVEREST_NEW_KEYBOARD_INPUT = 1\n"
        ));
        assert!(!new_keyboard_input_enabled(
            "EVEREST_NEW_KEYBOARD_INPUT=0\n"
        ));
        assert!(!new_keyboard_input_enabled(
            "# EVEREST_NEW_KEYBOARD_INPUT=1\n"
        ));
    }

    #[test]
    fn removes_new_keyboard_input_without_touching_comments() {
        let updated = without_new_keyboard_input_enabled(
            "# Everest settings\nEVEREST_NEW_KEYBOARD_INPUT=1\n# EVEREST_NEW_KEYBOARD_INPUT=1\nEVEREST_NEW_KEYBOARD_INPUT=0\nOTHER=1\n",
        );
        assert!(!new_keyboard_input_enabled(&updated));
        assert_eq!(
            updated,
            "# Everest settings\n# EVEREST_NEW_KEYBOARD_INPUT=1\nOTHER=1\n"
        );
        assert_eq!(
            without_new_keyboard_input_enabled("EVEREST_NEW_KEYBOARD_INPUT=1\n"),
            ""
        );
    }
}

#[cfg(test)]
mod everest_install_hint_tests {
    use super::with_installer_crash_hint;

    #[test]
    fn appends_a_hint_to_an_installer_native_crash() {
        let message = "Failed to install Everest: Command failed with error: Fatal error. \
                       System.AccessViolationException: Attempted to read or write protected \
                       memory. at MonoMod.MonoModder.FindType";
        let hinted = with_installer_crash_hint(message.to_string());
        assert!(
            hinted.starts_with(message),
            "the install error must stay first"
        );
        assert!(hinted.contains("everestapi.github.io"));
        assert!(hinted.contains("MiniInstaller-win64.exe"));
    }

    #[test]
    fn recognizes_the_localized_crash_message() {
        let hinted = with_installer_crash_hint(
            "System.AccessViolationException: 尝试读取或写入受保护的内存。".to_string(),
        );
        assert!(hinted.contains("杀毒软件"));
    }

    #[test]
    fn leaves_other_install_failures_alone() {
        for message in [
            "Failed to install Everest: Failed to replace C:\\Celeste\\Celeste.dll. Close Celeste",
            "Failed to install Everest: The zip is not an Everest install package for this platform",
            "Failed to install local package mod.zip: unsupported zip",
        ] {
            assert_eq!(with_installer_crash_hint(message.to_string()), message);
        }
    }
}

#[cfg(test)]
mod legacy_loader_tests {
    use super::configure_legacy_loader_environment;
    use std::process::Command;

    #[cfg(any(windows, unix))]
    #[test]
    fn slow_start_environment_reaches_the_child_process() {
        #[cfg(windows)]
        let mut command = {
            let mut command = Command::new("cmd.exe");
            command.args(["/D", "/S", "/C", "set EVEREST_"]);
            command
        };
        #[cfg(unix)]
        let mut command = {
            let mut command = Command::new("sh");
            command.args(["-c", "env | grep '^EVEREST_'"]);
            command
        };

        configure_legacy_loader_environment(&mut command);
        let output = command
            .output()
            .expect("the environment probe child process should start");
        assert!(
            output.status.success(),
            "environment probe failed: {}",
            String::from_utf8_lossy(&output.stderr)
        );

        let stdout = String::from_utf8_lossy(&output.stdout);
        for name in [
            "EVEREST_PARALLEL_LOAD",
            "EVEREST_ILHOOK_STARTUP_TRANSACTION",
            "EVEREST_LOADER_PGO_REORDER",
        ] {
            assert!(
                stdout
                    .lines()
                    .any(|line| line.trim() == format!("{name}=0")),
                "child process did not receive {name}=0; output was: {stdout}"
            );
        }
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let args = std::env::args().collect::<Vec<_>>();
    if args.iter().any(|arg| arg == "--test-mode") {
        TEST_MODE.store(true, Ordering::Relaxed);
    }
    if args.len() == 3 && args[1] == "/update" {
        std::thread::sleep(std::time::Duration::from_millis(500));
        let replacement = &args[2];
        if let Ok(current_exe) = std::env::current_exe() {
            let _ = fs::remove_file(replacement);
            if fs::copy(&current_exe, replacement).is_ok() {
                let _ = std::process::Command::new(replacement).spawn();
            }
        }
        return;
    }

    crate::logging::initialize();

    if !crate::webview_runtime::ensure_available() {
        return;
    }

    crate::logging::info(format_args!(
        "CeleMod v{} ({})",
        env!("VERSION"),
        env!("GIT_HASH")
    ));
    std::thread::spawn(|| {
        let startup_game_paths = if is_test_mode() {
            vec![get_test_game_path()]
        } else {
            get_celestes()
                .iter()
                .filter_map(|game| game.path.as_ref())
                .map(|path| normalize_game_path_buf(path))
                .collect()
        };
        for game_path in startup_game_paths {
            match cleanup_game_mod_download_temp_files(&game_path) {
                Ok(removed) if removed > 0 => {
                    crate::logging::info(format_args!(
                        "Removed {removed} stale Mod download temporary file(s)"
                    ));
                }
                Ok(_) => {}
                Err(error) => {
                    crate::logging::error(format_args!(
                        "Failed to clean stale Mod downloads in {}: {error:#}",
                        game_path.display()
                    ));
                }
            }
        }
    });
    let mut builder = tauri::Builder::default();
    #[cfg(target_os = "android")]
    {
        builder = builder.plugin(crate::android::init());
    }
    #[cfg(desktop)]
    {
        // Remember the window geometry between launches.  Only the size,
        // position and maximized flag are restored: visibility and
        // decorations stay under the app's control.
        let window_state_flags = tauri_plugin_window_state::StateFlags::SIZE
            | tauri_plugin_window_state::StateFlags::POSITION
            | tauri_plugin_window_state::StateFlags::MAXIMIZED;
        builder = builder
            .plugin(tauri_plugin_system_symbols::init())
            .plugin(tauri_plugin_window_controls::init())
            .plugin(
                tauri_plugin_window_state::Builder::default()
                    .with_state_flags(window_state_flags)
                    .build(),
            );
    }
    #[cfg(desktop)]
    {
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            focus_main_window(app);
        }));
    }
    builder
        .plugin(tauri_plugin_deep_link::init())
        .setup(|app| {
            #[cfg(any(windows, target_os = "linux"))]
            {
                let register_handle = app.handle().clone();
                std::thread::spawn(move || {
                    if let Err(error) = register_handle.deep_link().register_all() {
                        crate::logging::warn(format_args!(
                            "Failed to register deep-link schemes: {error}"
                        ));
                    }
                });
            }

            if let Some(urls) = app.deep_link().get_current()? {
                emit_deep_links(app.handle(), urls);
            }
            let app_handle = app.handle().clone();
            app.deep_link().on_open_url(move |event| {
                #[cfg(desktop)]
                focus_main_window(&app_handle);
                emit_deep_links(&app_handle, event.urls());
            });

            #[cfg(target_os = "macos")]
            {
                let window = app.get_webview_window("main").ok_or_else(|| {
                    std::io::Error::new(
                        std::io::ErrorKind::NotFound,
                        "main webview window was not created",
                    )
                })?;
                apply_macos_vibrancy(&window).map_err(std::io::Error::other)?;
            }

            #[cfg(target_os = "windows")]
            {
                let window = app.get_webview_window("main").ok_or_else(|| {
                    std::io::Error::new(
                        std::io::ErrorKind::NotFound,
                        "main webview window was not created",
                    )
                })?;
                apply_windows_webview_background_color(&window, [19, 19, 19, 255]);
                install_windows_move_resize_acrylic_workaround(&window)
                    .map_err(std::io::Error::other)?;
                if let Err(error) = install_windows_accent_change_listener(app.handle(), &window) {
                    crate::logging::warn(format_args!(
                        "Failed to watch Windows system accent changes: {error}"
                    ));
                }
            }

            #[cfg(desktop)]
            {
                let fallback_handle = app.handle().clone();
                std::thread::spawn(move || {
                    std::thread::sleep(Duration::from_millis(2500));
                    if !MAIN_WINDOW_SHOWN.load(Ordering::Acquire)
                        && let Some(window) = fallback_handle.get_webview_window("main")
                    {
                        reveal_main_window(&window);
                    }
                });
            }

            Ok(())
        })
        .plugin(tauri_plugin_http::init())
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![
            take_pending_deep_links,
            download_mod_batch,
            cancel_mod_download,
            set_mod_download_paused,
            cleanup_mod_download_temp_files,
            configure_mods_watcher,
            get_celeste_dirs,
            get_installed_mod_ids,
            get_installed_mods,
            get_invalid_zip_mod_files,
            check_all_mod_contents,
            get_installed_miaonet,
            start_game,
            runtime_platform,
            android_runtime_settings,
            android_read_log,
            android_steam,
            android_pick_package,
            android_pick_game_dir,
            get_loenn_state,
            download_and_install_loenn,
            start_loenn,
            open_url,
            get_blacklist_profiles,
            get_blacklist_profile_count,
            get_direct_blacklist_profile,
            switch_direct_blacklist,
            update_blacklist_mod_file,
            apply_mod_profiles,
            get_mod_options_order,
            set_mod_options_order,
            get_active_profile_mods,
            switch_mod_profile_mods,
            resolve_duplicate_mod_files,
            get_current_profiles,
            get_olympus_presets,
            write_text_file,
            preview_olympus_profiles,
            preview_mod_profiles,
            preview_mod_profiles_json,
            commit_mod_profiles,
            export_mod_profile,
            new_mod_blacklist_profile,
            rename_mod_blacklist_profile,
            get_current_profile,
            remove_mod_blacklist_profile,
            get_mod_update,
            rm_mod,
            expand_mod_profile_dependencies,
            delete_mods,
            delete_mod_files,
            get_everest_version,
            has_new_keyboard_input_enabled,
            remove_new_keyboard_input,
            download_and_install_everest,
            download_and_install_crash_mod_fix,
            install_local_packages,
            celemod_version,
            celemod_hash,
            enable_window_controls,
            show_main_window,
            set_webview_background_color,
            set_window_controls_overlay_visible,
            get_system_accent_color,
            do_self_update,
            start_game_directly,
            check_everest_crash,
            stop_game_for_restart,
            restart_game_with_loader,
            reveal_crash_report,
            verify_celeste_install,
            normalize_game_path,
            get_mod_latest_info,
            get_mod_archive_hashes,
            show_log_window,
            write_frontend_log,
            set_catalog_offline,
            is_catalog_offline,
            is_mod_catalog_downloading,
            is_using_cache,
            configure_mod_cache,
            get_mod_catalog,
            get_mod_cache_status,
            get_database_path,
            set_window_vibrancy,
            get_miaonet_local_state,
            get_miaonet_settings,
            save_miaonet_settings,
            miaonet_atlas::get_miaonet_atlas_catalog,
            miaonet_atlas::get_miaonet_atlas_previews,
            miaonet_atlas::get_miaonet_emote_previews,
            logout_miaonet,
            start_miaonet_oauth,
            keybindings::get_key_bindings,
            keybindings::update_key_binding,
            keybindings::save_touch_buttons,
        ])
        .run(tauri::generate_context!())
        .expect("error while running CeleMod");
}
