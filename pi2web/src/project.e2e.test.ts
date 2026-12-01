// Acceptance of T5.4: a new session in a new folder, in the real UI on the
// real server and the system pi with a mock model. The folder is made in the
// picker ("New directory"), selected (validated, so it becomes an allowed
// folder), and the first message starts pi there. Skipped without pi,
// Playwright or a build.
import assert from "node:assert/strict";
import { existsSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { countUntil, runEnded, skipE2e as skip, startUi, waitFor, type Ui } from "./e2e-support.ts";

let ui: Ui;

before(async () => {
  if (skip) return;
  ui = await startUi({ reply: () => ["Hello", " from", " pi"] });
});

after(async () => {
  if (!skip) await ui.stop();
});

test("a new session in a new folder made in the picker", { skip, timeout: 120_000 }, async () => {
  const { page, errors } = await ui.openComposer();
  await page.locator('button:has-text("Open another project")').first().click();
  await page.locator('[role="menuitem"]:has-text("Custom path")').first().click();
  // The picker, listed by the real browse route.
  await countUntil(page, '#directory-path', (n) => n > 0);
  await page.locator('#directory-path').first().fill(ui.home);
  await page.locator('button[title="Go to directory"]').first().click();
  await waitFor(page, (t) => t.includes("project"), "the home folder's subfolders");
  await page.locator('button:has-text("New directory")').first().click();
  const name = page.locator('input[placeholder="Enter a directory name"]').first();
  await name.fill("fresh-start");
  await name.press("Enter");
  const folder = join(ui.home, "fresh-start");
  for (let i = 0; i < 50 && !existsSync(folder); i++) await new Promise((r) => setTimeout(r, 100));
  assert.equal(existsSync(folder), true, "the picker made the folder");
  await page.locator('button:has-text("Select this folder")').first().click();
  await waitFor(page, (t) => t.includes("fresh-start"), "the new folder as the project");

  const input = page.locator("textarea").first();
  await input.fill("hello from a fresh folder");
  await input.press("Enter");
  await waitFor(page, (t) => t.includes("Hello from pi"), "pi's reply");
  await runEnded(page);
  // The picker answers real paths (on macOS the temporary folder lies behind a link).
  const real = realpathSync(folder);
  let cwd: string | undefined;
  for (let i = 0; i < 100 && cwd !== real; i++) {
    const list = (await (await ui.api("/api/sessions?force=1")).json()) as { sessions: { cwd: string; firstMessage: string }[] };
    cwd = list.sessions.find((s) => s.firstMessage.includes("fresh folder"))?.cwd;
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.equal(cwd, real, "the session runs in the new folder");
  // The folder was selected, so the file API serves it.
  assert.equal((await ui.api(`/api/files${folder}?type=list`)).status, 200);
  assert.deepEqual(errors, []);
});
