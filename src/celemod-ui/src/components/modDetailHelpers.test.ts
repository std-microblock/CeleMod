import assert from "node:assert/strict";
import test from "node:test";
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
  assert.equal(matched?.id, "wegfan-only-99");
});

test("matchCloudSubmission falls back to gameBananaId then exact name", () => {
  const item = makeContent({
    id: "sub-42",
    name: "Frost Helper",
    gameBananaId: 53687,
  });
  assert.equal(
    matchCloudSubmission([item], {
      submissionId: "old-id",
      gameBananaId: 53687,
    })?.id,
    "sub-42",
  );
  assert.equal(
    matchCloudSubmission([item], { submissionName: "  frost helper " })?.id,
    "sub-42",
  );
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

  assert.equal(groups.length, 1);
  assert.equal(groups[0].groupName, "Key Authors");
  assert.deepEqual(
    groups[0].authors.map((a) => `${a.name}:${a.role}`),
    ["Alice:Mapper", "Bob:Music"],
  );
});

test("normalizeCredits falls back to flat author names", () => {
  const groups = normalizeCredits([], ["Alice", "bob", "alice"], "Credits");
  assert.equal(groups.length, 1);
  assert.deepEqual(
    groups[0].authors.map((a) => a.name),
    ["Alice", "bob"],
  );
});

test("resolveExternalLinks orders preferred source first", () => {
  const links = {
    submissionId: "abc",
    gameBananaUrl: "https://gamebanana.com/mods/1",
  };
  assert.deepEqual(
    resolveExternalLinks(links, "wegfan").map((l) => l.source),
    ["wegfan", "gamebanana"],
  );
  assert.deepEqual(
    resolveExternalLinks(links, "gamebanana").map((l) => l.source),
    ["gamebanana", "wegfan"],
  );
});

test("format helpers handle edge cases cleanly", () => {
  assert.equal(formatCompactNumber(999), "999");
  assert.equal(formatCompactNumber(1500), "1.5k");
  assert.equal(formatCompactNumber(2000), "2k");
  assert.equal(formatCompactNumber(1_250_000), "1.3m");
  assert.equal(formatDetailSize(0), "--");
  assert.equal(formatDetailSize(1536), "1.50 KB");
  assert.equal(formatDetailDate(0), null);
  assert.equal(formatDetailDate("invalid"), null);
  assert.equal(formatDetailDate("2025-03-09T12:30:00Z"), "2025-03-09");
  assert.equal(formatEverestVersionLabel(""), null);
  assert.equal(formatEverestVersionLabel("5577"), "v5577");
  assert.equal(formatEverestVersionLabel("v1.5577.0"), "v1.5577.0");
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
  assert.deepEqual(everestSatisfied, {
    kind: "everest",
    state: "healthy",
    currentVersion: "v5577",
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
  assert.equal(everestCoreSatisfied.kind, "everest");
  assert.equal(everestCoreSatisfied.state, "healthy");
  assert.equal(everestCoreSatisfied.currentVersion, "v1.5577.0-ultra");
  assert.equal(everestCoreSatisfied.canDownload, false);

  const everestOutdated = resolveManageDependencyRow(
    { name: "Everest", version: "1.6696.0", optional: false },
    {},
    "5577",
  );
  assert.deepEqual(everestOutdated, {
    kind: "everest",
    state: "version",
    currentVersion: "v5577",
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
  assert.equal(everestMissing.kind, "everest");
  assert.equal(everestMissing.state, "missing");
  assert.equal(everestMissing.canDownload, false);
  assert.equal(everestMissing.canOpenEverestPage, true);

  const everestOptionalMissing = resolveManageDependencyRow(
    { name: "EverestCore", version: "1.5000.0", optional: true },
    {},
    "",
  );
  assert.equal(everestOptionalMissing.state, "optional-missing");
  assert.equal(everestOptionalMissing.canDownload, false);
});

test("resolveManageDependencyRow treats Celeste as a built-in dependency", () => {
  assert.deepEqual(
    resolveManageDependencyRow(
      { name: "Celeste", version: "1.4.0.0", optional: false },
      {},
      "5577",
    ),
    {
      kind: "builtin",
      state: "healthy",
      currentVersion: null,
      isOutdated: false,
      coveredBy: null,
      navigateModName: null,
      canOpenEverestPage: false,
      canDownload: false,
      canEnable: false,
    },
  );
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

  assert.deepEqual(
    resolveManageDependencyRow(
      { name: "FrostHelper", version: "1.50.0", optional: false },
      nodes,
      "5577",
    ),
    {
      kind: "mod",
      state: "healthy",
      currentVersion: "v1.60.0",
      isOutdated: false,
      coveredBy: null,
      navigateModName: "FrostHelper",
      canOpenEverestPage: false,
      canDownload: false,
      canEnable: false,
    },
  );

  const outdated = resolveManageDependencyRow(
    { name: "OldHelper", version: "1.2.0", optional: false },
    nodes,
    "5577",
  );
  assert.equal(outdated.state, "version");
  assert.equal(outdated.isOutdated, true);
  assert.equal(outdated.currentVersion, "v1.0.0");
  assert.equal(outdated.navigateModName, "OldHelper");

  const disabledOutdated = resolveManageDependencyRow(
    { name: "DisabledHelper", version: "1.0.0", optional: false },
    nodes,
    "5577",
  );
  assert.equal(disabledOutdated.state, "disabled");
  assert.equal(disabledOutdated.isOutdated, true);
  assert.equal(disabledOutdated.canEnable, true);

  const covered = resolveManageDependencyRow(
    { name: "CelesteNet.Client", version: "2.0.0", optional: false },
    nodes,
    "5577",
  );
  assert.deepEqual(covered, {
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
  assert.equal(missingReq.state, "missing");
  assert.equal(missingReq.canDownload, true);

  const missingOpt = resolveManageDependencyRow(
    { name: "OptionalHelper", version: "1.0.0", optional: true },
    nodes,
    "5577",
  );
  assert.equal(missingOpt.state, "optional-missing");
  assert.equal(missingOpt.canDownload, true);
});
