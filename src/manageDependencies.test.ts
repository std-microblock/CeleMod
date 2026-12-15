import { expect, test } from "vitest";
import {
  collectOrphanDependencyNames,
  collectDuplicateFixTargets,
  getDependencyHealth,
  profileDisabledFilesAfterSwitch,
  collectSwitchNames,
  normalizeManageDependencies,
  selectVisibleRootNames,
  type ManageNode,
} from "./stores/manage";

const node = (name: string, options: Partial<ManageNode> = {}): ManageNode => ({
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

test("deduplicates dependency declarations by Mod name", () => {
  expect(normalizeManageDependencies([
      { name: "CollabLobbyUI", version: "1.0.0", optional: true },
      { name: "CollabLobbyUI", version: "1.0.9", optional: false },
      { name: "CollabLobbyUI", version: "1.0.5", optional: true },
    ])).toEqual([{ name: "CollabLobbyUI", version: "1.0.9", optional: false }]);
});

test("disables an unclassified orphan dependency", () => {
  const nodes = {
    Root: node("Root", {
      dependencies: [
        { name: "UnclassifiedDependency", version: "1.0.0", optional: false },
      ],
    }),
    UnclassifiedDependency: node("UnclassifiedDependency", {
      dependedBy: ["Root"],
    }),
  };

  expect(collectSwitchNames({
      names: ["Root"],
      enabled: false,
      nodes,
      includeDependencies: true,
      includeOptional: false,
      autoDisableTypes: [],
    })).toEqual(["Root", "UnclassifiedDependency"]);
});

test("keeps a categorized dependency excluded by the orphan type setting", () => {
  const nodes = {
    Root: node("Root", {
      dependencies: [
        { name: "SkinDependency", version: "1.0.0", optional: false },
      ],
    }),
    SkinDependency: node("SkinDependency", {
      dependedBy: ["Root"],
      meta: {
        category: "Skins",
        subCategory: null,
        submitter: "",
        submissionName: "",
        pageUrl: null,
        downloads: 0,
        catalogSize: 0,
        updatedAt: "",
        gameBananaId: null,
      },
    }),
  };

  expect(collectSwitchNames({
      names: ["Root"],
      enabled: false,
      nodes,
      includeDependencies: true,
      includeOptional: false,
      autoDisableTypes: [],
    })).toEqual(["Root"]);
});
test("does not treat optional dependencies as orphan deletion candidates", () => {
  const nodes = {
    Root: node("Root", {
      dependencies: [
        { name: "OptionalMod", version: "1.0.0", optional: true },
        { name: "RequiredMod", version: "1.0.0", optional: false },
      ],
    }),
    OptionalMod: node("OptionalMod"),
    RequiredMod: node("RequiredMod", { dependedBy: ["Root"] }),
  };

  expect(collectOrphanDependencyNames({ name: "Root", nodes })).toEqual([
    "RequiredMod",
  ]);
});

test("collects transitive required orphan dependencies", () => {
  const nodes = {
    Root: node("Root", {
      dependencies: [
        { name: "RequiredMod", version: "1.0.0", optional: false },
      ],
    }),
    RequiredMod: node("RequiredMod", {
      dependencies: [{ name: "NestedMod", version: "1.0.0", optional: false }],
      dependedBy: ["Root"],
    }),
    NestedMod: node("NestedMod", { dependedBy: ["RequiredMod"] }),
  };

  expect(collectOrphanDependencyNames({ name: "Root", nodes })).toEqual([
    "RequiredMod",
    "NestedMod",
  ]);
});

test("shows only Mods with duplicate installed files", () => {
  const nodes = {
    Duplicate: node("Duplicate", {
      duplicateFiles: [
        {
          file: "Duplicate.zip",
          version: "1.0.0",
          size: 1,
          modifiedAt: 1,
          isDirectory: false,
          enabled: true,
        },
        {
          file: "Duplicate-old.zip",
          version: "0.9.0",
          size: 1,
          modifiedAt: 0,
          isDirectory: false,
          enabled: true,
        },
      ],
    }),
    Single: node("Single"),
  };

  expect(selectVisibleRootNames({
      nodes,
      filters: {
        query: "",
        enabled: "all",
        health: "all",
        types: [],
        updateOnly: false,
        duplicateOnly: true,
        showHiddenTypes: false,
      },
      rootOnly: false,
      includeOptional: false,
      hiddenTypes: [],
      updateNames: new Set(),
    })).toEqual(["Duplicate"]);
});

test("disables every enabled duplicate file but the kept one", () => {
  const nodes = {
    Duplicate: node("Duplicate", {
      duplicateFiles: [
        {
          file: "Duplicate.zip",
          version: "1.0.0",
          size: 1,
          modifiedAt: 1,
          isDirectory: false,
          enabled: true,
        },
        {
          file: "Duplicate-old.zip",
          version: "0.9.0",
          size: 1,
          modifiedAt: 0,
          isDirectory: false,
          enabled: true,
        },
      ],
    }),
  };

  expect(collectDuplicateFixTargets(nodes)).toEqual([
    {
      name: "Duplicate",
      keepFile: "Duplicate.zip",
      disabledFiles: ["Duplicate-old.zip"],
    },
  ]);
});

test("enables one file again when every duplicate file is disabled", () => {
  const nodes = {
    Duplicate: node("Duplicate", {
      enabled: false,
      duplicateFiles: [
        {
          file: "Duplicate.zip",
          version: "1.0.0",
          size: 1,
          modifiedAt: 1,
          isDirectory: false,
          enabled: false,
        },
        {
          file: "Duplicate-old.zip",
          version: "0.9.0",
          size: 1,
          modifiedAt: 0,
          isDirectory: false,
          enabled: false,
        },
      ],
    }),
  };

  expect(collectDuplicateFixTargets(nodes)).toEqual([
    {
      name: "Duplicate",
      keepFile: "Duplicate.zip",
      disabledFiles: ["Duplicate-old.zip"],
    },
  ]);
});

test("leaves resolved and disabled duplicate Mods untouched", () => {
  const nodes = {
    Resolved: node("Resolved", {
      duplicateFiles: [
        {
          file: "Resolved.zip",
          version: "1.0.0",
          size: 1,
          modifiedAt: 1,
          isDirectory: false,
          enabled: true,
        },
        {
          file: "Resolved-old.zip",
          version: "0.9.0",
          size: 1,
          modifiedAt: 0,
          isDirectory: false,
          enabled: false,
        },
      ],
    }),
    DisabledByName: node("DisabledByName", {
      enabled: false,
      enabledByName: false,
      duplicateFiles: [
        {
          file: "DisabledByName.zip",
          version: "1.0.0",
          size: 1,
          modifiedAt: 1,
          isDirectory: false,
          enabled: false,
        },
        {
          file: "DisabledByName-old.zip",
          version: "0.9.0",
          size: 1,
          modifiedAt: 0,
          isDirectory: false,
          enabled: false,
        },
      ],
    }),
  };

  expect(collectDuplicateFixTargets(nodes)).toEqual([]);
});

const modFile = (file: string) => ({
  file,
  version: "1.0.0",
  size: 0,
  modifiedAt: 0,
  isDirectory: false,
  enabled: false,
});

test("profile toggle clears the only remaining file's stale exclusion", () => {
  const nodes = {
    Remaining: node("Remaining", {
      enabled: false,
      duplicateFiles: [modFile("Remaining.zip")],
    }),
  };
  expect(profileDisabledFilesAfterSwitch(
      nodes,
      ["Remaining"],
      ["REMAINING.ZIP", "Other.zip"],
      true,
    )).toEqual(["Other.zip"]);
});

test("profile toggle retains duplicate selection and unrelated exclusions", () => {
  const nodes = {
    Duplicate: node("Duplicate", {
      duplicateFiles: [modFile("New.zip"), modFile("Old.zip")],
    }),
  };
  for (const enabled of [false, true]) {
    expect(profileDisabledFilesAfterSwitch(
        nodes,
        ["Duplicate"],
        ["New.zip", "Other.zip"],
        enabled,
      )).toEqual(["New.zip", "Other.zip"]);
  }
});

test("disabling a remaining file does not discard its exclusion", () => {
  const nodes = {
    Remaining: node("Remaining", {
      duplicateFiles: [modFile("Remaining.zip")],
    }),
  };
  expect(profileDisabledFilesAfterSwitch(
      nodes,
      ["Remaining"],
      ["Remaining.zip"],
      false,
    )).toEqual(["Remaining.zip"]);
});

test("flags an enabled Mod whose Everest dependency is newer than installed Everest", () => {
  const nodes = {
    NewMap: node("NewMap", {
      dependencies: [{ name: "Everest", version: "1.6696.0", optional: false }],
    }),
  };

  const health = getDependencyHealth("NewMap", nodes, false, "5577");
  expect(health.status).toBe("version");
  expect(health.messages.length).toBe(1);
  expect(health.messages[0]).toMatch(/Everest 1\.5577\.0 < 1\.6696\.0/);
});

test("treats an enabled Mod as healthy when installed Everest satisfies EverestCore", () => {
  const nodes = {
    CoreMod: node("CoreMod", {
      dependencies: [
        { name: "EverestCore", version: "1.5000.0", optional: false },
      ],
    }),
  };

  expect(getDependencyHealth("CoreMod", nodes, false, "6696")).toEqual({
    status: "healthy",
    messages: [],
  });
});

test("keeps Everest dependency healthy when currentEverestVersion is omitted or empty", () => {
  const nodes = {
    NewMap: node("NewMap", {
      dependencies: [{ name: "Everest", version: "1.6696.0", optional: false }],
    }),
  };

  expect(getDependencyHealth("NewMap", nodes, false)).toEqual({
    status: "healthy",
    messages: [],
  });
  expect(getDependencyHealth("NewMap", nodes, false, "")).toEqual({
    status: "healthy",
    messages: [],
  });
});

test("health=issues filter catches Mods blocked by an outdated Everest version", () => {
  const nodes = {
    NeedsNewEverest: node("NeedsNewEverest", {
      dependencies: [{ name: "Everest", version: "1.6696.0", optional: false }],
    }),
    CompatibleMod: node("CompatibleMod", {
      dependencies: [
        { name: "EverestCore", version: "1.5000.0", optional: false },
      ],
    }),
  };

  expect(selectVisibleRootNames({
      nodes,
      filters: {
        query: "",
        enabled: "all",
        health: "issues",
        types: [],
        updateOnly: false,
        duplicateOnly: false,
        showHiddenTypes: false,
      },
      rootOnly: false,
      includeOptional: false,
      hiddenTypes: [],
      updateNames: new Set(),
      currentEverestVersion: "5577",
    })).toEqual(["NeedsNewEverest"]);
});

/**
 * A shared helper layer makes the same Mod reachable through many dependency
 * paths.  Walking all of them grows with the number of paths, so the counts
 * below are read through a proxy: a Mod list that walks each Mod once stays
 * linear, one that walks every path does not finish.
 */
const pathHeavyMods = (libs: number, fanOut: number) => {
  const nodes: Record<string, ManageNode> = {};
  for (let index = 0; index < libs; index += 1) {
    const dependencies: ManageNode["dependencies"] = [];
    for (let step = 1; step <= fanOut; step += 1) {
      if (index + step >= libs) break;
      dependencies.push({
        name: `Lib.${index + step}`,
        version: "1.0.0",
        optional: false,
      });
    }
    nodes[`Lib.${index}`] = node(`Lib.${index}`, { dependencies });
  }
  for (let index = 0; index < 20; index += 1) {
    nodes[`Mod.${index}`] = node(`Mod.${index}`, {
      dependencies: [
        { name: "Lib.0", version: "1.0.0", optional: false },
        { name: `Lib.${index % libs}`, version: "1.0.0", optional: false },
      ],
    });
  }
  return nodes;
};

const countingNodes = (nodes: Record<string, ManageNode>) => {
  const state = { reads: 0 };
  const counted = new Proxy(nodes, {
    get(target, property, receiver) {
      if (typeof property === "string") state.reads += 1;
      return Reflect.get(target, property, receiver);
    },
  });
  return { counted, state };
};

test("inspects each dependency once when many paths reach it", () => {
  const { counted, state } = countingNodes(pathHeavyMods(40, 3));

  expect(getDependencyHealth("Lib.0", counted, false)).toEqual({
    status: "healthy",
    messages: [],
  });
  expect(state.reads < 500, `expected a linear walk, read Mods ${state.reads} times`).toBeTruthy();
});

test("does not walk dependencies when the health filter is off", () => {
  const { counted, state } = countingNodes(pathHeavyMods(40, 3));

  const visible = selectVisibleRootNames({
    nodes: counted,
    filters: {
      query: "",
      enabled: "all",
      health: "all",
      types: [],
      updateOnly: false,
      duplicateOnly: false,
      showHiddenTypes: false,
    },
    rootOnly: false,
    includeOptional: false,
    hiddenTypes: [],
    updateNames: new Set(),
  });
  expect(visible.length).toBe(60);
  expect(state.reads < 2000, `expected one read per Mod, read Mods ${state.reads} times`).toBeTruthy();
});
