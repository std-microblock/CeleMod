import { useContext, useEffect, useState } from "react";
import _i18n from "./i18n";
import { PopupContext, createPopup } from "./components/Popup";
import { confirmAndroidDiscouragedMod } from "./components/ModWarningPopup";
import { normalizeModLookupName } from "./modWarnings";
import { DownloadTask } from "./components/DownloadList";
import { loadModCatalog, type CatalogMod } from "./api/modCatalog";
import type { ModBlacklistProfile, ProfileImportResult } from "./ipc/blacklist";
import type { Download } from "./stores/download";
import {
  reloadBlacklistState,
  reloadInstalledMods,
  useAppStore,
} from "./states";
import { rpc } from "./rpc";

export interface ProfileImportProgress {
  total: number;
  finished: number;
  failed: number;
  current: string;
  progress: number;
  discovered: string[];
  tasks: Download.TaskInfo[];
}

export interface ProfileImportPlan {
  profiles: ModBlacklistProfile[];
  requestedMods: string[];
  missingMods: string[];
  unresolvedMods: string[];
  downloads: CatalogMod[];
}

const parseProfileImportResult = (raw: string) => {
  try {
    return JSON.parse(raw) as ProfileImportResult;
  } catch {
    throw new Error(raw);
  }
};

const normalizedKey = (value: string) =>
  value
    .replace(/\.[^.]+$/, "")
    .replace(/[^a-z0-9]/gi, "")
    .toLocaleLowerCase();
const BUILT_IN_DEPENDENCIES = new Set(["celeste", "everest", "everestcore"]);
const pendingProfileFiles = new Map<string, Promise<boolean>>();
const isBuiltInDependency = (name: string) =>
  BUILT_IN_DEPENDENCIES.has(name.trim().toLocaleLowerCase());

export const previewProfileFile = async (
  gamePath: string,
  sourcePath: string,
) =>
  parseProfileImportResult(
    await (rpc.invoke("preview_mod_profiles", { gamePath, sourcePath }) as Promise<string>),
  );

export const previewProfileJson = async (gamePath: string, contents: string) =>
  parseProfileImportResult(
    await (rpc.invoke("preview_mod_profiles_json", { gamePath, contents }) as Promise<string>),
  );

export const previewOlympusProfiles = async (
  gamePath: string,
  profileNames: string[],
) =>
  parseProfileImportResult(
    await (rpc.invoke("preview_olympus_profiles", { gamePath, profileNames: JSON.stringify(profileNames) }) as Promise<string>),
  );

export const previewProfileModList = (
  gamePath: string,
  name: string,
  modNames: string[],
  autoDeps: boolean,
) =>
  previewProfileJson(
    gamePath,
    JSON.stringify({
      format: "celemod-profile",
      version: 2,
      ...(autoDeps ? { auto_deps: true } : {}),
      name,
      enabled_mods: modNames,
    }),
  );

export const resolveProfileImportPlan = async (
  result: ProfileImportResult,
): Promise<ProfileImportPlan> => {
  const catalog = await loadModCatalog();
  const catalogByName = new Map(
    catalog.map((mod) => [mod.name.toLocaleLowerCase(), mod]),
  );
  const catalogByFile = new Map(
    catalog.map((mod) => [normalizedKey(mod.name), mod]),
  );
  const missingFileKeys = new Set(result.missing_files.map(normalizedKey));
  const olympusAliases = new Map<string, string>();
  for (const file of result.missing_files) {
    const mod = catalogByFile.get(normalizedKey(file));
    if (mod) olympusAliases.set(file.toLocaleLowerCase(), mod.name);
  }
  const profiles = result.profiles.map((profile) => ({
    ...profile,
    enabled_mods: profile.enabled_mods
      .map((name) => olympusAliases.get(name.toLocaleLowerCase()) ?? name)
      .filter((name) => !isBuiltInDependency(name)),
  }));
  const requestedMods = [
    ...new Set(profiles.flatMap((profile) => profile.enabled_mods)),
  ];
  const unresolvedMods: string[] = [];
  const downloadsByName = new Map<string, CatalogMod>();
  for (const missing of result.missing_mods) {
    if (isBuiltInDependency(missing)) continue;
    const mod =
      catalogByName.get(missing.toLocaleLowerCase()) ??
      catalogByFile.get(normalizedKey(missing));
    if (mod) downloadsByName.set(mod.name.toLocaleLowerCase(), mod);
    else unresolvedMods.push(missing);
  }
  for (const fileKey of missingFileKeys) {
    const mod = catalogByFile.get(fileKey);
    if (mod) downloadsByName.set(mod.name.toLocaleLowerCase(), mod);
    else {
      const file = result.missing_files.find(
        (candidate) => normalizedKey(candidate) === fileKey,
      );
      if (file) unresolvedMods.push(file);
    }
  }
  return {
    profiles,
    requestedMods,
    missingMods: result.missing_mods,
    unresolvedMods: [...new Set(unresolvedMods)],
    downloads: [...downloadsByName.values()],
  };
};

const sourceForMod = (mod: CatalogMod) => {
  const file = mod.submissionFile;
  return file.gameBananaId && file.gameBananaId > 0
    ? String(file.gameBananaId)
    : file.url;
};

const downloadPlannedMods = async (
  plan: ProfileImportPlan,
  onProgress: (progress: ProfileImportProgress) => void,
) => {
  const roots = plan.downloads.map((mod) => {
    const source = sourceForMod(mod);
    if (!source) throw new Error(`${mod.name}: 没有可用下载地址`);
    return [mod.name, source] as [string, string];
  });
  const rootNames = roots.map(([name]) => name);
  let snapshot: Download.TaskInfo[] = [];
  const report = (current = "") => {
    const finished = snapshot.filter(
      (task) => task.state === "finished",
    ).length;
    const failed = snapshot.filter((task) => task.state === "failed").length;
    const active = snapshot.find((task) => task.state === "pending");
    onProgress({
      total: snapshot.length || roots.length,
      finished,
      failed,
      current: active?.name ?? current,
      progress: snapshot.length
        ? snapshot.reduce((sum, task) => sum + task.progress, 0) /
          snapshot.length
        : 0,
      discovered: snapshot
        .map((task) => task.name)
        .filter((name) => !rootNames.includes(name)),
      tasks: snapshot,
    });
  };
  report();
  await new Promise<void>((resolve, reject) => {
    const onDownloadEvent = (
      rawTasks: string,
      state: "pending" | "failed" | "finished",
    ) => {
      let backendTasks: Array<{
        name: string;
        url: string;
        dest: string;
        requested: boolean;
        dependencies: string[];
        cancel_key: string;
        status: "Waiting" | "Downloading" | "Finished" | "Failed";
        data: string;
        downloaded_bytes: number;
        total_bytes: number;
        speed_bytes_per_sec: number;
      }>;
      try {
        backendTasks = JSON.parse(rawTasks);
      } catch (error) {
        reject(new Error(`Invalid download status: ${String(error)}`));
        return;
      }
      const mapped: Download.TaskInfo[] = backendTasks.map((task, index) => ({
        name: task.name,
        progress:
          task.status === "Finished" ? 100 : Number.parseFloat(task.data) || 0,
        requested: task.requested,
        dependencies: task.dependencies ?? [],
        cancelKey: task.cancel_key,
        source: task.url,
        mod: { name: task.name },
        state: (state === "finished" || task.status === "Finished"
          ? "finished"
          : task.status === "Failed"
            ? "failed"
            : "pending") as Download.TaskInfo["state"],
        error: task.status === "Failed" ? task.data : undefined,
        downloadedBytes: task.downloaded_bytes || 0,
        totalBytes: task.total_bytes || 0,
        speedBytesPerSec: task.speed_bytes_per_sec || 0,
        canceled: task.status === "Failed" && task.data === "Download canceled",
        paused: false,
        attemptId: -1000 - index,
      }));
      const byName = new Map(
        mapped.map((task) => [task.name.toLocaleLowerCase(), task]),
      );
      const aggregate = (
        task: Download.TaskInfo,
        seen = new Set<string>(),
      ): number => {
        const key = task.name.toLocaleLowerCase();
        if (seen.has(key)) return 0;
        seen.add(key);
        const dependencies = task.dependencies
          .map((name) => byName.get(name.toLocaleLowerCase()))
          .filter((value): value is Download.TaskInfo => Boolean(value));
        if (dependencies.length === 0) return task.progress;
        return (
          [
            task.progress,
            ...dependencies.map((dependency) => aggregate(dependency, seen)),
          ].reduce((sum, value) => sum + value, 0) /
          (dependencies.length + 1)
        );
      };
      snapshot = mapped.map((task) =>
        task.requested ? { ...task, progress: aggregate(task) } : task,
      );
      report();
      if (state === "finished") resolve();
      if (state === "failed")
        reject(
          new Error(
            snapshot.find((task) => task.error)?.error || "Download failed",
          ),
        );
    };
    void rpc.stream("download_mod_batch", { roots: JSON.stringify(roots), modsDir: `${useAppStore.getState().gamePath}/Mods/`, downloadTypeDefaults: JSON.stringify({
        ...useAppStore.getState().downloadTypeDefaults,
        __default: true,
      }), profileEnabled: false, currentProfileName: "", alwaysOnMods: JSON.stringify(useAppStore.getState().alwaysOnMods), useCnProxy: false, multiThread: useAppStore.getState().useMultiThread, mirror: useAppStore.getState().mirror }, onDownloadEvent).catch(reject);
  });
};
const commitProfiles = async (
  gamePath: string,
  profiles: ModBlacklistProfile[],
) => {
  await reloadInstalledMods();
  const raw = await (rpc.invoke("commit_mod_profiles", { gamePath, profiles: JSON.stringify(profiles) }) as Promise<string>);
  const result = parseProfileImportResult(raw);
  await reloadBlacklistState(gamePath);
  return result;
};

export const executeProfileImport = async (
  gamePath: string,
  plan: ProfileImportPlan,
  onProgress: (progress: ProfileImportProgress) => void,
) => {
  if (plan.unresolvedMods.length > 0) {
    throw new Error(`找不到 Mod：${plan.unresolvedMods.join(", ")}`);
  }
  if (plan.downloads.length > 0) {
    await downloadPlannedMods(plan, onProgress);
  }
  return commitProfiles(gamePath, plan.profiles);
};

const ProfileInstallProgress = ({
  plan,
  onDone,
  onSettled,
}: {
  plan: ProfileImportPlan;
  onDone: () => void;
  onSettled: (success: boolean) => void;
}) => {
  const popup = useContext(PopupContext);
  const gamePath = useAppStore((state) => state.gamePath);
  const [progress, setProgress] = useState<ProfileImportProgress>({
    total: plan.downloads.length,
    finished: 0,
    failed: 0,
    current: "",
    progress: 0,
    discovered: [],
    tasks: [],
  });
  const [error, setError] = useState("");

  useEffect(() => {
    void executeProfileImport(gamePath, plan, setProgress)
      .then(() => {
        onDone();
        onSettled(true);
        popup.hide();
      })
      .catch((reason) => {
        setError(String(reason));
        onSettled(false);
      });
  }, []);

  const running = progress.tasks.some((task) => task.state === "pending");
  const taskMap = new Map(
    progress.tasks.map((task) => [task.name.toLocaleLowerCase(), task]),
  );
  const rootTasks = progress.tasks.filter((task) => task.requested);
  const visibleTasks = rootTasks.length > 0 ? rootTasks : progress.tasks;
  return (
    <div className="popup-content profile-install-progress-popup">
      <div className="title">{_i18n.t("正在安装 Profile")}</div>
      <div className="content">
        <div className="profile-install-progress-summary">
          <strong>{progress.current || _i18n.t("准备下载")}</strong>
          <span>
            {progress.finished} / {progress.total}
          </span>
        </div>
        <div className="profile-install-task-list">
          {visibleTasks.map((task) => (
            <DownloadTask
              key={`${task.name}-${task.attemptId}`}
              task={task}
              dependencyTasks={task.dependencies
                .map((name) => taskMap.get(name.toLocaleLowerCase()))
                .filter((value): value is Download.TaskInfo => Boolean(value))}
              initialExpanded
              allowRetry={false}
              allowControl={false}
            />
          ))}
        </div>
        {error && <div className="fatal-error">{error}</div>}
      </div>
      <div className="buttons">
        {running && (
          <button
            onClick={() => {
              const root = plan.downloads[0]?.name;
              if (root) void rpc.invoke("cancel_mod_download", { name: root });
            }}
          >
            {_i18n.t("取消")}
          </button>
        )}
        {error && <button onClick={popup.hide}>{_i18n.t("确认")}</button>}
      </div>
    </div>
  );
};

const ProfileInstallConfirm = ({
  plan,
  onCancel,
  onConfirm,
}: {
  plan: ProfileImportPlan;
  onCancel: () => void;
  onConfirm: () => void;
}) => {
  return (
    <div className="popup-content profile-install-confirm-popup">
      <div className="title">{_i18n.t("确认安装 Profile")}</div>
      <div className="content">
        <div className="profile-install-summary">
          <strong>
            {plan.profiles.map((profile) => profile.name).join(", ")}
          </strong>
          <span>{plan.requestedMods.length} Mods</span>
        </div>
        <section>
          <h4>{_i18n.t("将启用")}</h4>
          <div>{plan.requestedMods.join(", ") || _i18n.t("无")}</div>
        </section>
        <section>
          <h4>{_i18n.t("需要安装")}</h4>
          <div>
            {plan.downloads.map((mod) => mod.name).join(", ") || _i18n.t("无")}
          </div>
        </section>
        {plan.profiles.some((profile) => profile.auto_deps) && (
          <section>
            <h4>{_i18n.t("自动补全依赖")}</h4>
            <div>
              {_i18n.t("安装过程中发现的必需依赖也会下载并加入 Profile")}
            </div>
          </section>
        )}
        {plan.unresolvedMods.length > 0 && (
          <section className="failed">
            <h4>{_i18n.t("无法找到")}</h4>
            <div>{plan.unresolvedMods.join(", ")}</div>
          </section>
        )}
      </div>
      <div className="buttons">
        <button onClick={onCancel}>{_i18n.t("取消")}</button>
        <button disabled={plan.unresolvedMods.length > 0} onClick={onConfirm}>
          {_i18n.t("开始安装")}
        </button>
      </div>
    </div>
  );
};

const waitForProfileConfirmation = (plan: ProfileImportPlan) =>
  new Promise<boolean>((resolve) => {
    let settled = false;
    const settle = (value: boolean) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    const controls = createPopup(
      () => (
        <ProfileInstallConfirm
          plan={plan}
          onCancel={() => {
            settle(false);
            controls.hide();
          }}
          onConfirm={() => {
            settle(true);
            controls.hide();
          }}
        />
      ),
      { cancelable: false },
    );
  });
const installProfilePlan = async (
  plan: ProfileImportPlan,
  onDone: () => void = () => undefined,
) => {
  if (!(await waitForProfileConfirmation(plan))) return false;
  const downloaded = plan.downloads.map((mod) => mod.name);
  if (!(await confirmAndroidDiscouragedMod(downloaded, "install"))) {
    return false;
  }
  const downloadedKeys = new Set(downloaded.map(normalizeModLookupName));
  const enabledOnly = plan.requestedMods.filter(
    (name) => !downloadedKeys.has(normalizeModLookupName(name)),
  );
  if (!(await confirmAndroidDiscouragedMod(enabledOnly, "enable"))) {
    return false;
  }
  return new Promise<boolean>((resolve) => {
    createPopup(
      () => (
        <ProfileInstallProgress
          plan={plan}
          onDone={onDone}
          onSettled={resolve}
        />
      ),
      { cancelable: false },
    );
  });
};

export const installProfileFile = (
  gamePath: string,
  sourcePath: string,
  onDone?: () => void,
) => {
  const key = `${gamePath}\0${sourcePath}`.toLocaleLowerCase();
  const pending = pendingProfileFiles.get(key);
  if (pending) return pending;
  const task = previewProfileFile(gamePath, sourcePath)
    .then(resolveProfileImportPlan)
    .then((plan) => installProfilePlan(plan, onDone))
    .finally(() => pendingProfileFiles.delete(key));
  pendingProfileFiles.set(key, task);
  return task;
};

export const installProfileJson = async (
  gamePath: string,
  contents: string,
  onDone?: () => void,
) =>
  installProfilePlan(
    await resolveProfileImportPlan(
      await previewProfileJson(gamePath, contents),
    ),
    onDone,
  );

export const installProfileModList = async (
  gamePath: string,
  name: string,
  modNames: string[],
  autoDeps: boolean,
  onDone?: () => void,
) =>
  installProfilePlan(
    await resolveProfileImportPlan(
      await previewProfileModList(gamePath, name, modNames, autoDeps),
    ),
    onDone,
  );

export const installOlympusProfiles = async (
  gamePath: string,
  profileNames: string[],
  onDone?: () => void,
) =>
  installProfilePlan(
    await resolveProfileImportPlan(
      await previewOlympusProfiles(gamePath, profileNames),
    ),
    onDone,
  );
export const installSingleMod = async (
  mod: CatalogMod,
  onDone: () => void = () => undefined,
) => {
  const confirmed = await new Promise<boolean>((resolve) => {
    const popup = createPopup(
      () => (
        <div className="popup-content profile-install-confirm-popup">
          <div className="title">{_i18n.t("确认安装 Mod")}</div>
          <div className="content">
            <div className="profile-install-summary">
              <strong>{mod.name}</strong>
              <span>{mod.version}</span>
            </div>
            <section>
              <h4>{_i18n.t("依赖")}</h4>
              <div>{_i18n.t("安装过程中发现的必需依赖会自动补全")}</div>
            </section>
          </div>
          <div className="buttons">
            <button
              onClick={() => {
                resolve(false);
                popup.hide();
              }}
            >
              {_i18n.t("取消")}
            </button>
            <button
              onClick={() => {
                resolve(true);
                popup.hide();
              }}
            >
              {_i18n.t("开始安装")}
            </button>
          </div>
        </div>
      ),
      { cancelable: false },
    );
  });
  if (!confirmed) return false;
  if (!(await confirmAndroidDiscouragedMod(mod.name, "install"))) return false;
  const plan: ProfileImportPlan = {
    profiles: [],
    requestedMods: [mod.name],
    missingMods: [mod.name],
    unresolvedMods: [],
    downloads: [mod],
  };
  return new Promise<boolean>((resolve) => {
    createPopup(
      () => (
        <ProfileInstallProgress
          plan={plan}
          onDone={onDone}
          onSettled={resolve}
        />
      ),
      { cancelable: false },
    );
  });
};
