import { expect, test } from "vitest";
import { parseCeleModDeepLink } from "./deepLinkParser";

test("parses Mod name and numeric file id", () => {
  expect(parseCeleModDeepLink("celemod://install_mod/FrostHelper")).toEqual({
    type: "install_mod",
    value: "FrostHelper",
  });
  expect(parseCeleModDeepLink("celemod://install_mod/12345")).toEqual({
    type: "install_mod",
    value: "12345",
  });
});

test("decodes inline profile JSON", () => {
  const profile = {
    format: "celemod-profile",
    version: 2,
    name: "联机",
    enabled_mods: ["CelesteNet.Client"],
  };
  expect(parseCeleModDeepLink(
      `celemod://add_profile/${encodeURIComponent(JSON.stringify(profile))}`,
    )).toEqual({ type: "add_profile", value: JSON.stringify(profile) });
});

test("accepts literal JSON and rejects malformed links", () => {
  expect(parseCeleModDeepLink(
      'celemod://add_profile/{"name":"Test","enabled_mods":[]}',
    ).type).toBe("add_profile");
  expect(() => parseCeleModDeepLink("https://install_mod/Test")).toThrow();
  expect(() => parseCeleModDeepLink("celemod://add_profile/{")).toThrow();
});
