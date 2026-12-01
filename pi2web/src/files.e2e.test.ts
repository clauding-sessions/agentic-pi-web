// Acceptance of T5.1: the explorer in the real UI on the real file routes.
// It lists the project, opens a file in the viewer, follows a change on disk
// (the watch), uploads a file, and a file outside the project stays closed.
// Skipped without pi, Playwright or a build.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { countUntil, skipE2e as skip, startUi, waitFor, type Ui } from "./e2e-support.ts";

let ui: Ui;

before(async () => {
  if (skip) return;
  ui = await startUi({ reply: () => ["Done."] });
});

after(async () => {
  if (!skip) await ui.stop();
});

test("the explorer lists, opens, follows, uploads and refuses", { skip, timeout: 120_000 }, async () => {
  mkdirSync(join(ui.project, "src"));
  writeFileSync(join(ui.project, "src", "notes.md"), "first version\n");
  writeFileSync(join(ui.project, "README.md"), "hello\n");
  writeFileSync(join(ui.home, "secret.txt"), "secret\n");
  // The folder is allowed once pi has a session there.
  const { sessionId } = (await (await ui.api("/api/agent/new", { body: { cwd: ui.project, type: "prompt", message: "hi" } })).json()) as { sessionId: string };
  for (let i = 0; i < 100 && (await ui.api(`/api/files${encodeURI(ui.project)}?type=list`)).status !== 200; i++) await new Promise((r) => setTimeout(r, 100));

  const { page, errors } = await ui.openComposer();
  await page.goto(new URL(`/?session=${sessionId}`, ui.origin).href);
  await waitFor(page, (t) => t.includes("Done."), "the session");
  // Wide window: the files sit below the sessions.
  await waitFor(page, (t) => t.includes("README.md") && t.includes("src"), "the project's entries");

  // A folder opens, and a file in it opens in the viewer.
  await page.locator('.sidebar-files-scroll :text-is("src")').first().click();
  await countUntil(page, '.sidebar-files-scroll :text-is("notes.md")', (n) => n > 0);
  await page.locator('.sidebar-files-scroll :text-is("notes.md")').first().click();
  await waitFor(page, (t) => t.includes("first version"), "the file in the viewer");

  // A change on disk reaches the open viewer.
  writeFileSync(join(ui.project, "src", "notes.md"), "second version\n");
  await waitFor(page, (t) => t.includes("second version"), "the change");

  // An upload lands in the project folder.
  await page.locator(".sidebar-files-scroll input[type=file][multiple]").first().setInputFiles([{ name: "upload.txt", mimeType: "text/plain", buffer: Buffer.from("uploaded\n") }]);
  for (let i = 0; i < 100 && !existsSync(join(ui.project, "upload.txt")); i++) await new Promise((r) => setTimeout(r, 100));
  assert.equal(readFileSync(join(ui.project, "upload.txt"), "utf8"), "uploaded\n");
  await countUntil(page, '.sidebar-files-scroll :text-is("upload.txt")', (n) => n > 0);

  // Outside the project, nothing opens.
  assert.equal((await ui.api(`/api/files${encodeURI(join(ui.home, "secret.txt"))}?type=read`)).status, 403);
  assert.deepEqual(errors, []);
});
