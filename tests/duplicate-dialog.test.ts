import { expect, test } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import * as sass from "sass";

const compile = (relative) =>
  sass
    .compile(fileURLToPath(new URL(relative, import.meta.url)), {
      logger: sass.Logger.silent,
    })
    .css.replace(/\/\*[\s\S]*?\*\//g, "");

const zIndexOf = (css: string, selector: RegExp) => {
  const block = css.match(selector)?.[1];
  expect(block, `compiled CSS must include ${selector}`).toBeTruthy();
  return Number(block.match(/z-index:\s*(\d+)/)?.[1]);
};

// The duplicate dialog is reachable from the Mod detail dialog, which is a
// popup of its own at z-index 1120.  Opening the duplicate dialog from there
// must not render it behind the detail dialog: every click then lands on the
// detail dialog and the file list looks unselectable.
test("the duplicate Mod dialog opens above the Mod detail dialog", () => {
  const manage = compile("../src/routes/Manage.scss");
  const detail = compile("../src/components/ModDetailModal.scss");
  const duplicate = zIndexOf(
    manage,
    /^\.popup-container\.duplicate-mod-overlay\s*\{([^}]+)\}/m,
  );
  const modDetail = zIndexOf(
    detail,
    /^\.popup-container\.mod-detail-overlay\s*\{([^}]+)\}/m,
  );
  expect(duplicate).toBeGreaterThan(modDetail);
});

test("the duplicate dialog renders the overlay class that raises it", () => {
  const source = readFileSync(
    new URL("../src/routes/Manage.tsx", import.meta.url),
    "utf8",
  );
  expect(source).toContain('className: "duplicate-mod-overlay"');
  expect(source).toContain('<div className="popup-content duplicate-mod-popup">');
});
