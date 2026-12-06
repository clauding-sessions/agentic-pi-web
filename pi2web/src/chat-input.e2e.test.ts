// Acceptance of T3.4: each of the composer's input functions once in the real
// UI, with the real server and the system pi (mock model). Stop is in
// chat-ui.e2e.test.ts. The file index is the real one (T5.1, T5.4); what
// the model receives is checked at the model.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { countUntil, runEnded, skipE2e as skip, startUi, waitFor, type Page, type Ui } from "./e2e-support.ts";

let ui: Ui;

before(async () => {
  if (skip) return;
  ui = await startUi({
    reply: (request) =>
      JSON.stringify(request).includes("take your time") ? Array.from({ length: 30 }, (_, i) => `w${i} `) : ["Hello", " from", " pi"],
    delayMs: 100,
  });
});

after(async () => {
  if (!skip) await ui.stop();
});

/** Waits until some request to the model contains `text`. */
async function modelGot(text: string): Promise<void> {
  for (let i = 0; i < 300; i++) {
    if (ui.llm.requests.some((r) => JSON.stringify(r).includes(text))) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.fail(`the model never got ${text}`);
}

const composer = (page: Page) => page.locator("textarea").first();

test("a steer and a follow-up join a running reply", { skip, timeout: 60_000 }, async () => {
  const { page, errors } = await ui.openComposer();
  const input = composer(page);
  await input.fill("take your time");
  await input.press("Enter");
  await waitFor(page, (t) => t.includes("w2"), "the reply streaming");
  await input.fill("steer this way");
  await input.press("Enter");
  await input.fill("and then this");
  await input.press("Alt+Enter");
  await modelGot("steer this way");
  await modelGot("and then this");
  await runEnded(page);
  assert.deepEqual(errors, []);
});

test("Settings › General sets pi's steering mode", { skip, timeout: 60_000 }, async () => {
  const { page, errors } = await ui.openComposer();
  await page.locator("button[aria-label='Settings']").first().click();
  const steering = page.locator("[role=radiogroup][aria-label='Steering mode']").first();
  await countUntil(page, "[role=radiogroup][aria-label='Steering mode'] input:not([disabled])", (n) => n > 0);
  await steering.locator("label:has-text('All at once')").click();
  let modes: { steeringMode?: string } = {};
  for (let i = 0; i < 100 && modes.steeringMode !== "all"; i++) {
    modes = (await (await ui.api("/api/queue-modes")).json()) as typeof modes;
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.equal(modes.steeringMode, "all");
  await ui.api("/api/queue-modes", { method: "PUT", body: { steeringMode: "one-at-a-time" } });
  assert.deepEqual(errors, []);
});

test("a `!` command runs and shows its output", { skip, timeout: 60_000 }, async () => {
  const { page, errors } = await ui.openComposer();
  const input = composer(page);
  await input.fill("!echo $((6*7))");
  await input.press("Enter");
  // The card starts collapsed; its output shows once it is opened. The running card and the one
  // read from the session file are separate cards, so it is opened until the output is in sight.
  const card = page.locator('.pw-tool:has-text("echo $((6*7))")').last();
  let output = "";
  for (let i = 0; i < 300 && !output.includes("42"); i++) {
    if (await card.count() > 0) {
      if (await card.getAttribute("data-expanded") === null) await card.locator(".pw-tool-head").click().catch(() => {});
      output = await card.innerText().catch(() => "");
    }
    if (!output.includes("42")) await new Promise((r) => setTimeout(r, 50));
  }
  assert.match(output, /\b42\b/, "the command's output");
  assert.deepEqual(errors, []);
});

test("an attached image reaches the model", { skip, timeout: 60_000 }, async () => {
  const { page, errors } = await ui.openComposer();
  const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
  // The composer's own file input sits right before it.
  await page.locator("input[type=file]:has(+ .pw-composer)").first().setInputFiles([{ name: "dot.png", mimeType: "image/png", buffer: Buffer.from(png, "base64") }]);
  const input = composer(page);
  await input.fill("what is this");
  await input.press("Enter");
  await modelGot(`data:image/png;base64,${png}`);
  await runEnded(page);
  assert.deepEqual(errors, []);
});

test("@ completes a file of the project", { skip, timeout: 60_000 }, async () => {
  // The real index (T5.1): the project is a file root once the page picked it (T5.4).
  mkdirSync(join(ui.project, "src", "deep"), { recursive: true });
  writeFileSync(join(ui.project, "src", "deep", "widget.ts"), "export {};\n");
  writeFileSync(join(ui.project, "README.md"), "# readme\n");
  const { page, errors } = await ui.openComposer();
  const input = composer(page);
  await input.fill("look at @widg");
  await countUntil(page, "text=widget.ts", (n) => n > 0);
  await input.press("Enter");
  assert.match(await input.inputValue(), /@src\/deep\/widget\.ts/);
  await input.press("Enter");
  await modelGot("src/deep/widget.ts");
  await runEnded(page);
  assert.deepEqual(errors, []);
});

test("# quotes another session to the model", { skip, timeout: 60_000 }, async () => {
  // The quoted session: a real one, written by pi.
  const created = await ui.api("/api/agent/new", { body: { cwd: ui.project, type: "prompt", message: "apples are red" } });
  const { sessionId } = (await created.json()) as { sessionId: string };
  for (let i = 0; i < 200 && !ui.llm.requests.some((r) => JSON.stringify(r).includes("apples are red")); i++) await new Promise((r) => setTimeout(r, 50));
  await new Promise((r) => setTimeout(r, 1_000)); // the reply is written
  // Its automatic title lands first, so the name below is the last one.
  for (let i = 0; i < 100; i++) {
    const list = (await (await ui.api("/api/sessions?force=1")).json()) as { sessions: { id: string; name?: string }[] };
    if (list.sessions.find((s) => s.id === sessionId)?.name) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  // Named, so the # picker finds it by that name in the real session list.
  await ui.api(`/api/agent/${sessionId}`, { body: { type: "set_session_name", name: "fruit talk" } });
  const { page, errors } = await ui.openComposer();
  const input = composer(page);
  await input.fill("#fruit");
  await countUntil(page, "text=fruit talk", (n) => n > 0);
  await input.press("Enter");
  await input.fill("what colour were they?");
  await input.press("Enter");
  await modelGot("what colour were they?");
  const request = JSON.stringify(ui.llm.requests.findLast((r) => JSON.stringify(r).includes("what colour were they?")));
  assert.match(request, /<session-reference title=\\"fruit talk\\"/);
  assert.match(request, /apples are red/, "the quoted session's text");
  await runEnded(page);
  assert.deepEqual(errors, []);
});

test("/auto-compact switches pi's auto-compaction off", { skip, timeout: 60_000 }, async () => {
  const { page, errors } = await ui.openComposer();
  const input = composer(page);
  await input.fill("hello");
  await input.press("Enter");
  await runEnded(page);
  const sessionId = new URL(page.url()).searchParams.get("session");
  assert.ok(sessionId, "the page shows the new session");
  await input.fill("/auto-compact");
  await countUntil(page, "button:has-text('/auto-compact')", (n) => n > 0);
  await input.press("Enter");
  await input.press("Enter");
  let enabled: boolean | undefined = true;
  for (let i = 0; i < 100 && enabled !== false; i++) {
    const state = (await (await ui.api(`/api/agent/${sessionId}`)).json()) as { state?: { autoCompactionEnabled?: boolean } };
    enabled = state.state?.autoCompactionEnabled;
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.equal(enabled, false);
  assert.deepEqual(errors, []);
});
