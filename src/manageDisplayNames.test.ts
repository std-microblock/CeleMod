import { expect, test } from "vitest";
import {
  resolveManageDisplayNames,
  selectVisibleRootNames,
  type ManageNode,
} from "./stores/manage";

test("uses a custom remark as the primary name", () => {
  expect(resolveManageDisplayNames(
      "Internal.Mod",
      "Friendly Name",
      "Submission Name",
      true,
    )).toEqual({ primaryName: "Friendly Name", secondaryName: "Internal.Mod" });
});

test("uses a different GameBanana submission name when automatic remarks are enabled", () => {
  expect(resolveManageDisplayNames("Internal.Mod", "", "Submission Name", true)).toEqual({ primaryName: "Submission Name", secondaryName: "Internal.Mod" });
});

test("keeps the Mod name primary when automatic remarks are disabled", () => {
  expect(resolveManageDisplayNames(
      "Internal.Mod",
      undefined,
      "Submission Name",
      false,
    )).toEqual({ primaryName: "Internal.Mod", secondaryName: null });
});

test("does not repeat an identical GameBanana submission name", () => {
  expect(resolveManageDisplayNames("Internal.Mod", undefined, "Internal.Mod", true)).toEqual({ primaryName: "Internal.Mod", secondaryName: null });
});

test("sorts the management list by the displayed primary name", () => {
  const node = (name: string): ManageNode => ({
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
  });
  const nodes = {
    Zulu: node("Zulu"),
    Alpha: node("Alpha"),
  };

  expect(selectVisibleRootNames({
      nodes,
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
      displayNames: {
        Zulu: { primaryName: "Aardvark", secondaryName: "Zulu" },
        Alpha: { primaryName: "Yankee", secondaryName: "Alpha" },
      },
    })).toEqual(["Zulu", "Alpha"]);
});

test("filters management mods by their internal name", () => {
  const node = (name: string): ManageNode => ({
    name,
    id: name,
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
  });

  expect(selectVisibleRootNames({
      nodes: {
        "Everest.Core": node("Everest.Core"),
        CelesteNet: node("CelesteNet"),
      },
      filters: {
        query: "everest.core",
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
    })).toEqual(["Everest.Core"]);
});
