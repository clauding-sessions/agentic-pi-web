/* eslint-disable @typescript-eslint/no-explicit-any -- the tests read JSON answers by path */
// Moving pi's leaf inside a session against the real system pi (T7.2): the
// bridge's command runs `ctx.navigateTree()`, so "Edit from here" continues
// from an earlier message on a new branch of the same session, and showing
// another branch moves pi there. A `session_before_tree` handler may say no or
// ask the user; pi's own refusal reaches the page; the model stays on the new
// branch; the command stays out of the list; without the bridge, a 503.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { TREE_COMMAND } from "@pi2web/bridge";
import { startMockLlm, writeMockAgentDir, type MockLlm } from "@pi2web/pi-rpc/testing";
import { BridgeHub } from "@pi2web/server";
import { realPiTestApp, skipWithoutPi as skip, type Call } from "@pi2web/server/testing";
import { MODULES } from "./modules.ts";

let llm: MockLlm;
let home: string;
/** While this file exists, the test extension cancels every tree move. */
let refuseMarker: string;
/** While this file exists, the test extension asks before every tree move. */
let askMarker: string;

before(async () => {
  if (skip) return;
  llm = await startMockLlm({ reply: () => ["Sure"] });
  home = mkdtempSync(join(tmpdir(), "p2w-tree-real-"));
  const agentDir = join(home, "agent");
  writeMockAgentDir(agentDir, llm.baseUrl);
  refuseMarker = join(home, "refuse-tree");
  askMarker = join(home, "ask-tree");
  mkdirSync(join(agentDir, "extensions"));
  writeFileSync(
    join(agentDir, "extensions", "refuse-tree.ts"),
    `import { existsSync } from "node:fs";
export default function (pi) {
  pi.on("session_before_tree", async (_event, ctx) => {
    if (existsSync(${JSON.stringify(refuseMarker)})) return { cancel: true };
    if (existsSync(${JSON.stringify(askMarker)}) && !(await ctx.ui.confirm("Leave this branch?", "Move to another point"))) return { cancel: true };
    return undefined;
  });
}
`,
  );
});
after(async () => {
  if (skip) return;
  await llm.close();
  rmSync(home, { recursive: true, force: true });
});

const json = async <R = Record<string, any>>(res: Response | Promise<Response>) => (await res).json() as Promise<R>;

async function settle(processes: { get(id: string): { running: boolean } | undefined }, id: string) {
  for (let i = 0; i < 200 && processes.get(id)?.running !== false; i++) await new Promise((r) => setTimeout(r, 50));
  for (let i = 0; i < 200 && processes.get(id)?.running; i++) await new Promise((r) => setTimeout(r, 50));
}

async function setup(t: { after(fn: () => unknown): void }) {
  const hub = await BridgeHub.start({ warn: () => {} });
  t.after(() => hub.close());
  return realPiTestApp(t, [...MODULES], home, join(home, "agent"), hub);
}

const texts = (detail: any) => detail.context.messages.map((m: any) => (typeof m.content === "string" ? m.content : m.content[0]?.text));

async function twoTurns(call: Call, processes: Parameters<typeof settle>[0]): Promise<string> {
  const { sessionId } = await json(call("/api/agent/new", { cwd: home, type: "prompt", message: "first question" }));
  await settle(processes, sessionId);
  await call(`/api/agent/${sessionId}`, { type: "prompt", message: "second question" });
  await settle(processes, sessionId);
  return sessionId;
}

test("real pi: Edit from here continues from an earlier message on a new branch; another branch shown moves pi there", { skip, timeout: 90_000 }, async (t) => {
  const { call, processes } = await setup(t);
  const id = await twoTurns(call, processes);
  const detail = await json(call(`/api/sessions/${id}`));
  assert.deepEqual(texts(detail), ["first question", "Sure", "second question", "Sure"]);
  const [, , secondUser] = detail.context.entryIds as string[];
  const oldLeaf = detail.leafId;

  // Edit from here on the second question: pi's leaf moves to its parent, the edited text goes out from there.
  const moved = await json(call(`/api/agent/${id}`, { type: "navigate_tree", targetId: secondUser }));
  assert.deepEqual(moved, { success: true, data: { cancelled: false } });
  await call(`/api/agent/${id}`, { type: "prompt", message: "second question, edited" });
  await settle(processes, id);
  const edited = await json(call(`/api/sessions/${id}`));
  assert.deepEqual(texts(edited), ["first question", "Sure", "second question, edited", "Sure"]);
  assert.notEqual(edited.leafId, oldLeaf);

  // Back to the first branch, as the branch navigator asks: pi continues it.
  assert.equal((await json(call(`/api/agent/${id}`, { type: "navigate_tree", targetId: oldLeaf }))).data.cancelled, false);
  await call(`/api/agent/${id}`, { type: "prompt", message: "third question" });
  await settle(processes, id);
  assert.deepEqual(texts(await json(call(`/api/sessions/${id}`))), ["first question", "Sure", "second question", "Sure", "third question", "Sure"]);
  assert.equal((llm.requests.at(-1) as any)?.messages?.some((m: any) => JSON.stringify(m.content).includes("edited")), false, "the model saw only this branch");
});

test("real pi: an extension's no, pi's refusal; the command is not listed and does nothing typed", { skip, timeout: 90_000 }, async (t) => {
  const { call, processes } = await setup(t);
  const id = await twoTurns(call, processes);
  const detail = await json(call(`/api/sessions/${id}`));
  const [firstUser] = detail.context.entryIds as string[];

  writeFileSync(refuseMarker, "");
  t.after(() => rmSync(refuseMarker, { force: true }));
  assert.deepEqual(await json(call(`/api/agent/${id}`, { type: "navigate_tree", targetId: firstUser })), { success: true, data: { cancelled: true } });
  assert.equal((await json(call(`/api/sessions/${id}`))).leafId, detail.leafId, "pi stayed");
  rmSync(refuseMarker);

  const unknown = await call(`/api/agent/${id}`, { type: "navigate_tree", targetId: "deadbeef" });
  assert.equal(unknown.status, 400);
  assert.match((await json(unknown)).error, /not found/);

  const commands = (await json(call(`/api/agent/${id}`, { type: "get_commands" }))).data.commands.map((c: any) => c.name);
  assert.ok(commands.length > 0);
  assert.equal(commands.includes(TREE_COMMAND), false);
  // Typed by hand the command finds no armed move and does nothing.
  await call(`/api/agent/${id}`, { type: "prompt", message: `/${TREE_COMMAND} ${"0".repeat(32)}` });
  assert.equal((await json(call(`/api/sessions/${id}`))).leafId, detail.leafId);
  assert.equal(existsSync(refuseMarker), false);
});

test("real pi: without the bridge the move is refused, not guessed", { skip, timeout: 60_000 }, async (t) => {
  const { call, processes } = realPiTestApp(t, [...MODULES], home, join(home, "agent"));
  const id = await twoTurns(call, processes);
  const [firstUser] = (await json(call(`/api/sessions/${id}`))).context.entryIds as string[];
  const res = await call(`/api/agent/${id}`, { type: "navigate_tree", targetId: firstUser });
  assert.equal(res.status, 503);
});

// Pi Web #1715: the model switched after a reply, then an earlier message edited and resent. The
// switch's model_change sat on the branch the resend left; the reopened session must keep the model.
test("real pi: a resend from an earlier message keeps the model the session runs, reopened too", { skip, timeout: 90_000 }, async (t) => {
  const { call, processes } = await setup(t);
  const id = await twoTurns(call, processes);
  await call(`/api/agent/${id}`, { type: "set_model", provider: "mock", modelId: "mock-think" });
  const [, , secondUser] = (await json(call(`/api/sessions/${id}`))).context.entryIds as string[];
  await call(`/api/agent/${id}`, { type: "navigate_tree", targetId: secondUser });
  await call(`/api/agent/${id}`, { type: "prompt", message: "second question, reworded" });
  await settle(processes, id);
  assert.equal((llm.requests.at(-1) as any)?.model, "mock-think");

  await processes.close(id);
  const reopened = await json(call(`/api/agent/${id}`, { type: "get_state" }));
  assert.deepEqual([reopened.data.model.provider, reopened.data.model.id], ["mock", "mock-think"]);
  assert.deepEqual(texts(await json(call(`/api/sessions/${id}`))), ["first question", "Sure", "second question, reworded", "Sure"]);
});

test("real pi: a session_before_tree dialog reaches the page; its answer decides the move", { skip, timeout: 90_000 }, async (t) => {
  const { call, processes } = await setup(t);
  const id = await twoTurns(call, processes);
  const detail = await json(call(`/api/sessions/${id}`));
  const [firstUser] = detail.context.entryIds as string[];
  writeFileSync(askMarker, "");
  t.after(() => rmSync(askMarker, { force: true }));
  const answer = async (confirmed: boolean) => {
    const proc = processes.get(id)!;
    for (let i = 0; i < 200 && proc.dialogs.size === 0; i++) await new Promise((r) => setTimeout(r, 25));
    const [request] = [...proc.dialogs.values()] as any[];
    assert.equal(request.title, "Leave this branch?");
    await call(`/api/agent/${id}`, { type: "extension_ui_response", id: request.id, confirmed });
  };
  // An earlier Stop does not answer it.
  await call(`/api/agent/${id}`, { type: "abort" });
  const refused = call(`/api/agent/${id}`, { type: "navigate_tree", targetId: firstUser });
  await answer(false);
  assert.deepEqual(await json(refused), { success: true, data: { cancelled: true } });
  assert.equal((await json(call(`/api/sessions/${id}`))).leafId, detail.leafId);
  const accepted = call(`/api/agent/${id}`, { type: "navigate_tree", targetId: firstUser });
  await answer(true);
  assert.deepEqual(await json(accepted), { success: true, data: { cancelled: false } });
  assert.notEqual((await json(call(`/api/sessions/${id}`))).leafId, detail.leafId);
});
