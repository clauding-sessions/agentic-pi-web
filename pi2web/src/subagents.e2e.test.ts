// Acceptance of T7.3's subagents in the real UI on the real server and the
// system pi with a mock model: with the switch on, the model's `Agent` call
// runs a child session, its card in the parent's chat opens the child's chat
// in the side panel, and the child shows in the session list under its
// parent. Skipped without pi, Playwright or a build.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { skipE2e as skip, startUi, waitFor, type Ui } from "./e2e-support.ts";

let ui: Ui;

type Message = { role: string; content?: unknown };
const lastText = (request: unknown) => {
  const last = (request as { messages?: Message[] }).messages?.at(-1);
  return { role: last?.role, text: typeof last?.content === "string" ? last.content : JSON.stringify(last?.content ?? "") };
};

before(async () => {
  if (skip) return;
  ui = await startUi({
    reply: (request) => {
      if (JSON.stringify(request).includes("Explore the codebase to answer")) return ["The kettle is in the kitchen."];
      const last = lastText(request);
      if (last.role === "tool") return ["Done looking."];
      if (last.text.includes("find the kettle")) return { toolCalls: [{ name: "Agent", arguments: { subagent_type: "explore", prompt: "Where is the kettle?", description: "Find the kettle" } }] };
      return ["Sure"];
    },
  });
  mkdirSync(join(ui.home, ".pi", "agent", "agents"), { recursive: true });
  writeFileSync(join(ui.home, ".pi", "agent", "agents", "settings.json"), JSON.stringify({ version: 1, builtInEnabled: true }));
});

after(async () => {
  if (!skip) await ui.stop();
});

async function until<T>(read: () => Promise<T>, ok: (value: T) => boolean, what: string): Promise<T> {
  for (let i = 0; i < 300; i++) {
    const value = await read();
    if (ok(value)) return value;
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.fail(`timed out waiting for ${what}`);
}

test("an Agent call runs a child whose chat opens from its card", { skip, timeout: 180_000 }, async () => {
  const { sessionId: parent } = (await (await ui.api("/api/agent/new", { body: { cwd: ui.project, type: "prompt", message: "find the kettle" } })).json()) as { sessionId: string };
  await until(
    async () => ((await (await ui.api(`/api/sessions/${parent}`)).json()) as { context?: { messages: Message[] } }).context?.messages ?? [],
    (messages) => messages.some((m) => m.role === "assistant" && JSON.stringify(m.content).includes("Done looking.")),
    "the parent's answer after the subagent",
  );
  const rows = ((await (await ui.api("/api/sessions?force=1")).json()) as { sessions: { id: string; name?: string; relation?: { kind: string; parentSessionId?: string; status?: string } }[] }).sessions;
  const child = rows.find((s) => s.relation?.kind === "subagent");
  assert.deepEqual([child?.name, child?.relation?.parentSessionId, child?.relation?.status], ["Find the kettle", parent, "completed"]);

  const { page, errors } = await ui.openComposer();
  await page.goto(new URL(`/?session=${parent}`, ui.origin).href);
  await waitFor(page, (t) => t.includes("Done looking."), "the parent's transcript");
  // The finished turn folds its tool calls into a summary line; the Agents button counts the child.
  await page.locator("text=1 tool call").first().click();
  await page.locator('button[aria-label="View sub-agent work in side panel"]').first().click();
  await waitFor(page, (t) => t.includes("The kettle is in the kitchen."), "the child's chat in the side panel");
  assert.deepEqual(errors, []);
});
