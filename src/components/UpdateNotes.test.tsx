import { expect, test } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { UpdateNotes, updateNotesUrl } from "./UpdateNotes";

const render = (text: string) =>
  renderToStaticMarkup(<UpdateNotes onOpenLink={() => {}}>{text}</UpdateNotes>);

test("renders Markdown headings, emphasis, lists, quotes and code", () => {
  const html = render(
    [
      "## 更新内容",
      "",
      "**修复**与*改进*，使用 \u0060CeleMod\u0060。",
      "",
      "- 第一项",
      "  - 嵌套项",
      "",
      "1. 有序项",
      "",
      "> 提示",
      "",
      "\u0060\u0060\u0060text",
      "<example>",
      "\u0060\u0060\u0060",
    ].join("\n"),
  );
  for (const expected of [
    "<h2>更新内容</h2>",
    "<strong>修复</strong>",
    "<em>改进</em>",
    "<code>CeleMod</code>",
    "<ul>",
    "<ol>",
    "<blockquote>",
    '<pre><code class="language-text">&lt;example&gt;',
  ]) {
    expect(html.includes(expected), expected).toBeTruthy();
  }
});

test("renders GFM tables, task lists, strikethrough and autolinks", () => {
  const html = render(
    "| 功能 | 状态 |\n| --- | --- |\n| Markdown | 支持 |\n\n- [x] 完成\n\n~~旧版~~ https://example.com",
  );
  expect(html).toMatch(/<table>/);
  expect(html).toMatch(/<th>功能<\/th>/);
  expect(html).toMatch(/type="checkbox"/);
  expect(html).toMatch(/checked=""/);
  expect(html).toMatch(/<del>旧版<\/del>/);
  expect(html).toMatch(/href="https:\/\/example.com\/"/);
});

test("preserves plain-text line breaks and handles empty notes", () => {
  expect(render("第一行\n第二行\r\n第三行")).toMatch(/第一行<br\/>\n第二行<br\/>\n第三行/);
  expect(render("")).toBe('<div class="update-notes"></div>');
});

test("does not render raw HTML or unsafe links and images", () => {
  const html = render(
    '<script>alert(1)</script>\n\n<img src="x" onerror="alert(1)">\n\n[危险](javascript:alert%281%29) [文件](file:///C:/Windows/test.exe) [相对路径](/settings) ![图片](data:image/png;base64,AAAA)',
  );
  expect(html).not.toMatch(/<script|<img|onerror|href=|javascript:|file:|data:/);
  expect(html).toMatch(/危险/);
  expect(html).toMatch(/图片/);
});

test("only permits absolute HTTP(S) URLs to reach the system opener", () => {
  expect(updateNotesUrl("https://example.com/notes?a=1#fix")).toBe("https://example.com/notes?a=1#fix");
  expect(updateNotesUrl("HTTP://example.com")).toBe("http://example.com/");
  for (const url of [
    "",
    "#heading",
    "/notes",
    "//example.com",
    "mailto:a@example.com",
    "celemod://install",
    "javascript:alert(1)",
    "https://",
    " https://example.com",
  ]) {
    expect(updateNotesUrl(url), url).toBe(undefined);
  }
});
