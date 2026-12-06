// Acceptance of T7.4's tool permissions in the real UI on the real server and
// the system pi with a mock model: `rm -rf` asks in the browser (pi's dialog),
// Deny keeps the folder, and Settings › Permissions saves a rule for the
// project (T7.4/1) that blocks the next one without asking. Skipped without pi, Playwright or a build.
import assert from "node:assert/strict";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { skipE2e as skip, startUi, waitFor, type Ui } from "./e2e-support.ts";

let ui: Ui;

type Message = { role: string; content?: unknown; isError?: boolean };
const lastText = (request: unknown) => {
  const last = (request as { messages?: Message[] }).messages?.at(-1);
  return { role: last?.role, text: typeof last?.content === "string" ? last.content : JSON.stringify(last?.content ?? "") };
};

before(async () => {
  if (skip) return;
  ui = await startUi({
    reply: (request) => {
      const last = lastText(request);
      if (last.role === "tool") return ["Finished."];
      const command = last.text.match(/run (.+?)"?$/)?.[1];
      return command ? { toolCalls: [{ name: "bash", arguments: { command } }] } : ["Sure"];
    },
  });
  await ui.api("/api/cwd/validate", { body: { cwd: ui.project } });
});

after(async () => {
  if (!skip) await ui.stop();
});

const toolResults = async (id: string): Promise<Message[]> =>
  (((await (await ui.api(`/api/sessions/${id}`)).json()) as { context?: { messages: Message[] } }).context?.messages ?? []).filter((m) => m.role === "toolResult");

test("rm -rf asks in the browser; Deny keeps the folder; a saved deny rule blocks unasked", { skip, timeout: 180_000 }, async () => {
  mkdirSync(join(ui.project, "build"), { recursive: true });
  const { sessionId } = (await (await ui.api("/api/agent/new", { body: { cwd: ui.project, type: "prompt", message: "run rm -rf build" } })).json()) as { sessionId: string };
  const { page, errors } = await ui.openComposer();
  await page.goto(new URL(`/?session=${sessionId}`, ui.origin).href);
  await waitFor(page, (t) => t.includes("Allow bash?") && t.includes("rm -rf build"), "the permission dialog");
  await page.locator('[data-extension-option]:has-text("Deny")').first().click();
  await waitFor(page, (t) => t.includes("Finished."), "the answer after the denied call");
  assert.match(JSON.stringify((await toolResults(sessionId))[0]?.content), /The user denied this tool call/);
  assert.ok(existsSync(join(ui.project, "build")));

  await page.locator("button[aria-label='Settings']").first().click();
  await page.locator('[role="dialog"][aria-label="Settings"] button:has-text("Permissions")').first().click();
  await page.locator('button:has-text("Add rule")').first().click();
  await page.locator(".permissions-rule-pattern").last().fill("rm -*r*");
  await page.locator(".permissions-rule-project").last().fill(ui.project);
  await page.locator(".permissions-rule-action").last().selectOption("deny");
  await page.locator('button:has-text("Save")').first().click();
  for (let i = 0; i < 100; i++) {
    const body = (await (await ui.api("/api/tool-permissions")).json()) as { settings: { rules: { pattern?: string; action: string; project?: string }[] } };
    if (body.settings.rules.some((rule) => rule.pattern === "rm -*r*" && rule.action === "deny" && rule.project === ui.project)) break;
    assert.ok(i < 99, "the rule was not saved");
    await new Promise((r) => setTimeout(r, 100));
  }
  await page.locator("[aria-label='Close']").first().click();

  await ui.api(`/api/agent/${sessionId}`, { body: { type: "prompt", message: "run rm -rf build" } });
  for (let i = 0; (await toolResults(sessionId)).length < 2; i++) {
    assert.ok(i < 300, "the second call never ended");
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.match(JSON.stringify((await toolResults(sessionId))[1]?.content), /A Pi2Web permission rule blocks this call/);
  assert.ok(existsSync(join(ui.project, "build")));
  assert.deepEqual(errors, []);
});
