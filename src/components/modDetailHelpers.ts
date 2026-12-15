import {
  extractEverestBuild,
  formatEverestVersion,
} from "../api/everestUpdate";
import type { Content, Credit } from "../api/wegfan";
import {
  getModPageUrl,
  getOtherModPageSource,
  type ModPageLinks,
} from "../modPage";
import type { ModPageSource } from "../states";
import {
  alternativesCovering,
  builtinDependencyNames,
  compareManageVersion,
  everestDependencyNames,
  type ManageDependency,
  type ManageNode,
} from "../stores/manage";

export interface NormalizedCreditAuthor {
  name: string;
  role?: string;
  url?: string;
}

export interface NormalizedCreditGroup {
  groupName: string;
  authors: NormalizedCreditAuthor[];
}

export interface ResolvedExternalLink {
  source: ModPageSource;
  label: string;
  url: string;
}

export const formatCompactNumber = (num: number): string => {
  if (!Number.isFinite(num) || num < 0) return "0";
  if (num < 1000) return Math.round(num).toString();
  if (num < 1_000_000) return `${(num / 1000).toFixed(1).replace(/\.0$/, "")}k`;
  if (num < 1_000_000_000)
    return `${(num / 1_000_000).toFixed(1).replace(/\.0$/, "")}m`;
  return `${(num / 1_000_000_000).toFixed(1).replace(/\.0$/, "")}b`;
};

export const formatDetailSize = (bytes?: number | null): string => {
  if (bytes == null || !Number.isFinite(bytes) || bytes <= 0) return "--";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const index = Math.min(
    units.length - 1,
    Math.floor(Math.log(bytes) / Math.log(1024)),
  );
  return `${(bytes / 1024 ** index).toFixed(index === 0 ? 0 : 2)} ${units[index]}`;
};

export const formatDetailDate = (
  value?: string | Date | number | null,
  withTime = false,
): string | null => {
  if (value == null || value === "" || value === 0) return null;
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime()) || date.getTime() <= 0) return null;
  const pad = (v: number) => v.toString().padStart(2, "0");
  const datePart = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(
    date.getDate(),
  )}`;
  if (!withTime) return datePart;
  return `${datePart} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
};

export const matchCloudSubmission = (
  candidates: readonly Content[],
  target: {
    submissionId?: string | null;
    gameBananaId?: number | null;
    submissionName?: string | null;
  },
): Content | null => {
  if (candidates.length === 0) return null;

  if (target.submissionId) {
    const byId = candidates.find((item) => item.id === target.submissionId);
    if (byId) return byId;
  }

  if (target.gameBananaId && target.gameBananaId > 0) {
    const byGb = candidates.find(
      (item) => item.gameBananaId === target.gameBananaId,
    );
    if (byGb) return byGb;
  }

  const normalizedName = target.submissionName?.trim().toLocaleLowerCase();
  if (normalizedName) {
    const byName = candidates.find(
      (item) =>
        item.name.trim().toLocaleLowerCase() === normalizedName &&
        (!target.gameBananaId ||
          target.gameBananaId <= 0 ||
          item.gameBananaId === target.gameBananaId),
    );
    if (byName) return byName;
  }

  return null;
};

export const normalizeCredits = (
  credits?: readonly Credit[] | null,
  fallbackAuthors?: readonly string[] | null,
  defaultGroupLabel = "Credits",
): NormalizedCreditGroup[] => {
  const groups: NormalizedCreditGroup[] = [];

  if (credits && credits.length > 0) {
    for (const group of credits) {
      const seen = new Set<string>();
      const authors: NormalizedCreditAuthor[] = [];
      for (const author of group.authors ?? []) {
        const name = author.name?.trim();
        if (!name) continue;
        const key = `${name.toLocaleLowerCase()}::${(author.role ?? "").trim().toLocaleLowerCase()}`;
        if (seen.has(key)) continue;
        seen.add(key);
        authors.push({
          name,
          role: author.role?.trim() || undefined,
          url: author.url?.trim() || undefined,
        });
      }
      if (authors.length > 0) {
        groups.push({
          groupName: group.groupName?.trim() || defaultGroupLabel,
          authors,
        });
      }
    }
  }

  if (groups.length > 0) return groups;

  if (fallbackAuthors && fallbackAuthors.length > 0) {
    const seen = new Set<string>();
    const authors: NormalizedCreditAuthor[] = [];
    for (const raw of fallbackAuthors) {
      const name = raw.trim();
      if (!name) continue;
      const key = name.toLocaleLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      authors.push({ name });
    }
    if (authors.length > 0) {
      return [{ groupName: defaultGroupLabel, authors }];
    }
  }

  return [];
};

export type ManageDependencyRowState =
  | "healthy"
  | "version"
  | "disabled"
  | "missing"
  | "optional-missing";

export interface ResolvedManageDependencyRow {
  kind: "builtin" | "everest" | "mod";
  state: ManageDependencyRowState;
  currentVersion: string | null;
  isOutdated: boolean;
  coveredBy: string | null;
  navigateModName: string | null;
  canOpenEverestPage: boolean;
  canDownload: boolean;
  canEnable: boolean;
}

export const formatEverestVersionLabel = (version: string): string | null => {
  const trimmed = version.trim();
  if (!trimmed) return null;
  return formatEverestVersion(trimmed) || null;
};

export const resolveManageDependencyRow = (
  dep: ManageDependency,
  nodes: Record<string, ManageNode>,
  currentEverestVersion = "",
): ResolvedManageDependencyRow => {
  if (builtinDependencyNames.has(dep.name)) {
    return {
      kind: "builtin",
      state: "healthy",
      currentVersion: null,
      isOutdated: false,
      coveredBy: null,
      navigateModName: null,
      canOpenEverestPage: false,
      canDownload: false,
      canEnable: false,
    };
  }

  if (everestDependencyNames.has(dep.name)) {
    const currentVersion = formatEverestVersionLabel(currentEverestVersion);
    if (!currentVersion) {
      return {
        kind: "everest",
        state: dep.optional ? "optional-missing" : "missing",
        currentVersion: null,
        isOutdated: false,
        coveredBy: null,
        navigateModName: null,
        canOpenEverestPage: true,
        canDownload: false,
        canEnable: false,
      };
    }
    const installedBuild = extractEverestBuild(currentEverestVersion);
    const requiredBuild = extractEverestBuild(dep.version);
    const isOutdated = installedBuild > 0 && requiredBuild > installedBuild;
    return {
      kind: "everest",
      state: isOutdated ? "version" : "healthy",
      currentVersion,
      isOutdated,
      coveredBy: null,
      navigateModName: null,
      canOpenEverestPage: true,
      canDownload: false,
      canEnable: false,
    };
  }

  const depNode = nodes[dep.name];
  const coveredBy = alternativesCovering(dep.name, nodes)[0] ?? null;

  if (!depNode) {
    if (coveredBy) {
      return {
        kind: "mod",
        state: "healthy",
        currentVersion: null,
        isOutdated: false,
        coveredBy,
        navigateModName: coveredBy,
        canOpenEverestPage: false,
        canDownload: false,
        canEnable: false,
      };
    }
    return {
      kind: "mod",
      state: dep.optional ? "optional-missing" : "missing",
      currentVersion: null,
      isOutdated: false,
      coveredBy: null,
      navigateModName: null,
      canOpenEverestPage: false,
      canDownload: true,
      canEnable: false,
    };
  }

  const isOutdated =
    Boolean(dep.version.trim()) &&
    compareManageVersion(depNode.version, dep.version) < 0;
  const currentVersion = depNode.version ? `v${depNode.version}` : null;

  if (depNode.enabled) {
    return {
      kind: "mod",
      state: isOutdated ? "version" : "healthy",
      currentVersion,
      isOutdated,
      coveredBy: null,
      navigateModName: dep.name,
      canOpenEverestPage: false,
      canDownload: false,
      canEnable: false,
    };
  }

  if (coveredBy) {
    return {
      kind: "mod",
      state: isOutdated ? "version" : "healthy",
      currentVersion,
      isOutdated,
      coveredBy,
      navigateModName: dep.name,
      canOpenEverestPage: false,
      canDownload: false,
      canEnable: false,
    };
  }

  return {
    kind: "mod",
    state: "disabled",
    currentVersion,
    isOutdated,
    coveredBy: null,
    navigateModName: dep.name,
    canOpenEverestPage: false,
    canDownload: false,
    canEnable: true,
  };
};

export const resolveExternalLinks = (
  links: ModPageLinks,
  preferredSource: ModPageSource,
): ResolvedExternalLink[] => {
  const orderedSources: ModPageSource[] = [
    preferredSource,
    getOtherModPageSource(preferredSource),
  ];
  const result: ResolvedExternalLink[] = [];
  for (const source of orderedSources) {
    const url = getModPageUrl(links, source);
    if (!url) continue;
    result.push({
      source,
      label: source === "wegfan" ? "WEGFan" : "GameBanana",
      url,
    });
  }
  return result;
};
