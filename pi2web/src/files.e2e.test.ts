// Acceptance of T5.1: the file explorer in the real UI on the real server.
// Files open in the viewer (text, Markdown, live sync), and New folder,
// upload, rename and delete reach the disk through the file API. T5.2: the
// changes view and a file's diff from the hardened git. The project is an
// allowed folder because a pi session works there. Skipped without pi,
// Playwright or a build.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { countUntil, skipE2e as skip, startUi, waitFor, type Page, type Ui } from "./e2e-support.ts";

let ui: Ui;

before(async () => {
  if (skip) return;
  ui = await startUi({ reply: () => ["Hello"] });
  mkdirSync(join(ui.project, "src"));
  writeFileSync(join(ui.project, "src", "main.ts"), "export const answer = 42;\n");
  writeFileSync(join(ui.project, "README.md"), "# Readme\n\nHello **bold world**\n");
  writeFileSync(join(ui.project, "old.txt"), "old\n");
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", ...args], { cwd: ui.project });
  git("init", "-q");
  git("add", ".");
  git("commit", "-qm", "init");
  // A session in the project makes it one of pi's folders, so the file API serves it.
  await ui.api("/api/agent/new", { body: { cwd: ui.project, type: "prompt", message: "hi" } });
  for (let i = 0; i < 100; i++) {
    const list = (await (await ui.api("/api/sessions?force=1")).json()) as { sessions: { cwd: string }[] };
    if (list.sessions.some((s) => s.cwd === ui.project)) break;
    await new Promise((r) => setTimeout(r, 100));
  }
});

after(async () => {
  if (!skip) await ui.stop();
});

const row = (page: Page, name: string) => page.locator(`.file-tree-row:has(span:text-is("${name}"))`).first();

async function until(ok: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 100 && !ok(); i++) await new Promise((r) => setTimeout(r, 100));
  assert.ok(ok(), what);
}

/** Opens a row's menu and picks one of its items. */
async function rowAction(page: Page, name: string, item: string): Promise<void> {
  await row(page, name).hover();
  await page.locator(`.file-tree-row:has(span:text-is("${name}")) [aria-label="More actions"]`).first().click();
  await page.locator(`[role="menuitem"]:has(span:text-is("${item}"))`).first().click();
}

test("the explorer: open files, live sync, new folder, upload, rename and delete", { skip, timeout: 120_000 }, async () => {
  const { page, errors } = await ui.openComposer();
  await countUntil(page, ".file-tree-row", (n) => n >= 3);

  await row(page, "src").click();
  await row(page, "main.ts").click();
  await waitFor(page, (t) => t.includes("answer = 42"), "the file's text in the viewer");
  // Live sync: a change on disk shows without a reload.
  writeFileSync(join(ui.project, "src", "main.ts"), "export const answer = 43;\n");
  await waitFor(page, (t) => t.includes("answer = 43"), "the changed text");

  await row(page, "README.md").click();
  await waitFor(page, (t) => t.includes("bold world") && !t.includes("**bold world**"), "the Markdown preview");

  await page.locator('button[title="New folder"]').first().click();
  const name = page.locator("input.file-tree-rename").first();
  await name.fill("notes");
  await name.press("Enter");
  await until(() => existsSync(join(ui.project, "notes")), "the new folder on disk");
  await countUntil(page, '.file-tree-row:has(span:text-is("notes"))', (n) => n > 0);

  await page.locator(".file-tree input[type=file]:not([webkitdirectory])").first().setInputFiles([{ name: "up.txt", mimeType: "text/plain", buffer: Buffer.from("uploaded\n") }]);
  await until(() => existsSync(join(ui.project, "up.txt")), "the uploaded file on disk");
  assert.equal(readFileSync(join(ui.project, "up.txt"), "utf8"), "uploaded\n");
  await countUntil(page, '.file-tree-row:has(span:text-is("up.txt"))', (n) => n > 0);

  await rowAction(page, "old.txt", "Rename");
  const rename = page.locator("input.file-tree-rename").first();
  await rename.fill("new.txt");
  await rename.press("Enter");
  await until(() => existsSync(join(ui.project, "new.txt")) && !existsSync(join(ui.project, "old.txt")), "the rename on disk");

  await rowAction(page, "new.txt", "Delete…");
  await page.locator('button:text-is("Delete")').first().click();
  await until(() => !existsSync(join(ui.project, "new.txt")), "the file deleted");
  assert.deepEqual(errors, []);
});

test("the changes view lists a changed file and opens its diff", { skip, timeout: 120_000 }, async () => {
  writeFileSync(join(ui.project, "README.md"), "# Readme\n\nHello **bold world**\nOne more line\n");
  const { page, errors } = await ui.openComposer();
  await countUntil(page, ".file-tree-row", (n) => n >= 2);
  await page.locator('.sidebar-files-keys button[title*="changed"]').first().click();
  // The header of the changes view, with git's counts (the first test changed more files).
  assert.ok((await countUntil(page, '[aria-label*="changed files"]', (n) => n > 0)) > 0, "the changes view");
  await page.locator('.file-tree-row:has(span:text-is("README.md"))').last().click();
  await waitFor(page, (t) => t.includes("One more line"), "the diff in the viewer");
  assert.deepEqual(errors, []);
});
