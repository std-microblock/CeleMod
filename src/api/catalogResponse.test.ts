import { expect, test } from "vitest";
import { parseCatalogResponse } from "./catalogResponse";

test("a normal catalog response yields its Mods", () => {
  const mods = parseCatalogResponse<{ name: string }>(
    '{"data":[{"name":"SpeedrunTool"}],"code":200,"message":"OK"}',
  );
  expect(mods).toEqual([{ name: "SpeedrunTool" }]);
});

test("an empty catalog is still a valid answer", () => {
  expect(parseCatalogResponse('{"data":[],"code":200,"message":"OK"}')).toEqual([]);
});

/**
 * A mirror that renames or drops `data` used to look like an empty catalog:
 * no Mods, no error, nothing in the log.
 */
test("a response without a Mod list is an error instead of an empty catalog", () => {
  expect(() => parseCatalogResponse('{"mods":[],"code":200,"message":"OK"}')).toThrow(/no Mod list/);
  expect(() => parseCatalogResponse('{"data":null,"code":200,"message":"OK"}')).toThrow(/no Mod list/);
});

test("a failed catalog request keeps its reason", () => {
  expect(() =>
      parseCatalogResponse('{"data":null,"code":404,"message":"接口未找到"}')).toThrow(/code 404/);
  expect(() => parseCatalogResponse('{"data":[],"code":500,"message":"boom"}')).toThrow(/code 500.*boom/);
});

test("a non-JSON body is an error", () => {
  expect(() => parseCatalogResponse("<html>502</html>")).toThrow(/not valid JSON/);
});
