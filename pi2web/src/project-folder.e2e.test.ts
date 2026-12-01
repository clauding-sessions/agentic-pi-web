// Acceptance of T5.4: a new session in a new folder, in the real UI. "Open
// another project…" opens the folder picker (the real /api/cwd/browse), a new
// folder is made there and picked (/api/cwd/validate), and the first message
// starts pi in it. Skipped without pi, Playwright or a build.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { skipE2e as skip, startUi, waitFor, type Ui } from "./e2e-support.ts";

let ui: Ui;

before(async () => {
  if (skip) return;
  ui = await startUi({ reply: () => ["Hello from the new folder"] });
});

after(async () => {
  if (!skip) await ui.stop();
});

test("a new session in a new folder: pick, create, select, send", { skip, timeout: 120_000 }, async () => {
  const { page, errors } = await ui.openComposer();
  await waitFor(page, (t) => t.includes("Open another project"), "the sidebar");
  await page.locator(".session-tree-footer-button").first().click();
  // The sidebar's footer opens the project menu; "Custom path…" opens the picker.
  await page.locator('[role="menuitem"]:has-text("Custom path")').first().click();
  const path = page.locator('input[placeholder="/path/to/project or ~/project"]').first();
  await path.fill(ui.home);
  await page.locator('button:has-text("Go")').first().click();
  await waitFor(page, (t) => t.includes("project"), "the home folder listed");
  await page.locator('button:has-text("New directory")').first().click();
  const name = page.locator('input[placeholder="Enter a directory name"]').first();
  await name.fill("fresh-project");
  await page.locator('button:has-text("Create")').last().click();
  const folder = join(ui.home, "fresh-project");
  for (let i = 0; i < 100 && !existsSync(folder); i++) await new Promise((r) => setTimeout(r, 50));
  assert.ok(existsSync(folder), "the folder exists");
  await page.locator('button:has-text("Select this folder")').first().click();
  await waitFor(page, (t) => t.includes("fresh-project"), "the new folder picked");

  const input = page.locator(".pw-composer textarea, textarea").first();
  await input.fill("hello there");
  await input.press("Enter");
  await waitFor(page, (t) => t.includes("Hello from the new folder"), "the reply");
  let cwd: string | undefined;
  for (let i = 0; i < 100 && !cwd; i++) {
    const list = (await (await ui.api("/api/sessions?force=1")).json()) as { sessions: { cwd: string }[] };
    cwd = list.sessions.find((s) => s.cwd === folder)?.cwd;
    if (!cwd) await new Promise((r) => setTimeout(r, 100));
  }
  assert.equal(cwd, folder, "the session runs in the new folder");
  assert.deepEqual(errors, []);
});
