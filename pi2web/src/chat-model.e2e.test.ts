// Acceptance of T3.5: switching model and reasoning level in the real UI, and
// the reply's cost and the context use shown as in Pi Web. Real server, system
// pi, mock model (priced so a reply costs $0.0140).
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { countUntil, runEnded, skipE2e as skip, startUi, waitFor, type Ui } from "./e2e-support.ts";

let ui: Ui;

before(async () => {
  if (skip) return;
  ui = await startUi({ reply: () => ["Hello", " from", " pi"], delayMs: 50 });
});

after(async () => {
  if (!skip) await ui.stop();
});

test("the selectors switch model and reasoning level, and the reply shows its cost and the context use", { skip, timeout: 60_000 }, async () => {
  const { page, errors } = await ui.openComposer();
  const selector = page.locator("button[aria-haspopup=listbox][title='Change model']").first();
  await countUntil(page, "button[aria-haspopup=listbox][title='Change model']", (n) => n > 0);
  await selector.click();
  await countUntil(page, "[role=option]:has-text('Mock Think')", (n) => n > 0);
  await page.locator("[role=option]:has-text('Mock Think')").first().click();
  // A reasoning model offers its levels.
  await countUntil(page, "button[aria-label='Change reasoning level']", (n) => n > 0);
  await page.locator("button[aria-label='Change reasoning level']").first().click();
  await countUntil(page, "[role=option]:has-text('High reasoning')", (n) => n > 0);
  await page.locator("[role=option]:has-text('High reasoning')").first().click();
  const input = page.locator("textarea").first();
  await input.fill("hello there");
  await input.press("Enter");
  await waitFor(page, (t) => t.includes("Hello from pi"), "the reply");
  await runEnded(page);
  assert.equal((ui.llm.requests.at(-1) as { model: string }).model, "mock-think");
  await waitFor(page, (t) => t.includes("$0.0140"), "the reply's cost");
  // The header's context use: this model's window is 50k tokens.
  await waitFor(page, (t) => /\d+% \/ 50k/.test(t), "the context use");
  const sessionId = new URL(page.url()).searchParams.get("session");
  const { state } = (await (await ui.api(`/api/agent/${sessionId}`)).json()) as { state: { thinkingLevel: string; model: { id: string } } };
  assert.equal(state.model.id, "mock-think");
  assert.equal(state.thinkingLevel, "high");
  assert.deepEqual(errors, []);
});
