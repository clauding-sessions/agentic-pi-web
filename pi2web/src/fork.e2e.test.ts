// Acceptance of T4.3: Fork and Clone in the real UI on the real server and the
// system pi with a mock model, as in Pi Web: the sidebar's Fork (named copy,
// source untouched), Fork from a message (the copy's composer holds the
// message), /clone; and Edit from here (T7.2), a branch inside the session
// through the bridge. Skipped without pi, Playwright or a build.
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
  for (let i = 0; i < 150; i++) {
    const value = await read();
    if (ok(value)) return value;
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.fail(`timed out waiting for ${what}`);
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
  assert.deepEqual(errors, []);
});

test("Edit from here branches inside the session, in the real UI (T7.2)", { skip, timeout: 120_000 }, async () => {
  const { sessionId } = (await (await ui.api("/api/agent/new", { body: { cwd: ui.project, type: "prompt", message: "boil water" } })).json()) as { sessionId: string };
  await idle(sessionId);
  await ui.api(`/api/agent/${sessionId}`, { body: { type: "prompt", message: "add tea" } });
  await until(() => messageCount(sessionId), (n) => n === 4, "the second exchange");
  await idle(sessionId);

  const { page, errors } = await ui.openComposer();
  await page.goto(new URL(`/?session=${sessionId}`, ui.origin).href);
  await waitFor(page, (t) => t.includes("add tea"), "the transcript");
  await userMessage(page, "add tea").hover();
  await userMessage(page, "add tea").locator('button[title^="Edit from here"]:not([disabled])').click();
  const composer = page.locator("textarea").first();
  await composer.fill("add coffee");
  await composer.press("Enter");
  await waitFor(page, (t) => t.includes("add coffee"), "the edited prompt");
  await idle(sessionId);

  type Entry = { type: string; parentId: string | null; message?: { role: string; content: unknown } };
  const tree = (await (await ui.api(`/api/agent/${sessionId}`, { body: { type: "get_entries" } })).json()) as { data: { entries: Entry[] } };
  const users = tree.data.entries.filter((e) => e.type === "message" && e.message?.role === "user");
  assert.equal(users.length, 3, "both versions of the second prompt are in the one session");
  assert.equal(users[1]!.parentId, users[2]!.parentId, "the edit is a sibling of the original");
  assert.equal(await messageCount(sessionId), 4, "the branch shown: the first exchange and the edited one");
  assert.deepEqual(errors, []);
});
