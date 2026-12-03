// Acceptance of T4.3 and T7.2: Fork, Clone and Edit from here in the real UI
// on the real server and the system pi with a mock model, as in Pi Web: the
// sidebar's Fork (named copy, source untouched), Fork from a message (the
// copy's composer holds the message), /clone, and Edit from here (a new branch
// in the same session, through the bridge). Skipped without pi, Playwright or
// a build.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { skipE2e as skip, startUi, waitFor, type Page, type Ui } from "./e2e-support.ts";

let ui: Ui;

before(async () => {
  if (skip) return;
  ui = await startUi({ reply: (request) => (JSON.stringify(request).includes("You name chat sessions") ? ["Kettle plan"] : ["Sure"]) });
});

after(async () => {
  if (!skip) await ui.stop();
});

type Row = { id: string; name?: string; firstMessage: string; parentSessionId?: string };

async function sessions(): Promise<Row[]> {
  return ((await (await ui.api("/api/sessions?force=1")).json()) as { sessions: Row[] }).sessions;
}

async function until<T>(read: () => Promise<T>, ok: (value: T) => boolean, what: string): Promise<T> {
  let value: T | undefined;
  for (let i = 0; i < 150; i++) {
    value = await read();
    if (ok(value)) return value;
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.fail(`timed out waiting for ${what}: ${JSON.stringify(value)?.slice(0, 500)}`);
}

async function messageCount(id: string): Promise<number> {
  const detail = (await (await ui.api(`/api/sessions/${id}`)).json()) as { context?: { messages: unknown[] } };
  return detail.context?.messages.length ?? 0;
}

async function idle(id: string): Promise<void> {
  await until(async () => ((await (await ui.api("/api/agent/running")).json()) as { runningSessionIds?: string[] }).runningSessionIds ?? [], (ids) => !ids.includes(id), "the run's end");
}

async function rowAction(page: Page, title: string, item: string): Promise<void> {
  await page.locator(`[data-row-key]:has-text("${title}")`).first().hover();
  await page.locator(`[data-row-key]:has-text("${title}") [aria-label="More actions"]`).first().click();
  await page.locator(`[role="menuitem"]:has(span:text-is("${item}"))`).first().click();
}

const userMessage = (page: Page, text: string) => page.locator(`.pw-user-msg:has-text("${text}")`).first();

test("Fork and Clone as in Pi Web, in the real UI", { skip, timeout: 180_000 }, async () => {
  const { sessionId: source } = (await (await ui.api("/api/agent/new", { body: { cwd: ui.project, type: "prompt", message: "plan the kettle" } })).json()) as { sessionId: string };
  await until(sessions, (rows) => rows.find((r) => r.id === source)?.name === "Kettle plan", "the automatic title");
  await idle(source);
  await ui.api(`/api/agent/${source}`, { body: { type: "prompt", message: "and the second step" } });
  await until(() => messageCount(source), (n) => n === 4, "the second exchange");
  await idle(source);

  const { page, errors } = await ui.openComposer();
  await page.goto(new URL(`/?session=${source}`, ui.origin).href);
  await waitFor(page, (t) => t.includes("and the second step"), "the session's transcript");

  // The sidebar's Fork: a named copy beside the source, opened.
  await rowAction(page, "Kettle plan", "Fork");
  await waitFor(page, (t) => /Forked “Kettle plan · [0-9a-f]{4}”/.test(t), "the Fork's toast");
  const sidebarFork = (await until(sessions, (rows) => rows.some((r) => /^Kettle plan · [0-9a-f]{4}$/.test(r.name ?? "")), "the copy in the list")).find((r) => /^Kettle plan · /.test(r.name ?? ""))!;
  assert.equal(sidebarFork.parentSessionId, source);
  assert.equal(await messageCount(sidebarFork.id), 4);
  assert.equal(await messageCount(source), 4, "the source is as it was");

  // Fork from a message: the copy holds what came before it, its composer the message.
  await page.goto(new URL(`/?session=${source}`, ui.origin).href);
  await waitFor(page, (t) => t.includes("and the second step"), "the source again");
  await userMessage(page, "and the second step").hover();
  await userMessage(page, "and the second step").locator('button:has-text("New session")').click();
  const messageFork = await until(
    sessions,
    (rows) => rows.some((r) => r.parentSessionId === source && r.id !== sidebarFork.id),
    "the copy from the message",
  ).then((rows) => rows.find((r) => r.parentSessionId === source && r.id !== sidebarFork.id)!);
  await until(() => Promise.resolve(page.url()), (url) => url.includes(messageFork.id), "the copy opened");
  assert.equal(await messageCount(messageFork.id), 2);
  assert.equal(await page.locator("textarea").first().inputValue(), "and the second step");

  // /clone of the copy: a second copy of its branch, opened.
  const composer = page.locator("textarea").first();
  await composer.fill("/clone");
  await composer.press("Enter");
  const clone = await until(sessions, (rows) => rows.some((r) => r.parentSessionId === messageFork.id), "the clone").then((rows) => rows.find((r) => r.parentSessionId === messageFork.id)!);
  await until(() => Promise.resolve(page.url()), (url) => url.includes(clone.id), "the clone opened");
  assert.equal(await messageCount(clone.id), 2);

  // Edit from here in the source: the message goes to the composer, sent it continues from before it.
  await page.goto(new URL(`/?session=${source}`, ui.origin).href);
  await waitFor(page, (t) => t.includes("and the second step"), "the source once more");
  await userMessage(page, "and the second step").hover();
  await userMessage(page, "and the second step").locator('button[title="Edit from here — branches within this session"]').click();
  await until(() => composer.inputValue(), (value) => value === "and the second step", "the message in the composer");
  await composer.fill("and the other step");
  await composer.press("Enter");
  await waitFor(page, (t) => t.includes("and the other step"), "the edited message");
  const texts = async () => {
    const detail = (await (await ui.api(`/api/sessions/${source}`)).json()) as { context: { messages: { content: unknown }[] } };
    return detail.context.messages.map((m) => (typeof m.content === "string" ? m.content : (m.content as { text?: string }[])[0]?.text));
  };
  await until(texts, (list) => list.length === 4 && list[2] === "and the other step" && list[3] === "Sure", "the new branch");
  await idle(source);
  assert.deepEqual(errors, []);
});
