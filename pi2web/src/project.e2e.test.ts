// Acceptance of T5.4: a new session in a new folder, in the real UI on the
// real server and the system pi with a mock model. The folder picker browses
// the home folder, creates a folder there, selects it (`/api/cwd/validate`),
// and the first message starts pi in it. Skipped without pi, Playwright or a build.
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

test("a new session in a new folder, through the folder picker", { skip, timeout: 120_000 }, async () => {
  const { page, errors } = await ui.openComposer();
  const fresh = join(ui.home, "fresh-project");

  await page.locator("button.project-picker-button.is-project").first().click();
  await page.locator('[role="menuitem"]:has-text("Open another project"), [role="menuitem"]:has-text("Custom path")').first().click();
  const pathField = page.locator('input[placeholder="/path/to/project or ~/project"]').first();
  await pathField.fill(ui.home);
  await pathField.press("Enter");
  await waitFor(page, (t) => t.includes("project"), "the home folder's subfolders");

  await page.locator('button:has-text("New directory")').first().click();
  const name = page.locator('input[placeholder="Enter a directory name"]').first();
  await name.fill("fresh-project");
  await page.locator('button:text-is("Create")').first().click();
  for (let i = 0; i < 50 && !existsSync(fresh); i++) await new Promise((r) => setTimeout(r, 100));
  assert.ok(existsSync(fresh), "the folder is created");
  // The picker opens the new folder (its path is the field's value).
  await waitFor(page, (t) => t.includes("No subdirectories"), "the picker in the new folder");
  assert.equal(await pathField.inputValue(), fresh);
  await page.locator('button:has-text("Select this folder")').first().click();

  await waitFor(page, (t) => t.includes("fresh-project"), "the composer in the new folder");
  const input = page.locator("textarea").first();
  await input.fill("hello, new folder");
  await input.press("Enter");
  await waitFor(page, (t) => t.includes("Hello from the new folder"), "the reply");

  const { sessions } = (await (await ui.api("/api/sessions?force=1")).json()) as { sessions: { cwd: string }[] };
  assert.ok(sessions.some((s) => s.cwd === fresh), `a session in ${fresh}: ${sessions.map((s) => s.cwd).join(", ")}`);
  assert.deepEqual(errors, []);
});
