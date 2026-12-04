// T10.1 in the real UI: the Debug panel renders the server's snapshot (the
// session's process, its stream from this page, the idle countdown) instead
// of reporting an answer it cannot read. Skipped without pi, Playwright or a
// build (`npm run build`).
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { runEnded, skipE2e as skip, startUi, waitFor, type Ui } from "./e2e-support.ts";

let ui: Ui;

before(async () => {
  if (skip) return;
  ui = await startUi({ reply: () => ["Hello", " from", " pi"], delayMs: 20 });
});

after(async () => {
  if (!skip) await ui.stop();
});

test("the Debug panel shows the server's view of the session", { skip, timeout: 90_000 }, async () => {
  const { page, errors } = await ui.openComposer();
  const input = page.locator("textarea").first();
  await input.fill("hello there");
  await input.press("Enter");
  await waitFor(page, (t) => t.includes("Hello from pi"), "the reply");
  await runEnded(page);

  await page.locator("button[aria-label='Debug']").first().click();
  const text = await waitFor(page, (t) => t.includes("Reap countdown") && t.includes("Last command"), "the server's session detail");
  for (const refusal of ["not a debug snapshot", "The server answered HTTP", "could not be shown"]) {
    assert.ok(!text.includes(refusal), refusal);
  }
  assert.deepEqual(errors, []);

  // The same snapshot the panel polls: this page's stream, labelled with its page id
  // and its client (headless Chromium says "HeadlessChrome", which Pi Web's label reads as the system only).
  const sessionId = new URL(page.url()).searchParams.get("session");
  assert.ok(sessionId);
  const snapshot = (await (await ui.api(`/api/agent/debug?session=${sessionId}`)).json()) as {
    session: { wrapper: { state: string; extensions: string } | null; eventStreams: { holder: string | null; client: string | null }[] };
  };
  assert.equal(snapshot.session.wrapper?.state, "alive");
  assert.equal(snapshot.session.wrapper?.extensions, "bound");
  assert.ok(snapshot.session.eventStreams.some((stream) => stream.holder !== null && stream.client !== null), JSON.stringify(snapshot.session.eventStreams));
});
