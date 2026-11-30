import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import test from "node:test";
import * as sass from "sass";

const css = sass
  .compile(fileURLToPath(new URL("../src/index.scss", import.meta.url)), {
    logger: sass.Logger.silent,
  })
  .css.replace(/\/\*[\s\S]*?\*\//g, "");

const declarationsFor = (selector) => {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = css.match(new RegExp(`^${escaped}\\s*\\{([^}]+)\\}`, "m"));
  assert.ok(match, `compiled CSS must include ${selector}`);
  const declarations = {};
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
  assert.ok(match, `expected a px value, got ${JSON.stringify(value)}`);
  return Number(match[1]);
};

// `overflow-y: auto` forces `overflow-x: visible` to compute to `auto`, which
// clips button shadows at the scroll container's padding box. Expanding the
// scroll container into its surrounding gutter with matching negative margin
// and padding keeps `.navBtn.selected` shadows unclipped without shifting layout.
test("vanilla sidebar-scroll reserves bleed room around selected button shadows", () => {
  const scroll = declarationsFor(".sidebar-scroll");
  assert.equal(scroll["overflow-y"], "auto");
  assert.notEqual(scroll["overflow-x"], "visible");
  assert.equal(scroll["box-sizing"], "border-box");

  assert.ok(
    pxValue(scroll["--sidebar-bleed-x"]) >= 12,
    "horizontal bleed must fit the 10px blur shadow",
  );
  assert.ok(
    pxValue(scroll["--sidebar-bleed-top"]) >= 12,
    "top bleed must fit the upper shadow of the first nav button",
  );
  assert.ok(
    pxValue(scroll["--sidebar-bleed-bottom"]) >= 6,
    "bottom bleed must fit the lower shadow of the last scrollable button",
  );
  assert.match(scroll.margin, /calc\(-1 \* var\(--sidebar-bleed-top\)\)/);
  assert.match(scroll.margin, /calc\(-1 \* var\(--sidebar-bleed-x\)\)/);
  assert.match(scroll.padding, /var\(--sidebar-bleed-top\)/);
  assert.match(scroll.padding, /var\(--sidebar-bleed-x\)/);

  const fadeTop = declarationsFor(".sidebar-scroll.fade-top");
  assert.match(fadeTop["mask-image"], /transparent var\(--sidebar-bleed-top\)/);

  const fadeBottom = declarationsFor(".sidebar-scroll.fade-bottom");
  assert.match(
    fadeBottom["mask-image"],
    /transparent calc\(100% - var\(--sidebar-bleed-bottom\)\)/,
  );
});

test("fluent and material-you themes configure sidebar-scroll bleed to match their rails", () => {
  const fluent = declarationsFor("html[data-theme=fluent] .sidebar-scroll");
  assert.ok(
    pxValue(fluent["--sidebar-bleed-x"]) >= 8,
    "fluent needs horizontal bleed for the active indicator bar glow",
  );
  assert.match(
    fluent.width,
    /calc\(100% \+ var\(--sidebar-bleed-x\) \* 2\)/,
  );

  const material = declarationsFor(
    "html[data-theme=material-you] .sidebar-scroll",
  );
  assert.equal(pxValue(material["--sidebar-bleed-x"]), 0);
  assert.equal(material.width, "100%");
});

test("chrome above and below sidebar-scroll stays above its bleed margins", () => {
  for (const selector of [
    ".window-titlebar",
    ".macos-titlebar",
    ".sidebar-footer",
  ]) {
    const decl = declarationsFor(selector);
    assert.equal(decl.position, "relative", `${selector} must be positioned`);
    assert.ok(
      Number(decl["z-index"]) >= 1,
      `${selector} must layer above .sidebar-scroll`,
    );
  }
});
