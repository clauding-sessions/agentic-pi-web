// Acceptance of T3.1–T3.3: chat in the real UI, the real server and the system pi
// with a mock model, streaming and Stop included. The project check (T5.4) is
// answered in the browser; the chat and session routes are the real ones.
// Skipped without pi, Playwright or a build (`npm run build`).
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { countUntil, runEnded, skipE2e as skip, startUi, waitFor, type Ui } from "./e2e-support.ts";

/** A reply long enough to stop while it streams. */
const SLOW_PIECES = Array.from({ length: 60 }, (_, i) => `word${i} `);

let ui: Ui;

before(async () => {
  if (skip) return;
  ui = await startUi({
    reply: (request) => (JSON.stringify(request).includes("take your time") ? SLOW_PIECES : ["Hello", " from", " pi"]),
    delayMs: 100,
  });
});

after(async () => {
  if (!skip) await ui.stop();
});

const openComposer = () => ui.openComposer();

async function running(): Promise<string[]> {
  const res = await ui.api("/api/agent/running");
  assert.equal(res.status, 200);
  return ((await res.json()) as { runningSessionIds: string[] }).runningSessionIds;
}

test("chat in the real UI: the reply streams in and stays", { skip, timeout: 60_000 }, async () => {
  const { page, errors } = await openComposer();
  const input = page.locator("textarea").first();
  await input.fill("hello there");
  await input.press("Enter");
  await waitFor(page, (t) => t.includes("hello there"), "the prompt's bubble");
  await waitFor(page, (t) => t.includes("Hello from pi"), "the streamed reply");
  await runEnded(page);
  assert.deepEqual(errors, []);
});

test("Stop ends a reply while it streams", { skip, timeout: 60_000 }, async () => {
  const { page, errors } = await openComposer();
  const input = page.locator("textarea").first();
  await input.fill("take your time");
  await input.press("Enter");
  await waitFor(page, (t) => t.includes("word2"), "the reply streaming");
  await page.locator("button:has-text('Stop')").first().click();
  await runEnded(page);
  const text = await waitFor(page, (t) => t.includes("word"), "the reply so far");
  assert.ok(!text.includes(SLOW_PIECES.at(-1)!.trim()), "the reply was cut short");
  assert.deepEqual(await running(), []);
  assert.deepEqual(errors, []);
});

test("/ offers compact when idle and while a reply streams (B9), and a run is not stopped by it", { skip, timeout: 60_000 }, async () => {
  const { page, errors } = await openComposer();
  const input = page.locator("textarea").first();
  await input.fill("/");
  assert.ok((await countUntil(page, "button:has-text('/compact')", (n) => n > 0)) > 0, "idle: /compact listed");
  await input.fill("");

  await input.fill("take your time");
  await input.press("Enter");
  await waitFor(page, (t) => t.includes("word2"), "the reply streaming");
  await input.fill("/");
  assert.ok((await countUntil(page, "button:has-text('/compact')", (n) => n > 0)) > 0, "running: /compact listed");
  assert.equal(await page.locator("button:has-text('/reload')").count(), 0, "running: /reload is not");
  await input.fill("/compact");
  await input.press("Enter");
  // The compaction waits for the run's end: the reply is written to its last word.
  await waitFor(page, (t) => t.includes(SLOW_PIECES.at(-1)!.trim()), "the whole reply");
  assert.deepEqual(errors, []);
});

test("an extension's dialogs, notices, status, widget and editor text in the real UI", { skip, timeout: 60_000 }, async () => {
  const { page, errors } = await openComposer();
  const input = page.locator("textarea").first();
  // The palette's command list starts the session.
  await input.fill("/p2w-ui");
  await countUntil(page, "button:has-text('/p2w-ui')", (n) => n > 0);
  await input.press("Enter"); // completes the command
  await input.press("Enter"); // sends it

  const dialog = page.locator("[role=dialog]").first();
  await countUntil(page, "[role=dialog] [role=button][aria-label='Green']", (n) => n > 0);
  await dialog.locator("[role=button][aria-label='Green']").click();
  await waitFor(page, (t) => t.includes("Go on with the test"), "the confirm dialog");
  await dialog.locator("button:has-text('Confirm')").click();
  await waitFor(page, (t) => t.includes("Your name"), "the input dialog");
  await dialog.locator("input").fill("Ada");
  await dialog.locator("input").press("Enter");
  await waitFor(page, (t) => t.includes("A note"), "the editor dialog");
  assert.equal(await dialog.locator("textarea").inputValue(), "draft note");
  await dialog.locator("textarea").fill("my note");
  await dialog.locator("button:has-text('Submit')").click();

  await waitFor(page, (t) => t.includes("answers: Green true Ada my note"), "the notification");
  await waitFor(page, (t) => t.includes("status Green"), "the status");
  // A widget is a tab named by its key; it opens on click.
  await page.locator("button.extension-widget-trigger[aria-label*=': p2w,']").first().click();
  await waitFor(page, (t) => t.includes("widget Ada"), "the widget");
  // setTitle reaches the page, but the app keeps its own window title, as Pi Web did.
  for (let i = 0; i < 100 && (await input.inputValue()) !== "text from the extension"; i++) await new Promise((r) => setTimeout(r, 50));
  assert.equal(await input.inputValue(), "text from the extension");
  assert.equal(await page.locator("[role=dialog]").count(), 0, "every dialog closed");

  // A reload opens the session through /api/sessions/:id with the
  // extension's status and widget the server kept. The session has no
  // messages to show: an extension command and a notice are not history.
  // (Its check for one passed only while the page showed the temporary home
  // folder, whose name holds "/p2w-ui", unshortened; /api/home came with T5.4.)
  await page.reload();
  await waitFor(page, (t) => t.includes("status Green"), "the status after a reload");
  assert.ok((await countUntil(page, "button.extension-widget-trigger[aria-label*=': p2w,']", (n) => n > 0)) > 0, "the widget after a reload");
  assert.deepEqual(errors, []);
});
