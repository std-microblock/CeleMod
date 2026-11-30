import { expect, test } from "vitest";
import { executeProfileImport, type ProfileImportPlan } from "./profileInstall";

const emptyProgress = () => undefined;

const plan = (
  overrides: Partial<ProfileImportPlan> = {},
): ProfileImportPlan => ({
  profiles: [],
  requestedMods: [],
  missingMods: [],
  unresolvedMods: [],
  downloads: [],
  ...overrides,
});

test("does not commit a profile when resolution failed", async () => {
  await expect(executeProfileImport(
      "unused",
      plan({ unresolvedMods: ["Missing.Mod"] }),
      emptyProgress,
    )).rejects.toThrow(/Missing\.Mod/);
});

test("empty confirmed profile reaches commit without downloading", async () => {
  await expect(executeProfileImport("unused", plan(), emptyProgress)).rejects.toThrow(/game path not set/);
});
