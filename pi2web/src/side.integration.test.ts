/* eslint-disable @typescript-eslint/no-explicit-any -- the tests read JSON answers by path */
// Side chats against the real system pi (T7.3, Pi Web's ADR 0007): pi copies
// the parent's active branch, the copy's bridge writes the side entry and the
// boundary, and the side chat then runs with only the parent's read-mostly
// tools and no MCP server; its first question names it.
import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { startMockLlm, writeMockAgentDir, type MockLlm } from "@pi2web/pi-rpc/testing";
import { realPiTestApp, skipWithoutPi as skip } from "@pi2web/server/testing";
import { MODULES } from "./modules.ts";

let llm: MockLlm;
let home: string;

before(async () => {
  if (skip) return;
  llm = await startMockLlm({ reply: () => ["Sure"] });
  home = mkdtempSync(join(tmpdir(), "p2w-side-real-"));
  writeMockAgentDir(join(home, "agent"), llm.baseUrl);
  // An extension's tool: the parent has it, a side chat must not.
  mkdirSync(join(home, "agent", "extensions"));
  writeFileSync(
    join(home, "agent", "extensions", "kettle-tool.ts"),
    `export default function (pi) {
  pi.registerTool({ name: "kettle_tool", label: "Kettle", description: "Boils water", parameters: { type: "object", properties: {} }, execute: async () => ({ content: [{ type: "text", text: "boiled" }] }) });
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

const entriesOf = (file: string) => readFileSync(file, "utf8").trim().split("\n").map((line) => JSON.parse(line));
const toolNames = (request: any) => (request.tools ?? []).map((tool: any) => tool.function?.name ?? tool.name).sort();
const texts = (detail: any) => detail.context.messages.map((m: any) => (typeof m.content === "string" ? m.content : m.content[0]?.text));

test("real pi: a side chat holds the parent's branch, keeps only its read tools, and is named by its first question", { skip, timeout: 120_000 }, async (t) => {
  const { call, processes } = realPiTestApp(t, [...MODULES], home, join(home, "agent"));
  const { sessionId: parent } = await json(call("/api/agent/new", { cwd: home, type: "prompt", message: "first" }));
  await settle(processes, parent);
  await call(`/api/agent/${parent}`, { type: "prompt", message: "second" });
  await settle(processes, parent);
  const parentTools = toolNames(llm.requests.at(-1));
  assert.ok(parentTools.includes("edit") && parentTools.includes("read") && parentTools.includes("kettle_tool"), parentTools.join());
  // The parent's pi moves back to the first reply: the side chat starts there, not at the file's end.
  const before = await json(call(`/api/sessions/${parent}`));
  await call(`/api/agent/${parent}`, { type: "navigate_tree", targetId: before.context.entryIds[1] });

  const made = await json(call(`/api/sessions/${parent}/fork`, { side: true }));
  assert.equal(made.session.relation.kind, "side");
  assert.equal(made.session.relation.parentSessionId, parent);
  const side = made.sessionId as string;
  assert.equal(processes.get(side), undefined, "stopped after setup, so it starts with its own tools");
  const listed = (await json(call("/api/sessions?force=1"))).sessions.find((s: any) => s.id === side);
  assert.deepEqual(listed.relation, { kind: "side", parentSessionId: parent });

  const detail = await json(call(`/api/sessions/${side}`));
  assert.deepEqual(texts(detail).slice(0, 2), ["first", "Sure"]);
  assert.equal(detail.info.name, "Side chat");
  const file = detail.filePath as string;
  const meta = entriesOf(file).find((e) => e.type === "custom" && e.customType === "pi-web:side");
  assert.deepEqual([...meta.data.tools].sort(), parentTools.filter((name: string) => ["read", "bash", "grep", "find", "ls"].includes(name)));
  const boundary = entriesOf(file).at(-1);
  assert.equal(boundary.customType, "pi-web:side-boundary");
  assert.equal(boundary.display, false);

  await call(`/api/agent/${side}`, { type: "prompt", message: "what about the lid?\nand more" });
  await settle(processes, side);
  const request = llm.requests.at(-1) as any;
  assert.deepEqual(toolNames(request), [...meta.data.tools].sort());
  assert.ok(JSON.stringify(request.messages).includes("[Side chat] This is a note from the app"));
  for (let i = 0; i < 50 && (await json(call(`/api/sessions/${side}`))).info.name === "Side chat"; i++) await new Promise((r) => setTimeout(r, 100));
  assert.equal((await json(call(`/api/sessions/${side}`))).info.name, "what about the lid?");
  // A side chat does not nest, nor is it copied.
  assert.equal((await call(`/api/sessions/${side}/fork`, { side: true })).status, 409);
  assert.equal((await call(`/api/sessions/${side}/fork`, {})).status, 409);
});

test("real pi: a side chat asked about a selection takes it as its name; damaged metadata is never opened with full tools", { skip, timeout: 90_000 }, async (t) => {
  const { call, processes } = realPiTestApp(t, [...MODULES], home, join(home, "agent"));
  const { sessionId: parent } = await json(call("/api/agent/new", { cwd: home, type: "prompt", message: "first" }));
  await settle(processes, parent);
  const made = await json(call(`/api/sessions/${parent}/fork`, { side: true, name: "the kettle's lid\nsecond line" }));
  const detail = await json(call(`/api/sessions/${made.sessionId}`));
  assert.equal(detail.info.name, "the kettle's lid");

  const file = detail.filePath as string;
  const lines = readFileSync(file, "utf8");
  rmSync(file);
  appendFileSync(file, lines.replace('"version":1,"parentSessionId"', '"version":2,"parentSessionId"'));
  const opened = await call(`/api/agent/${made.sessionId}`, { type: "prompt", message: "hello" });
  assert.equal(opened.status, 409);
  assert.match((await json(opened)).error, /side chat/);
});
