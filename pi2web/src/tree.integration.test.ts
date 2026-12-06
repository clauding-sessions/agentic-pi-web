/* eslint-disable @typescript-eslint/no-explicit-any -- the tests read JSON answers by path */
// Moving pi's leaf inside a session against the real system pi (T7.2): the
// bridge's command runs pi's navigateTree, the next prompt continues from
// there, a `session_before_tree` handler can say no, and the command stays
// the server's own.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { startMockLlm, writeMockAgentDir, type MockLlm } from "@pi2web/pi-rpc/testing";
import { realPiTestApp, skipWithoutPi as skip } from "@pi2web/server/testing";
import { MODULES } from "./modules.ts";

let llm: MockLlm;
let home: string;
/** While this file exists, the test extension cancels every move in the tree. */
let refuseMarker: string;

before(async () => {
  if (skip) return;
  llm = await startMockLlm({ reply: () => ["Sure"] });
  home = mkdtempSync(join(tmpdir(), "p2w-tree-real-"));
  const agentDir = join(home, "agent");
  writeMockAgentDir(agentDir, llm.baseUrl);
  refuseMarker = join(home, "refuse-tree");
  mkdirSync(join(agentDir, "extensions"));
  writeFileSync(
    join(agentDir, "extensions", "refuse-tree.ts"),
    `import { existsSync } from "node:fs";
export default function (pi) {
  pi.on("session_before_tree", () => (existsSync(${JSON.stringify(refuseMarker)}) ? { cancel: true } : undefined));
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

const texts = (detail: any) => detail.context.messages.map((m: any) => (typeof m.content === "string" ? m.content : m.content[0]?.text));

test("real pi: the leaf moves to an earlier entry, the next prompt branches from there, and back", { skip, timeout: 90_000 }, async (t) => {
  const { call, processes } = realPiTestApp(t, [...MODULES], home, join(home, "agent"));
  const { sessionId: id } = await json(call("/api/agent/new", { cwd: home, type: "prompt", message: "first" }));
  await settle(processes, id);
  await call(`/api/agent/${id}`, { type: "prompt", message: "second" });
  await settle(processes, id);
  const before = await json(call(`/api/sessions/${id}`));
  const [, firstReply, , secondReply] = before.context.entryIds as string[];
  assert.equal(before.leafId, secondReply);

  const moved = await json(call(`/api/agent/${id}`, { type: "navigate_tree", targetId: firstReply }));
  assert.deepEqual(moved, { success: true, data: { cancelled: false } });
  const there = await json(call(`/api/sessions/${id}`));
  assert.equal(there.leafId, firstReply);
  assert.deepEqual(texts(there), ["first", "Sure"]);

  await call(`/api/agent/${id}`, { type: "prompt", message: "other" });
  await settle(processes, id);
  const branched = await json(call(`/api/sessions/${id}`));
  assert.deepEqual(texts(branched), ["first", "Sure", "other", "Sure"]);
  // The branch left behind stays in the file.
  assert.match(readFileSync(processes.get(id)!.sessionFile!, "utf8"), /"second"/);

  assert.deepEqual((await json(call(`/api/agent/${id}`, { type: "navigate_tree", targetId: secondReply }))).data, { cancelled: false });
  assert.deepEqual(texts(await json(call(`/api/sessions/${id}`))), ["first", "Sure", "second", "Sure"]);

  // pi's own refusal reaches the page.
  const unknown = await call(`/api/agent/${id}`, { type: "navigate_tree", targetId: "deadbeef" });
  assert.equal(unknown.status, 400);
  assert.match((await json(unknown)).error, /not found/);
  assert.equal((await call(`/api/agent/${id}`, { type: "navigate_tree", targetId: "../x" })).status, 400);
});

test("real pi: a message resent from an earlier entry runs on, and a reopened session continues on, the model the session runs now (#1715)", { skip, timeout: 90_000 }, async (t) => {
  const { call, processes } = realPiTestApp(t, [...MODULES], home, join(home, "agent"));
  const { sessionId: id } = await json(call("/api/agent/new", { cwd: home, type: "prompt", message: "one", provider: "mock", modelId: "mock-1" }));
  await settle(processes, id);
  await call(`/api/agent/${id}`, { type: "prompt", message: "two" });
  await settle(processes, id);
  assert.equal((await call(`/api/agent/${id}`, { type: "set_model", provider: "mock", modelId: "mock-think" })).status, 200);
  const entries = () => readFileSync(processes.get(id)!.sessionFile!, "utf8").trim().split("\n").map((line) => JSON.parse(line));
  const secondUser = entries().filter((e) => e.type === "message" && e.message.role === "user")[1];
  const changes = () => entries().filter((e) => e.type === "model_change").length;
  const before = changes();
  // The composer's edit: move to the message being edited (pi's leaf goes to its parent), then send it again.
  assert.deepEqual((await json(call(`/api/agent/${id}`, { type: "navigate_tree", targetId: secondUser.id }))).data, { cancelled: false });
  assert.equal(changes(), before, "the bridge's command starts no run and records nothing");
  await call(`/api/agent/${id}`, { type: "prompt", message: "two, reworded" });
  await settle(processes, id);

  const byId = new Map(entries().map((e) => [e.id, e]));
  const branch: any[] = [];
  for (let entry = entries().at(-1); entry; entry = entry.parentId ? byId.get(entry.parentId) : undefined) branch.unshift(entry);
  const lastUser = branch.findLast((e) => e.type === "message" && e.message.role === "user");
  assert.equal(lastUser.message.content[0]?.text ?? lastUser.message.content, "two, reworded");
  // The switch's model_change stays on the branch left behind; pi records the model with the response,
  // and on resume reads it from there.
  assert.equal(branch.findLast((e) => e.type === "message" && e.message.role === "assistant").message.model, "mock-think");
  await processes.close(id);
  const reopened = await json(call(`/api/agent/${id}`, { type: "get_state" }));
  assert.equal(`${reopened.data.model.provider}/${reopened.data.model.id}`, "mock/mock-think");
});

test("real pi: with summarize, pi writes a summary of the branch left behind (T7.2/1)", { skip, timeout: 90_000 }, async (t) => {
  const { call, processes } = realPiTestApp(t, [...MODULES], home, join(home, "agent"));
  const { sessionId: id } = await json(call("/api/agent/new", { cwd: home, type: "prompt", message: "first" }));
  await settle(processes, id);
  await call(`/api/agent/${id}`, { type: "prompt", message: "second" });
  await settle(processes, id);
  const [, firstReply] = (await json(call(`/api/sessions/${id}`))).context.entryIds as string[];
  const moved = await json(call(`/api/agent/${id}`, { type: "navigate_tree", targetId: firstReply, summarize: true }));
  assert.deepEqual(moved.data, { cancelled: false });
  const summary = readFileSync(processes.get(id)!.sessionFile!, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line)).find((entry) => entry.type === "branch_summary");
  assert.ok(summary, "pi wrote a branch_summary entry");
  assert.equal(summary.parentId, firstReply);
  assert.equal((await call(`/api/agent/${id}`, { type: "navigate_tree", targetId: firstReply, summarize: "yes" })).status, 400);
});

test("real pi: a session_before_tree handler keeps the leaf where it is", { skip, timeout: 90_000 }, async (t) => {
  const { call, processes } = realPiTestApp(t, [...MODULES], home, join(home, "agent"));
  const { sessionId: id } = await json(call("/api/agent/new", { cwd: home, type: "prompt", message: "first" }));
  await settle(processes, id);
  await call(`/api/agent/${id}`, { type: "prompt", message: "second" });
  await settle(processes, id);
  const before = await json(call(`/api/sessions/${id}`));
  writeFileSync(refuseMarker, "");
  t.after(() => rmSync(refuseMarker, { force: true }));
  const refused = await json(call(`/api/agent/${id}`, { type: "navigate_tree", targetId: before.context.entryIds[1] }));
  assert.deepEqual(refused.data, { cancelled: true });
  assert.equal((await json(call(`/api/sessions/${id}`))).leafId, before.leafId);
});

test("real pi: the bridge's command is not listed and cannot be sent from the composer", { skip, timeout: 60_000 }, async (t) => {
  const { call, processes } = realPiTestApp(t, [...MODULES], home, join(home, "agent"));
  const { sessionId: id } = await json(call("/api/agent/new", { cwd: home, type: "prompt", message: "first" }));
  await settle(processes, id);
  const listed = await json(call(`/api/agent/${id}`, { type: "get_commands" }));
  assert.ok(Array.isArray(listed.data.commands));
  assert.equal(listed.data.commands.some((c: any) => String(c.name).startsWith("pi2web")), false);
  for (const message of ["/pi2web-bridge", `/pi2web-bridge ${"0".repeat(32)}`]) {
    assert.equal((await call(`/api/agent/${id}`, { type: "prompt", message })).status, 400, message);
  }
  assert.equal(llm.requests.filter((r: any) => JSON.stringify(r).includes("pi2web-bridge")).length, 0);
});
