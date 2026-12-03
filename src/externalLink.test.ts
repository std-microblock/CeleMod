import { expect, test } from "vitest";
import { externalLinkUrl } from "./externalLink";

test("keeps absolute HTTP(S) links", () => {
  expect(externalLinkUrl("https://example.com/a?b=1#c")).toBe("https://example.com/a?b=1#c");
  expect(externalLinkUrl("HTTP://example.com")).toBe("http://example.com/");
  expect(externalLinkUrl("  https://example.com  ")).toBe("https://example.com/");
});

test("resolves scheme-relative links to HTTPS", () => {
  // GameBanana stores the Celeste Ranked discord link this way and rendering
  // it as-is made the OS treat it as a file path.
  expect(externalLinkUrl("//discord.gg/saQmArFG3f")).toBe("https://discord.gg/saQmArFG3f");
  expect(externalLinkUrl("//example.com/x?y=1")).toBe("https://example.com/x?y=1");
});

test("refuses anything that is not an absolute HTTP(S) URL", () => {
  for (const url of [
    "",
    "   ",
    "#heading",
    "/settings",
    "./local.png",
    "../up",
    "discord.gg/saQmArFG3f",
    "mailto:a@example.com",
    "celemod://install",
    "file:///C:/Windows/test.exe",
    "javascript:alert(1)",
    "https://",
    "//",
  ]) {
    expect(externalLinkUrl(url), url).toBe(undefined);
  }
});
