import { expect, test } from "vitest";
import { fileURLToPath } from "node:url";
import * as sass from "sass";

const css = sass
  .compile(fileURLToPath(new URL("../src/index.scss", import.meta.url)), {
    logger: sass.Logger.silent,
  })
  .css.replace(/\/\*[\s\S]*?\*\//g, "");

const declarationsFor = (selector: string) => {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = css.match(new RegExp(`^${escaped}\\s*\\{([^}]+)\\}`, "m"));
  expect(match, `compiled CSS must include ${selector}`).toBeTruthy();
  const declarations: Record<string, string> = {};
  for (const line of match[1].split(";")) {
    const colon = line.indexOf(":");
    if (colon === -1) continue;
    const property = line.slice(0, colon).trim();
    const value = line.slice(colon + 1).trim();
    if (property && value) declarations[property] = value;
  }
  return declarations;
};

const pxValue = (value) => {
  const match = /^(-?\d+(?:\.\d+)?)px$/.exec(value ?? "");
  expect(match, `expected a px value, got ${JSON.stringify(value)}`).toBeTruthy();
  return Number(match[1]);
};

// `overflow-y: auto` forces `overflow-x: visible` to compute to `auto`, which
// clips button shadows at the scroll container's padding box. Expanding the
// scroll container into its surrounding gutter with matching negative margin
// and padding keeps `.navBtn.selected` shadows unclipped without shifting layout.
test("vanilla sidebar-scroll reserves bleed room around selected button shadows", () => {
  const scroll = declarationsFor(".sidebar-scroll");
  expect(scroll["overflow-y"]).toBe("auto");
  expect(scroll["overflow-x"]).not.toBe("visible");
  expect(scroll["box-sizing"]).toBe("border-box");

  expect(pxValue(scroll["--sidebar-bleed-x"]) >= 12, "horizontal bleed must fit the 10px blur shadow").toBeTruthy();
  expect(pxValue(scroll["--sidebar-bleed-top"]) >= 12, "top bleed must fit the upper shadow of the first nav button").toBeTruthy();
  expect(pxValue(scroll["--sidebar-bleed-bottom"]) >= 6, "bottom bleed must fit the lower shadow of the last scrollable button").toBeTruthy();
  expect(scroll.margin).toMatch(/calc\(-1 \* var\(--sidebar-bleed-top\)\)/);
  expect(scroll.margin).toMatch(/calc\(-1 \* var\(--sidebar-bleed-x\)\)/);
  expect(scroll.padding).toMatch(/var\(--sidebar-bleed-top\)/);
  expect(scroll.padding).toMatch(/var\(--sidebar-bleed-x\)/);

  const fadeTop = declarationsFor(".sidebar-scroll.fade-top");
  expect(fadeTop["mask-image"]).toMatch(/transparent var\(--sidebar-bleed-top\)/);

  const fadeBottom = declarationsFor(".sidebar-scroll.fade-bottom");
  expect(fadeBottom["mask-image"]).toMatch(/transparent calc\(100% - var\(--sidebar-bleed-bottom\)\)/);
});

test("fluent and material-you themes configure sidebar-scroll bleed to match their rails", () => {
  const fluent = declarationsFor("html[data-theme=fluent] .sidebar-scroll");
  expect(pxValue(fluent["--sidebar-bleed-x"]) >= 8, "fluent needs horizontal bleed for the active indicator bar glow").toBeTruthy();
  expect(fluent.width).toMatch(/calc\(100% \+ var\(--sidebar-bleed-x\) \* 2\)/);

  const material = declarationsFor(
    "html[data-theme=material-you] .sidebar-scroll",
  );
  expect(pxValue(material["--sidebar-bleed-x"])).toBe(0);
  expect(material.width).toBe("100%");
});

test("chrome above and below sidebar-scroll stays above its bleed margins", () => {
  for (const selector of [
    ".window-titlebar",
    ".macos-titlebar",
    ".sidebar-footer",
  ]) {
    const decl = declarationsFor(selector);
    expect(decl.position, `${selector} must be positioned`).toBe("relative");
    expect(Number(decl["z-index"]) >= 1, `${selector} must layer above .sidebar-scroll`).toBeTruthy();
  }
});
