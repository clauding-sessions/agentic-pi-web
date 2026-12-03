// Acceptance of T7.4's tool presets in the real UI on the real server and the
// system pi with a mock model: Read-only chosen in a new composer starts the
// session with pi's read-only tools; switching to Chat only starts pi again,
// the page reconnects, and the next run sends no tools and the project's
// AGENTS.md alone as the system prompt. Skipped without pi, Playwright or a build.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { countUntil, runEnded, skipE2e as skip, startUi, waitFor, type Ui } from "./e2e-support.ts";

let ui: Ui;

type Request = { tools?: { function?: { name: string }; name?: string }[]; messages?: { role: string; content?: unknown }[] };
const toolsOf = (request: unknown) => ((request as Request).tools ?? []).map((t) => t.function?.name ?? t.name ?? "").sort();
const systemOf = (request: unknown) => {
  const content = (request as Request).messages?.find((m) => m.role === "system" || m.role === "developer")?.content;
  return typeof content === "string" ? content : JSON.stringify(content);
};

before(async () => {
  if (skip) return;
  ui = await startUi({ reply: () => ["Noted."] });
  writeFileSync(join(ui.project, "AGENTS.md"), "Reply in one line.");
  await ui.api("/api/cwd/validate", { body: { cwd: ui.project } });
});

after(async () => {
  if (!skip) await ui.stop();
});

test("Read-only starts the session with read-only tools; Chat only sends none and the context file alone", { skip, timeout: 120_000 }, async () => {
  const { page, errors } = await ui.openComposer();
  const choose = async (label: string) => {
    const option = `button:has(span:text-is("${label}"))`;
    await countUntil(page, "button[aria-label='Change tool preset']", (n) => n > 0);
    // The composer ignores a click just after a run ends (isRunEndStrayClick): open the menu until it shows.
    for (let i = 0; i < 10 && (await page.locator(option).count()) === 0; i++) {
      await page.locator("button[aria-label='Change tool preset']").first().click();
      await countUntil(page, option, (n) => n > 0);
    }
    await page.locator(option).first().click();
  };
  const send = async (text: string, count: number) => {
    const input = page.locator("textarea").first();
    await input.fill(text);
    await input.press("Enter");
    await waitFor(page, (t) => t.split("Noted.").length > count, "the reply");
    await runEnded(page);
  };

  await choose("read-only");
  await send("look around", 1);
  const builtins = ["bash", "edit", "find", "grep", "ls", "read", "write"];
  assert.deepEqual(toolsOf(ui.llm.requests.at(-1)).filter((name) => builtins.includes(name)), ["find", "grep", "ls", "read"]);
  const sessionId = new URL(page.url()).searchParams.get("session");
  assert.ok(sessionId);
  const detail = (await (await ui.api(`/api/sessions/${sessionId}`)).json()) as { toolNames?: string[] };
  assert.deepEqual(detail.toolNames, ["read", "grep", "find", "ls"]);

  await choose("chat-only");
  for (let i = 0; i < 100; i++) {
    const answer = (await (await ui.api(`/api/sessions/${sessionId}`)).json()) as { toolNames?: string[] };
    if (answer.toolNames?.length === 0) break;
    assert.ok(i < 99, "Chat only was not recorded");
    await new Promise((r) => setTimeout(r, 100));
  }
  await send("and now?", 2);
  assert.deepEqual(toolsOf(ui.llm.requests.at(-1)), []);
  assert.equal(systemOf(ui.llm.requests.at(-1)), "Reply in one line.");
  assert.deepEqual(errors, []);
});
