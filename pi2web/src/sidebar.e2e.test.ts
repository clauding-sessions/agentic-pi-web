// Acceptance of T4.2: the sidebar in the real UI on the real server and the
// system pi with a mock model. New sessions get their automatic title; pin,
// rename, archive and delete go through the real routes, and a reload shows
// what was stored. Skipped without pi, Playwright or a build.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { after, before, test } from "node:test";
import { skipE2e as skip, startUi, waitFor, type Page, type Ui } from "./e2e-support.ts";

let ui: Ui;

/** A title request (the one-off run's system prompt) gets a title from the message it names. */
function reply(request: unknown): string[] {
  const text = JSON.stringify(request);
  if (!text.includes("You name chat sessions")) return ["Hello"];
  if (text.includes("kettle")) return ["Kettle search"];
  if (text.includes("teapot")) return ["Teapot repair"];
  return ["Something else"];
}

before(async () => {
  if (skip) return;
  ui = await startUi({ reply });
});

after(async () => {
  if (!skip) await ui.stop();
});

type Row = { id: string; name?: string; path: string };

async function sessions(): Promise<Row[]> {
  return ((await (await ui.api("/api/sessions?force=1")).json()) as { sessions: Row[] }).sessions;
}

async function until<T>(read: () => Promise<T>, ok: (value: T) => boolean, what: string): Promise<T> {
  for (let i = 0; i < 100; i++) {
    const value = await read();
    if (ok(value)) return value;
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.fail(`timed out waiting for ${what}`);
}

async function uiState(): Promise<{ sessions: Record<string, { pinnedAt?: number; archivedAt?: number }> }> {
  return ((await (await ui.api("/api/sessions/ui-state")).json()) as { state: { sessions: Record<string, { pinnedAt?: number; archivedAt?: number }> } }).state;
}

/** Opens a row's menu and picks one of its items. */
async function rowAction(page: Page, title: string, item: string): Promise<void> {
  // The row's buttons show on hover, as for a mouse user.
  await page.locator(`[data-row-key]:has-text("${title}")`).first().hover();
  await page.locator(`[data-row-key]:has-text("${title}") [aria-label="More actions"]`).first().click();
  await page.locator(`[role="menuitem"]:has(span:text-is("${item}"))`).first().click();
}

test("the sidebar: automatic titles, pin, rename, archive and delete in the real UI", { skip, timeout: 120_000 }, async () => {
  const start = async (message: string) => {
    const res = await ui.api("/api/agent/new", { body: { cwd: ui.project, type: "prompt", message } });
    return ((await res.json()) as { sessionId: string }).sessionId;
  };
  const kettle = await start("where did I leave the kettle?");
  const teapot = await start("how do I fix a cracked teapot?");
  // Each new session is named from its first message.
  await until(sessions, (rows) => rows.find((r) => r.id === kettle)?.name === "Kettle search" && rows.find((r) => r.id === teapot)?.name === "Teapot repair", "the automatic titles");

  const { page, errors } = await ui.openComposer();
  await waitFor(page, (t) => t.includes("Kettle search") && t.includes("Teapot repair"), "both sessions in the sidebar");

  await rowAction(page, "Kettle search", "Pin");
  await until(uiState, (s) => typeof s.sessions[kettle]?.pinnedAt === "number", "the pin stored");
  await waitFor(page, (t) => t.includes("Pinned"), "the pinned group");

  await rowAction(page, "Teapot repair", "Rename");
  const input = page.locator('input[aria-label="Rename"]').first();
  await input.fill("Teapot glued");
  await input.press("Enter");
  await until(sessions, (rows) => rows.find((r) => r.id === teapot)?.name === "Teapot glued", "the new name in pi's file");
  await waitFor(page, (t) => t.includes("Teapot glued"), "the new name in the sidebar");

  await page.locator('[data-row-key]:has-text("Kettle search")').first().hover();
  await page.locator('[data-row-key]:has-text("Kettle search") [aria-label="Archive"]').first().click();
  const archived = await until(uiState, (s) => typeof s.sessions[kettle]?.archivedAt === "number", "the archive stored");
  assert.equal(archived.sessions[kettle]?.pinnedAt, undefined, "archiving unpins");

  const teapotPath = (await sessions()).find((r) => r.id === teapot)?.path ?? "";
  assert.ok(existsSync(teapotPath));
  await rowAction(page, "Teapot glued", "Delete…");
  await page.locator('[data-row-key] button:has-text("Delete")').first().click();
  await until(sessions, (rows) => !rows.some((r) => r.id === teapot), "the session gone from the list");
  assert.equal(existsSync(teapotPath), false, "pi's file is deleted");

  // A reload shows what the server stored: nothing of the teapot, the kettle archived.
  await page.reload();
  const text = await waitFor(page, (t) => t.includes("Archived"), "the archive entry");
  assert.ok(!text.includes("Teapot"), "the deleted session stays gone");
  assert.ok(!text.includes("Kettle search"), "the archived session is out of the list");
  assert.deepEqual(errors, []);
});
