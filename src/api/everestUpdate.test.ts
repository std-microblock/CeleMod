import { expect, test } from "vitest";
import type { ManageNode } from "../stores/manage";
import type { CrashModFix, UpdateInfo } from "./updateInfo";
import {
  extractEverestBuild,
  fetchLatestOfficialEverestStable,
  findRequiredEverestVersion,
  formatEverestVersion,
  resolveEverestUpdateTarget,
  type OfficialEverestVersion,
} from "./everestUpdate";

const makeNode = (
  name: string,
  options: Partial<ManageNode> = {},
): ManageNode => ({
  name,
  id: "0",
  enabled: true,
  enabledByName: true,
  version: "1.0.0",
  file: `${name}.zip`,
  size: 0,
  modifiedAt: 0,
  isDirectory: false,
  dependencies: [],
  dependedBy: [],
  duplicateFiles: [],
  meta: null,
  ...options,
});

const makeUpdateInfo = (overrides: Partial<UpdateInfo> = {}): UpdateInfo => ({
  version: "1.2.2",
  info: "",
  auto_download: [],
  manual: [],
  ...overrides,
});

test("extractEverestBuild parses plain, semver, azure, prefixed, and empty versions", () => {
  expect(extractEverestBuild("6696")).toBe(6696);
  expect(extractEverestBuild(6696)).toBe(6696);
  expect(extractEverestBuild("1.6696.0")).toBe(6696);
  expect(extractEverestBuild("1.5577.0-azure-12345")).toBe(5577);
  expect(extractEverestBuild("v1.6696.0")).toBe(6696);
  expect(extractEverestBuild("V1.5800.1-dev")).toBe(5800);
  expect(extractEverestBuild("5577-ultra")).toBe(5577);
  expect(extractEverestBuild("")).toBe(0);
  expect(extractEverestBuild("   ")).toBe(0);
  expect(extractEverestBuild(null)).toBe(0);
  expect(extractEverestBuild(undefined)).toBe(0);
  expect(extractEverestBuild("0")).toBe(0);
  expect(extractEverestBuild("1.0.0")).toBe(0);
  expect(extractEverestBuild(0)).toBe(0);
  expect(extractEverestBuild(-10)).toBe(0);
  expect(extractEverestBuild("dev")).toBe(0);
});

test("formatEverestVersion presents build numbers and semver in the canonical 1.<build>.0 form", () => {
  expect(formatEverestVersion("6722")).toBe("1.6722.0");
  expect(formatEverestVersion(6722)).toBe("1.6722.0");
  expect(formatEverestVersion("1.6771.0")).toBe("1.6771.0");
  expect(formatEverestVersion("v1.6771.0")).toBe("1.6771.0");
  expect(formatEverestVersion("1.6771.0-ultra")).toBe("1.6771.0");
  expect(formatEverestVersion("")).toBe("");
  expect(formatEverestVersion(null)).toBe("");
  expect(formatEverestVersion(undefined)).toBe("");
  expect(formatEverestVersion("dev")).toBe("dev");
});

test("findRequiredEverestVersion picks highest non-optional build from enabled mods", () => {
  const nodes: Record<string, ManageNode> = {
    DisabledMod: makeNode("DisabledMod", {
      enabled: false,
      dependencies: [{ name: "Everest", version: "1.9999.0", optional: false }],
    }),
    OptionalOnlyMod: makeNode("OptionalOnlyMod", {
      dependencies: [
        { name: "EverestCore", version: "1.8888.0", optional: true },
      ],
    }),
    OlderMod: makeNode("OlderMod", {
      dependencies: [{ name: "Everest", version: "1.5000.0", optional: false }],
    }),
    NewerModA: makeNode("NewerModA", {
      dependencies: [
        { name: "Everest", version: "1.6696.0", optional: false },
        { name: "EverestCore", version: "1.6696.0", optional: false },
      ],
    }),
    NewerModB: makeNode("NewerModB", {
      dependencies: [
        { name: "EverestCore", version: "1.6696.0", optional: false },
      ],
    }),
  };

  expect(findRequiredEverestVersion(nodes)).toEqual({
    build: 6696,
    version: "1.6696.0",
    requiredBy: ["NewerModA", "NewerModB"],
  });
});

test("findRequiredEverestVersion returns null when no enabled mod requires Everest", () => {
  const nodes: Record<string, ManageNode> = {
    RegularMod: makeNode("RegularMod", {
      dependencies: [
        { name: "Celeste", version: "1.4.0.0", optional: false },
        { name: "FrostHelper", version: "1.68.0", optional: false },
      ],
    }),
  };

  expect(findRequiredEverestVersion(nodes)).toBe(null);
});

test("resolveEverestUpdateTarget handles Official Everest with wegfan and direct mirrors", () => {
  const officialStable: OfficialEverestVersion = {
    version: 6696,
    branch: "stable",
    date: "2026-01-01T00:00:00Z",
    mainDownload: "https://example.com/everest-6696.zip",
  };

  const wegfanResult = resolveEverestUpdateTarget({
    currentEverestVersion: "5577",
    currentEverestIsUltra: false,
    updateInfo: null,
    mirror: "wegfan",
    officialStable,
  });
  expect(wegfanResult.installedBuild).toBe(5577);
  expect(wegfanResult.hasUpdate).toBe(true);
  expect(wegfanResult.target).toEqual({
    version: "6696",
    build: 6696,
    url: "https://celeste.weg.fan/api/v2/download/everest/6696",
    isUltra: false,
    postInstallFixes: [],
  });

  const directResult = resolveEverestUpdateTarget({
    currentEverestVersion: "1.5577.0-azure-99999",
    currentEverestIsUltra: false,
    updateInfo: null,
    mirror: "0x0ade",
    officialStable,
  });
  expect(directResult.installedBuild).toBe(5577);
  expect(directResult.hasUpdate).toBe(true);
  expect(directResult.target?.url).toBe("https://example.com/everest-6696.zip");
});

test("resolveEverestUpdateTarget reports up-to-date and dev-build-0 without false updates", () => {
  const officialStable: OfficialEverestVersion = {
    version: 6696,
    branch: "stable",
    date: "2026-01-01T00:00:00Z",
    mainDownload: "https://example.com/everest-6696.zip",
  };

  const upToDate = resolveEverestUpdateTarget({
    currentEverestVersion: "6696",
    currentEverestIsUltra: false,
    updateInfo: null,
    mirror: "wegfan",
    officialStable,
  });
  expect(upToDate.installedBuild).toBe(6696);
  expect(upToDate.hasUpdate).toBe(false);

  const newerInstalled = resolveEverestUpdateTarget({
    currentEverestVersion: "6700",
    currentEverestIsUltra: false,
    updateInfo: null,
    mirror: "wegfan",
    officialStable,
  });
  expect(newerInstalled.installedBuild).toBe(6700);
  expect(newerInstalled.hasUpdate).toBe(false);

  const devBuildZero = resolveEverestUpdateTarget({
    currentEverestVersion: "0",
    currentEverestIsUltra: false,
    updateInfo: null,
    mirror: "wegfan",
    officialStable,
  });
  expect(devBuildZero.installedBuild).toBe(0);
  expect(devBuildZero.hasUpdate).toBe(false);
});

test("resolveEverestUpdateTarget handles EverestUltra stable selection and RushHelper post-install fix", () => {
  const rushFix: CrashModFix = {
    id: "rush-fix",
    mod_name: "RushHelper",
    affected_versions: ["1.0.0"],
    fixed_version: "1.0.1",
    url: "https://example.com/rushhelper-fixed.zip",
    sha256: "abc123",
  };
  const otherFix: CrashModFix = {
    id: "other-fix",
    mod_name: "OtherHelper",
    affected_versions: ["1.0.0"],
    fixed_version: "1.0.1",
    url: "https://example.com/other.zip",
    sha256: "def456",
  };

  const updateInfo = makeUpdateInfo({
    everest_ultra: {
      enabled: true,
      versions: [
        {
          version: "1.5500.0-ultra",
          channel: "stable",
          date: "2025-11-01",
          url: "https://example.com/ultra-5500.zip",
        },
        {
          version: "1.7000.0-ultra-beta",
          channel: "beta",
          date: "2026-02-01",
          url: "https://example.com/ultra-7000-beta.zip",
        },
        {
          version: "1.6696.0-ultra",
          channel: "",
          date: "2026-01-15",
          url: "https://example.com/ultra-6696.zip",
        },
      ],
    },
    crash_mod_fixes: [rushFix, otherFix],
  });

  const outdated = resolveEverestUpdateTarget({
    currentEverestVersion: "1.5500.0-ultra",
    currentEverestIsUltra: true,
    updateInfo,
    mirror: "wegfan",
    officialStable: null,
  });
  expect(outdated.installedBuild).toBe(5500);
  expect(outdated.hasUpdate).toBe(true);
  expect(outdated.target).toEqual({
    version: "1.6696.0-ultra",
    build: 6696,
    url: "https://example.com/ultra-6696.zip",
    isUltra: true,
    postInstallFixes: [rushFix],
  });

  const current = resolveEverestUpdateTarget({
    currentEverestVersion: "6696",
    currentEverestIsUltra: true,
    updateInfo,
    mirror: "wegfan",
    officialStable: null,
  });
  expect(current.installedBuild).toBe(6696);
  expect(current.hasUpdate).toBe(false);
});

test("fetchLatestOfficialEverestStable picks highest stable build, caches, and resets on error", async () => {
  const originalFetch = globalThis.fetch;
  let callCount = 0;

  try {
    globalThis.fetch = (async () => {
      callCount += 1;
      return new Response(
        JSON.stringify([
          {
            version: 6800,
            branch: "dev",
            date: "2026-03-01",
            mainDownload: "https://example.com/6800.zip",
          },
          {
            version: 6500,
            branch: "stable",
            date: "2026-01-01",
            mainDownload: "https://example.com/6500.zip",
          },
          {
            version: 6696,
            branch: "stable",
            date: "2026-02-01",
            mainDownload: "https://example.com/6696.zip",
          },
        ]),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }) as typeof globalThis.fetch;

    const first = await fetchLatestOfficialEverestStable(true);
    expect(first?.version).toBe(6696);
    expect(callCount).toBe(1);

    const cached = await fetchLatestOfficialEverestStable(false);
    expect(cached?.version).toBe(6696);
    expect(callCount).toBe(1);

    globalThis.fetch = (async () => {
      callCount += 1;
      return new Response("upstream error", { status: 502 });
    }) as typeof globalThis.fetch;

    await expect(() => fetchLatestOfficialEverestStable(true)).rejects.toThrow(/502/);
    expect(callCount).toBe(2);

    // Cache should have been reset after error so a subsequent non-forced call retries.
    globalThis.fetch = (async () => {
      callCount += 1;
      return new Response(
        JSON.stringify([
          {
            version: 6701,
            branch: "stable",
            date: "2026-04-01",
            mainDownload: "https://example.com/6701.zip",
          },
        ]),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }) as typeof globalThis.fetch;

    const recovered = await fetchLatestOfficialEverestStable(false);
    expect(recovered?.version).toBe(6701);
    expect(callCount).toBe(3);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
