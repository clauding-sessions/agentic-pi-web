// Acceptance of T5.1: the file explorer in the real UI on the real server and
// the system pi with a mock model. The tree lists the project, a file opens in
// the viewer, and New folder, Upload and Delete change the disk through the
// real routes. Skipped without pi, Playwright or a build.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { skipE2e as skip, startUi, waitFor, type Page, type Ui } from "./e2e-support.ts";

let ui: Ui;

before(async () => {
  if (skip) return;
  ui = await startUi({ reply: () => ["Hello"] });
});

after(async () => {
  if (!skip) await ui.stop();
});

async function until(ok: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 100 && !ok(); i++) await new Promise((r) => setTimeout(r, 100));
  assert.ok(ok(), what);
}

/** Opens a file row's menu and picks one of its items. */
const row = (name: string) => `.file-tree-row:has(span[title="${join(ui.project, name)}"])`;

async function rowAction(page: Page, name: string, item: string): Promise<void> {
  await page.locator(row(name)).first().hover();
  await page.locator(`${row(name)} [aria-label="More actions"]`).first().click();
  await page.locator(`[role="menuitem"]:has(span:text-is("${item}"))`).first().click();
}

test("the explorer lists the project, opens a file, and creates, uploads and deletes through the real routes", { skip, timeout: 120_000 }, async () => {
  mkdirSync(join(ui.project, "src"));
  writeFileSync(join(ui.project, "src", "app.ts"), "export const answer = 42;\n");
  writeFileSync(join(ui.project, "notes.md"), "# Notes\n\nkettle\n");
  // The project is a session's folder, so the allow-list holds it.
  await ui.api("/api/agent/new", { body: { cwd: ui.project, type: "prompt", message: "hi" } });

  const { page, errors } = await ui.openComposer();
  await waitFor(page, (t) => t.includes("notes.md") && t.includes("src"), "the project's files in the tree");

  await page.locator(row("notes.md")).first().click();
  await waitFor(page, (t) => t.includes("kettle"), "the file in the viewer");

  await rowAction(page, "src", "New folder");
  const name = page.locator("input.file-tree-rename").first();
  await name.fill("docs");
  await name.press("Enter");
  await until(() => existsSync(join(ui.project, "src", "docs")), "the new folder on disk");

  await page.locator('input[type="file"]:not([webkitdirectory])').first().setInputFiles([{ name: "upload.txt", mimeType: "text/plain", buffer: Buffer.from("uploaded") }]);
  await until(() => existsSync(join(ui.project, "upload.txt")), "the uploaded file on disk");
  assert.equal(readFileSync(join(ui.project, "upload.txt"), "utf8"), "uploaded");
  await waitFor(page, (t) => t.includes("upload.txt"), "the upload in the tree");

  await rowAction(page, "upload.txt", "Delete…");
  await page.locator('button:text-is("Delete")').last().click();
  await until(() => !existsSync(join(ui.project, "upload.txt")), "the file deleted");
  assert.deepEqual(errors, []);
});
