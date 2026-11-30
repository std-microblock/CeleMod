import { expect, test } from "vitest";
import { pickDownloadFiles } from "./downloadFiles";
import type { File as SubmissionFile } from "./api/wegfan";

const file = (overrides: Partial<SubmissionFile> = {}): SubmissionFile =>
  ({
    id: "1",
    createTime: new Date(0),
    updateTime: new Date(0),
    deleteTime: null,
    url: "https://celeste.weg.fan/api/v2/download/files/1",
    description: "v1.0.0",
    downloads: 0,
    size: 1024,
    gameBananaId: 100,
    mods: [],
    ...overrides,
  }) as SubmissionFile;

const mod = (id: string, name: string, version = "1.0.0") => ({
  id,
  name,
  version,
  createTime: new Date(0),
  updateTime: new Date(0),
  deleteTime: null,
  xxHash: [],
});

test("keeps the newest file of every Mod and marks the matching one primary", () => {
  const entries = pickDownloadFiles({
    name: "CelesteNet",
    gameBananaId: 53695,
    files: [
      file({ gameBananaId: 3, mods: [mod("m1", "CelesteNet", "1.2.0")] }),
      file({ gameBananaId: 2, mods: [mod("m1", "CelesteNet", "1.1.0")] }),
      file({ gameBananaId: 1, mods: [mod("m2", "CelesteNet.GH")] }),
    ],
  });

  expect(entries.map((entry) => entry.id)).toEqual(["3", "1"]);
  expect(entries[0].isPrimary).toBe(true);
  expect(entries[1].isPrimary).toBe(false);
  expect(entries[0].name).toBe("CelesteNet");
});

test("still offers the files when the mirror reports no Mods for them", () => {
  const entries = pickDownloadFiles({
    name: "Darkmoon Ruins",
    gameBananaId: 393245,
    files: [
      file({ gameBananaId: 1059878, description: "", mods: [] }),
      file({ gameBananaId: 1000000, description: "v0.9", mods: [] }),
      file({ gameBananaId: 999999, description: "v0.8", mods: undefined }),
    ],
  });

  // Nothing links the files to a Mod, so no file may be dropped and the first
  // one (the newest the mirror lists) is the primary download.
  expect(entries.map((entry) => entry.id)).toEqual(["1059878", "1000000", "999999"]);
  expect(entries[0].isPrimary).toBe(true);
  expect(entries.map((entry) => entry.name)).toEqual(["Darkmoon Ruins", "v0.9", "v0.8"]);
  expect(entries[0].mods).toEqual([]);
});

test("hands the mirror URL to the downloader for WEGFan-only submissions", () => {
  const entries = pickDownloadFiles({
    name: "Chinese Translation",
    gameBananaId: null,
    files: [
      file({
        url: "https://celeste.weg.fan/api/v2/download/files/188553683618142080",
        gameBananaId: null as unknown as number,
        mods: [mod("m1", "CelesteV1410SimplifiedChineseTranslation")],
      }),
    ],
  });

  expect(entries.length).toBe(1);
  expect(entries[0].id).toBe("-1");
  expect(entries[0].url).toBe("https://celeste.weg.fan/api/v2/download/files/188553683618142080");
  expect(entries[0].name).toBe("CelesteV1410SimplifiedChineseTranslation");
  expect(entries[0].isPrimary).toBe(true);
});

test("offers nothing when the submission has no file at all", () => {
  expect(pickDownloadFiles({ name: "Empty", gameBananaId: 1234, files: [] })).toEqual([]);
  expect(pickDownloadFiles({ name: "Empty", gameBananaId: null, files: [] })).toEqual([]);
});
