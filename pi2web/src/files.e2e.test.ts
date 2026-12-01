// Acceptance of T5.1: the file explorer in the real UI on the real server.
// The project is a file root because pi runs a session there; the tree lists
// it, a folder opens, a file opens in the viewer, an upload and a new folder
// land on disk, and a folder outside the project is refused. Skipped without
// pi, Playwright or a build.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { skipE2e as skip, startUi, waitFor, type Ui } from "./e2e-support.ts";

let ui: Ui;

before(async () => {
  if (skip) return;
  ui = await startUi({ reply: () => ["Hello"] });
});

after(async () => {
  if (!skip) await ui.stop();
});

const until = async (ok: () => boolean, what: string) => {
  for (let i = 0; i < 100 && !ok(); i++) await new Promise((r) => setTimeout(r, 100));
  assert.ok(ok(), what);
};

test("the explorer lists, opens, uploads and creates folders in the real UI", { skip, timeout: 120_000 }, async () => {
  mkdirSync(join(ui.project, "src"));
  writeFileSync(join(ui.project, "src", "app.ts"), "export const answer = 42;\n");
  writeFileSync(join(ui.project, "notes.md"), "# Notes\n\nhello files\n");
  await ui.api("/api/agent/new", { body: { cwd: ui.project, type: "ensure_session" } });

  const { page, errors } = await ui.openComposer();
  await waitFor(page, (t) => t.includes("notes.md") && t.includes("src"), "the project in the tree");

  await page.locator('.file-tree-row:has-text("src")').first().click();
  await waitFor(page, (t) => t.includes("app.ts"), "the folder opened");
  await page.locator('.file-tree-row:has-text("app.ts")').first().click();
  await waitFor(page, (t) => t.includes("export const answer = 42"), "the file in the viewer");

  await page.locator('input[type=file][multiple]:not([webkitdirectory])').first().setInputFiles([{ name: "upload.txt", mimeType: "text/plain", buffer: Buffer.from("uploaded") }]);
  await until(() => existsSync(join(ui.project, "upload.txt")), "the upload on disk");
  assert.equal(readFileSync(join(ui.project, "upload.txt"), "utf8"), "uploaded");
  await waitFor(page, (t) => t.includes("upload.txt"), "the upload in the tree");

  await page.locator('button[title="New folder"]').first().click();
  const name = page.locator(".file-tree-rename").first();
  await name.fill("made-here");
  await name.press("Enter");
  await until(() => existsSync(join(ui.project, "made-here")), "the new folder on disk");

  // Outside the project, the API refuses to list.
  const outside = await ui.api(`/api/files/${ui.home.split("/").filter(Boolean).join("/")}?type=list`);
  assert.equal(outside.status, 403);
  assert.deepEqual(errors, []);
});
