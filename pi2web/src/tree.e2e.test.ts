// Acceptance of T7.2: Edit from here in the real UI on the real server and the
// system pi with a mock model, as in Pi Web: the message goes into the
// composer, sending it moves pi's leaf before it (the bridge's navigateTree)
// and continues a new branch in the same session; the old branch stays.
// Skipped without pi, Playwright or a build.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import { skipE2e as skip, startUi, waitFor, type Ui } from "./e2e-support.ts";

let ui: Ui;

before(async () => {
  if (skip) return;
  ui = await startUi({ reply: () => ["Sure"] });
});

after(async () => {
  if (!skip) await ui.stop();
});

type Detail = { leafId?: string; filePath?: string; context?: { messages: { content: string | { text?: string }[] }[] } };

const detail = async (id: string) => (await (await ui.api(`/api/sessions/${id}`)).json()) as Detail;
const texts = (d: Detail) => d.context?.messages.map((m) => (typeof m.content === "string" ? m.content : m.content[0]?.text)) ?? [];

async function until<T>(read: () => Promise<T>, ok: (value: T) => boolean, what: string): Promise<T> {
  for (let i = 0; i < 150; i++) {
    const value = await read();
    if (ok(value)) return value;
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.fail(`timed out waiting for ${what}`);
}

async function idle(id: string): Promise<void> {
  await until(async () => ((await (await ui.api("/api/agent/running")).json()) as { runningSessionIds?: string[] }).runningSessionIds ?? [], (ids) => !ids.includes(id), "the run's end");
}

test("Edit from here branches within the session, as in Pi Web", { skip, timeout: 180_000 }, async () => {
  const { sessionId: id } = (await (await ui.api("/api/agent/new", { body: { cwd: ui.project, type: "prompt", message: "plan the kettle" } })).json()) as { sessionId: string };
  await idle(id);
  await ui.api(`/api/agent/${id}`, { body: { type: "prompt", message: "and the second step" } });
  await until(() => detail(id).then((d) => texts(d).length), (n) => n === 4, "the second exchange");
  await idle(id);

  const { page, errors } = await ui.openComposer();
  await page.goto(new URL(`/?session=${id}`, ui.origin).href);
  await waitFor(page, (t) => t.includes("and the second step"), "the session's transcript");
  const message = page.locator('.pw-user-msg:has-text("and the second step")').first();
  await message.hover();
  await message.locator('button[title="Edit from here — branches within this session"]:not([disabled])').click();
  const composer = page.locator("textarea").first();
  await until(() => composer.inputValue(), (value) => value === "and the second step", "the message in the composer");

  await composer.fill("a different step");
  await composer.press("Enter");
  const branched = await until(() => detail(id), (d) => texts(d).join("|") === "plan the kettle|Sure|a different step|Sure", "the new branch");
  await waitFor(page, (t) => t.includes("a different step") && !t.includes("and the second step"), "the new branch shown");
  // The branch left behind stays in the session.
  assert.match(readFileSync(branched.filePath ?? "", "utf8"), /and the second step/);
  assert.deepEqual(errors, []);
});
