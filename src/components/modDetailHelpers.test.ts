import { expect, test } from "vitest";
import type { Content } from "../api/wegfan";
import type { ManageNode } from "../stores/manage";
import {
  formatCompactNumber,
  formatDetailDate,
  formatDetailSize,
  formatEverestVersionLabel,
  matchCloudSubmission,
  normalizeCredits,
  resolveExternalLinks,
  resolveManageDependencyRow,
} from "./modDetailHelpers";

const makeContent = (overrides: Partial<Content>): Content =>
  ({
    id: "sub-1",
    createTime: new Date("2024-01-01T00:00:00Z"),
    updateTime: new Date("2024-05-01T00:00:00Z"),
    deleteTime: null,
    name: "Strawberry Jam",
    submissionType: "GAME_BANANA_MOD",
    submitter: "SJ Team",
    pageUrl: "https://gamebanana.com/mods/424541",
    gameBananaSection: "Mod",
    gameBananaId: 424541,
    categoryId: 6800,
    categoryName: "Maps",
    subCategoryId: null,
    subCategoryName: null,
    subtitle: "",
    description: "",
    views: 0,
    likes: 0,
    downloads: 0,
    screenshots: [],
    credits: [],
    latestUpdateAddedTime: new Date("2024-05-01T00:00:00Z"),
    files: [],
    ...overrides,
  }) as Content;

test("matchCloudSubmission matches by submissionId even for WEGFan-exclusive items", () => {
  const exclusive = makeContent({
    id: "wegfan-only-99",
    name: "Exclusive Map",
    gameBananaId: -1,
  });
  const other = makeContent({
    id: "other-1",
    name: "Exclusive Map",
    gameBananaId: 12345,
  });

  const matched = matchCloudSubmission([other, exclusive], {
    submissionId: "wegfan-only-99",
    gameBananaId: null,
    submissionName: "Exclusive Map",
  });
  expect(matched?.id).toBe("wegfan-only-99");
});

test("matchCloudSubmission falls back to gameBananaId then exact name", () => {
  const item = makeContent({
    id: "sub-42",
    name: "Frost Helper",
    gameBananaId: 53687,
  });
  expect(matchCloudSubmission([item], {
      submissionId: "old-id",
      gameBananaId: 53687,
    })?.id).toBe("sub-42");
  expect(matchCloudSubmission([item], { submissionName: "  frost helper " })?.id).toBe("sub-42");
});

test("normalizeCredits preserves grouped roles and deduplicates entries", () => {
  const groups = normalizeCredits([
    {
      groupName: "Key Authors",
      authors: [
        { name: "Alice", role: "Mapper", url: "https://example.com/a" },
        { name: "Alice", role: "Mapper", url: "" },
        { name: "Bob", role: "Music", url: "" },
      ],
    },
    {
      groupName: "Empty",
      authors: [{ name: "   ", role: "", url: "" }],
    },
  ]);

  expect(groups.length).toBe(1);
  expect(groups[0].groupName).toBe("Key Authors");
  expect(groups[0].authors.map((a) => `${a.name}:${a.role}`)).toEqual(["Alice:Mapper", "Bob:Music"]);
});

test("normalizeCredits falls back to flat author names", () => {
  const groups = normalizeCredits([], ["Alice", "bob", "alice"], "Credits");
  expect(groups.length).toBe(1);
  expect(groups[0].authors.map((a) => a.name)).toEqual(["Alice", "bob"]);
});

test("resolveExternalLinks orders preferred source first", () => {
  const links = {
    submissionId: "abc",
    gameBananaUrl: "https://gamebanana.com/mods/1",
  };
  expect(resolveExternalLinks(links, "wegfan").map((l) => l.source)).toEqual(["wegfan", "gamebanana"]);
  expect(resolveExternalLinks(links, "gamebanana").map((l) => l.source)).toEqual(["gamebanana", "wegfan"]);
});

test("format helpers handle edge cases cleanly", () => {
  expect(formatCompactNumber(999)).toBe("999");
  expect(formatCompactNumber(1500)).toBe("1.5k");
  expect(formatCompactNumber(2000)).toBe("2k");
  expect(formatCompactNumber(1_250_000)).toBe("1.3m");
  expect(formatDetailSize(0)).toBe("--");
  expect(formatDetailSize(1536)).toBe("1.50 KB");
  expect(formatDetailDate(0)).toBe(null);
  expect(formatDetailDate("invalid")).toBe(null);
  expect(formatDetailDate("2025-03-09T12:30:00Z")).toBe("2025-03-09");
  expect(formatEverestVersionLabel("")).toBe(null);
  expect(formatEverestVersionLabel("5577")).toBe("1.5577.0");
  expect(formatEverestVersionLabel("v1.5577.0")).toBe("1.5577.0");
});

const makeNode = (
  name: string,
  overrides: Partial<ManageNode> = {},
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
  ...overrides,
});

test("resolveManageDependencyRow treats Everest and EverestCore as loader dependencies, never downloadable mods", () => {
  const everestSatisfied = resolveManageDependencyRow(
    { name: "Everest", version: "1.0.0", optional: false },
    {},
    "5577",
  );
  expect(everestSatisfied).toEqual({
    kind: "everest",
    state: "healthy",
    currentVersion: "1.5577.0",
    isOutdated: false,
    coveredBy: null,
    navigateModName: null,
    canOpenEverestPage: true,
    canDownload: false,
    canEnable: false,
  });

  const everestCoreSatisfied = resolveManageDependencyRow(
    { name: "EverestCore", version: "1.5000.0", optional: false },
    {},
    "1.5577.0-ultra",
  );
  expect(everestCoreSatisfied.kind).toBe("everest");
  expect(everestCoreSatisfied.state).toBe("healthy");
  expect(everestCoreSatisfied.currentVersion).toBe("1.5577.0");
  expect(everestCoreSatisfied.canDownload).toBe(false);

  const everestOutdated = resolveManageDependencyRow(
    { name: "Everest", version: "1.6696.0", optional: false },
    {},
    "5577",
  );
  expect(everestOutdated).toEqual({
    kind: "everest",
    state: "version",
    currentVersion: "1.5577.0",
    isOutdated: true,
    coveredBy: null,
    navigateModName: null,
    canOpenEverestPage: true,
    canDownload: false,
    canEnable: false,
  });

  const everestMissing = resolveManageDependencyRow(
    { name: "Everest", version: "1.0.0", optional: false },
    {},
    "",
  );
  expect(everestMissing.kind).toBe("everest");
  expect(everestMissing.state).toBe("missing");
  expect(everestMissing.canDownload).toBe(false);
  expect(everestMissing.canOpenEverestPage).toBe(true);

  const everestOptionalMissing = resolveManageDependencyRow(
    { name: "EverestCore", version: "1.5000.0", optional: true },
    {},
    "",
  );
  expect(everestOptionalMissing.state).toBe("optional-missing");
  expect(everestOptionalMissing.canDownload).toBe(false);
});

test("resolveManageDependencyRow treats Celeste as a built-in dependency", () => {
  expect(resolveManageDependencyRow(
      { name: "Celeste", version: "1.4.0.0", optional: false },
      {},
      "5577",
    )).toEqual({
      kind: "builtin",
      state: "healthy",
      currentVersion: null,
      isOutdated: false,
      coveredBy: null,
      navigateModName: null,
      canOpenEverestPage: false,
      canDownload: false,
      canEnable: false,
    });
});

test("resolveManageDependencyRow checks mod installation, enablement, version, and alternatives", () => {
  const nodes = {
    FrostHelper: makeNode("FrostHelper", { version: "1.60.0", enabled: true }),
    OldHelper: makeNode("OldHelper", { version: "1.0.0", enabled: true }),
    DisabledHelper: makeNode("DisabledHelper", {
      version: "0.9.0",
      enabled: false,
    }),
    MiaoNet: makeNode("MiaoNet", { version: "1.0.0", enabled: true }),
  };

  expect(resolveManageDependencyRow(
      { name: "FrostHelper", version: "1.50.0", optional: false },
      nodes,
      "5577",
    )).toEqual({
      kind: "mod",
      state: "healthy",
      currentVersion: "v1.60.0",
      isOutdated: false,
      coveredBy: null,
      navigateModName: "FrostHelper",
      canOpenEverestPage: false,
      canDownload: false,
      canEnable: false,
    });

  const outdated = resolveManageDependencyRow(
    { name: "OldHelper", version: "1.2.0", optional: false },
    nodes,
    "5577",
  );
  expect(outdated.state).toBe("version");
  expect(outdated.isOutdated).toBe(true);
  expect(outdated.currentVersion).toBe("v1.0.0");
  expect(outdated.navigateModName).toBe("OldHelper");

  const disabledOutdated = resolveManageDependencyRow(
    { name: "DisabledHelper", version: "1.0.0", optional: false },
    nodes,
    "5577",
  );
  expect(disabledOutdated.state).toBe("disabled");
  expect(disabledOutdated.isOutdated).toBe(true);
  expect(disabledOutdated.canEnable).toBe(true);

  const covered = resolveManageDependencyRow(
    { name: "CelesteNet.Client", version: "2.0.0", optional: false },
    nodes,
    "5577",
  );
  expect(covered).toEqual({
    kind: "mod",
    state: "healthy",
    currentVersion: null,
    isOutdated: false,
    coveredBy: "MiaoNet",
    navigateModName: "MiaoNet",
    canOpenEverestPage: false,
    canDownload: false,
    canEnable: false,
  });

  const missingReq = resolveManageDependencyRow(
    { name: "MissingHelper", version: "1.0.0", optional: false },
    nodes,
    "5577",
  );
  expect(missingReq.state).toBe("missing");
  expect(missingReq.canDownload).toBe(true);

  const missingOpt = resolveManageDependencyRow(
    { name: "OptionalHelper", version: "1.0.0", optional: true },
    nodes,
    "5577",
  );
  expect(missingOpt.state).toBe("optional-missing");
  expect(missingOpt.canDownload).toBe(true);
});
