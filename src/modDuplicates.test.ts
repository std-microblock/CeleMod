import { expect, test } from "vitest";
import {
  selectDuplicateKeep,
  toggleDuplicateDelete,
  type DuplicateSelection,
} from "./modDuplicates";

const files = ["VanderWind", "VanderWind.zip"];

test("marking a file for deletion adds it to the selection", () => {
  const selection: DuplicateSelection = {
    keepFile: "VanderWind",
    deleteFiles: [],
  };
  expect(toggleDuplicateDelete(selection, files, "VanderWind.zip")).toEqual({
    keepFile: "VanderWind",
    deleteFiles: ["VanderWind.zip"],
  });
});

test("marking the kept file for deletion moves keep to another file", () => {
  const selection: DuplicateSelection = {
    keepFile: "VanderWind",
    deleteFiles: [],
  };
  expect(toggleDuplicateDelete(selection, files, "VanderWind")).toEqual({
    keepFile: "VanderWind.zip",
    deleteFiles: ["VanderWind"],
  });
});

test("unmarking a file leaves the kept file alone", () => {
  const selection: DuplicateSelection = {
    keepFile: "VanderWind.zip",
    deleteFiles: ["VanderWind", "VanderWind.zip"],
  };
  expect(toggleDuplicateDelete(selection, files, "VanderWind.zip")).toEqual({
    keepFile: "VanderWind.zip",
    deleteFiles: ["VanderWind"],
  });
});

test("marking every file for deletion clears the kept file", () => {
  const selection: DuplicateSelection = {
    keepFile: "VanderWind",
    deleteFiles: ["VanderWind.zip"],
  };
  expect(toggleDuplicateDelete(selection, files, "VanderWind")).toEqual({
    keepFile: "",
    deleteFiles: ["VanderWind.zip", "VanderWind"],
  });
});

test("unmarking a file after every file was marked keeps it again", () => {
  const selection: DuplicateSelection = {
    keepFile: "",
    deleteFiles: ["VanderWind", "VanderWind.zip"],
  };
  expect(toggleDuplicateDelete(selection, files, "VanderWind.zip")).toEqual({
    keepFile: "VanderWind.zip",
    deleteFiles: ["VanderWind"],
  });
});

test("choosing a file to keep takes the deletion mark off it", () => {
  const selection: DuplicateSelection = {
    keepFile: "VanderWind",
    deleteFiles: ["VanderWind.zip"],
  };
  expect(selectDuplicateKeep(selection, "VanderWind.zip")).toEqual({
    keepFile: "VanderWind.zip",
    deleteFiles: [],
  });
});

test("choosing the kept file again keeps the other marks", () => {
  const selection: DuplicateSelection = {
    keepFile: "VanderWind.zip",
    deleteFiles: ["VanderWind"],
  };
  expect(selectDuplicateKeep(selection, "VanderWind.zip")).toEqual(selection);
});
