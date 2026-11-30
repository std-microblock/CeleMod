import { expect, test } from "vitest";
import { fileURLToPath } from "node:url";
import * as sass from "sass";

test("startup spinner continuously rotates instead of only changing opacity", () => {
  const { css } = sass.compile(
    fileURLToPath(new URL("../src/index.scss", import.meta.url)),
    { logger: sass.Logger.silent },
  );
  const spinner = css.match(/^\.blocking-mask-spinner\s*\{([^}]+)\}/m)?.[1];
  expect(spinner, "compiled CSS must include the startup spinner").toBeTruthy();
  expect(spinner).toMatch(/animation:\s*blocking-mask-spin\s+700ms\s+linear\s+infinite/);

  const frames = css.match(
    /@keyframes blocking-mask-spin\s*\{\s*from\s*\{([^}]+)\}\s*to\s*\{([^}]+)\}\s*\}/,
  );
  expect(frames, "compiled CSS must include the spinner keyframes").toBeTruthy();
  expect(frames[1]).toMatch(/transform:\s*rotate\(0deg\)/);
  expect(frames[2]).toMatch(/transform:\s*rotate\(360deg\)/);
});
