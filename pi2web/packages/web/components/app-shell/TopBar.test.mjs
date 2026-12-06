import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const source = await readFile(new URL("./TopBar.tsx", import.meta.url), "utf8");
const shellSource = await readFile(new URL("../AppShell.tsx", import.meta.url), "utf8");
const shellCss = await readFile(new URL("../../app/design/shell.css", import.meta.url), "utf8");

/** The JSX between an element's opening tag (found by `marker`) and its matching close. */
function elementSource(marker) {
  const start = source.indexOf(marker);
  assert.ok(start >= 0, marker);
  const open = source.lastIndexOf("<div", start);
  let depth = 0;
  const tags = /<div\b[^>]*?(\/?)>|<\/div>/g;
  tags.lastIndex = open;
  for (let match; (match = tags.exec(source));) {
    if (match[0].startsWith("</")) depth -= 1;
    else if (!match[1]) depth += 1;
    if (depth === 0) return source.slice(open, tags.lastIndex);
  }
  throw new Error(`no end for ${marker}`);
}

test("the top panels open outside the top bar's row, whose button styles would reach every button in them", () => {
  // shell.css styles `.pw-topbar-row button` as the bar's ghost buttons (fixed height, !important).
  assert.match(shellCss, /\.pw-topbar-row button \{[^}]*height: var\(--control-md\) !important/);
  // The dropdown is a child of the bar (AppShell), which renders its children after the row.
  assert.match(shellSource, /<TopBar\b[\s\S]*?>\s*<TopPanelDropdown\b[\s\S]*?<\/TopBar>/);
  const row = elementSource('className="pw-topbar-row"');
  assert.doesNotMatch(row, /\{children\}/);
  assert.match(elementSource('className="pw-topbar"'), /\{children\}/);
});
