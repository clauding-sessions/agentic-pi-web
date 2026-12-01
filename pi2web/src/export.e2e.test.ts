// Acceptance of T4.4: Full history in the real UI opens pi's export, served
// sandboxed (S3). pi's scripts render it, but a script in it runs in an opaque
// origin: no cookie, no storage, and the API answers it nothing. Skipped
// without pi, Playwright or a build.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { skipE2e as skip, startUi, waitFor, type Page, type Ui } from "./e2e-support.ts";

/** The parts of Playwright this test uses beyond e2e-support's. */
interface ExportPage extends Page {
  context(): { waitForEvent(event: "page"): Promise<ExportPage> };
  on(event: "pageerror", listener: (e: Error) => void): void;
  on(event: "console", listener: (message: { type(): string; text(): string }) => void): void;
  evaluate<R>(fn: () => R | Promise<R>): Promise<R>;
  waitForLoadState(state: "load"): Promise<void>;
}

let ui: Ui;

before(async () => {
  if (skip) return;
  ui = await startUi({ reply: (request) => (JSON.stringify(request).includes("You name chat sessions") ? ["Kettle plan"] : ["Sure, <img src=x onerror=\"parent.hacked = 1\"> done"]) });
});

after(async () => {
  if (!skip) await ui.stop();
});

async function until<T>(read: () => Promise<T>, ok: (value: T) => boolean, what: string): Promise<T> {
  for (let i = 0; i < 150; i++) {
    const value = await read();
    if (ok(value)) return value;
    await new Promise((r) => setTimeout(r, 100));
  }
  return assert.fail(`timed out waiting for ${what}`);
}

test("Full history opens pi's export, whose scripts cannot reach the API", { skip, timeout: 120_000 }, async () => {
  const { sessionId } = (await (await ui.api("/api/agent/new", { body: { cwd: ui.project, type: "prompt", message: "plan the kettle" } })).json()) as { sessionId: string };
  await until(async () => ((await (await ui.api("/api/agent/running")).json()) as { runningSessionIds?: string[] }).runningSessionIds ?? [], (ids) => !ids.includes(sessionId), "the run's end");

  const { page, errors } = await ui.openComposer();
  await page.goto(new URL(`/?session=${sessionId}`, ui.origin).href);
  await waitFor(page, (t) => t.includes("Sure,") && t.includes("done"), "the session's transcript");

  const opened = (page as ExportPage).context().waitForEvent("page");
  await page.locator('button[aria-label="Full history"]').first().click();
  const exported = await opened;
  const violations: string[] = [];
  exported.on("console", (m) => {
    if (/Content Security Policy/i.test(m.text())) violations.push(m.text());
  });
  await exported.waitForLoadState("load");
  assert.match(exported.url(), new RegExp(`/api/sessions/${sessionId}/export\\?inline=1$`));
  // pi's scripts ran: they build the transcript from the embedded session.
  await waitFor(exported, (t) => t.includes("plan the kettle") && t.includes("done"), "the export's transcript");
  // pi's page needs nothing the policy forbids.
  assert.deepEqual(violations, []);

  const probe = await exported.evaluate(async () => {
    // Runs in the page; the test's TypeScript has no DOM types.
    const page = globalThis as unknown as { origin: string; document: { cookie: string }; localStorage: { length: number }; hacked?: number };
    const attempt = async (run: () => unknown) => {
      try {
        const value = await run();
        return `ok: ${String(value)}`;
      } catch (error) {
        return `refused: ${(error as Error).name}`;
      }
    };
    return {
      origin: page.origin,
      cookie: await attempt(() => page.document.cookie),
      storage: await attempt(() => page.localStorage.length),
      list: await attempt(async () => (await fetch("/api/sessions", { credentials: "include" })).status),
      prompt: await attempt(async () => (await fetch("/api/agent/x", { method: "POST", credentials: "include", headers: { "content-type": "application/json" }, body: "{}" })).status),
      remote: await attempt(async () => (await fetch("https://example.com/")).status),
      hacked: page.hacked ?? 0,
    };
  });
  assert.deepEqual(probe, {
    origin: "null",
    cookie: "refused: SecurityError",
    storage: "refused: SecurityError",
    list: "refused: TypeError",
    prompt: "refused: TypeError",
    remote: "refused: TypeError",
    hacked: 0,
  });
  assert.deepEqual(errors, []);
});
