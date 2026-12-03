// Acceptance of T7.3's side chats in the real UI on the real server and the
// system pi with a mock model, as in Pi Web: `/side <question>` opens a side
// chat in a tab beside the main chat, sends the question there, and names the
// side chat after it; the main chat is unchanged. Skipped without pi,
// Playwright or a build.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { skipE2e as skip, startUi, waitFor, type Ui } from "./e2e-support.ts";

let ui: Ui;

before(async () => {
  if (skip) return;
  ui = await startUi({ reply: (request) => (JSON.stringify(request).includes("[Side chat]") ? ["About the lid: it clicks."] : ["Sure"]) });
});

after(async () => {
  if (!skip) await ui.stop();
});

type Row = { id: string; name?: string; relation?: { kind: string; parentSessionId?: string } };

async function until<T>(read: () => Promise<T>, ok: (value: T) => boolean, what: string): Promise<T> {
  for (let i = 0; i < 150; i++) {
    const value = await read();
    if (ok(value)) return value;
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.fail(`timed out waiting for ${what}`);
}

test("/side asks a question in a side chat beside the main chat", { skip, timeout: 180_000 }, async () => {
  const { sessionId: parent } = (await (await ui.api("/api/agent/new", { body: { cwd: ui.project, type: "prompt", message: "plan the kettle" } })).json()) as { sessionId: string };
  await until(async () => ((await (await ui.api(`/api/sessions/${parent}`)).json()) as { context?: { messages: unknown[] } }).context?.messages.length ?? 0, (n) => n === 2, "the first exchange");

  const { page, errors } = await ui.openComposer();
  await page.goto(new URL(`/?session=${parent}`, ui.origin).href);
  await waitFor(page, (t) => t.includes("plan the kettle"), "the session's transcript");
  const composer = page.locator("textarea").first();
  await composer.fill("/side what about the lid?");
  await composer.press("Enter");

  const side = await until(
    async () => ((await (await ui.api("/api/sessions?force=1")).json()) as { sessions: Row[] }).sessions.find((s) => s.relation?.kind === "side"),
    (row) => row?.name === "what about the lid?",
    "the side chat, named by its question",
  );
  assert.equal(side?.relation?.parentSessionId, parent);
  await waitFor(page, (t) => t.includes("About the lid: it clicks."), "the side chat's answer in its tab");
  // The main chat holds what it held.
  const main = (await (await ui.api(`/api/sessions/${parent}`)).json()) as { context: { messages: unknown[] } };
  assert.equal(main.context.messages.length, 2);
  assert.deepEqual(errors, []);
});
