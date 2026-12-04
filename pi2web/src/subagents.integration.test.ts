/* eslint-disable @typescript-eslint/no-explicit-any -- the tests read JSON answers and model requests by path */
// Subagents against the real system pi (T7.3): the parent's bridge registers
// `Agent` while Settings allows it, the server starts the child as a session
// of its own with the profile's tools and prompt, the result goes back as the
// tool's answer and into the child's file, a background run reports to its
// parent by itself, and a reopened child keeps its profile's limits.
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
const agentDir = () => join(home, "agent");

const systemOf = (request: any): string => request.messages?.find((m: any) => m.role === "system")?.content ?? "";
const lastOf = (request: any): any => request.messages?.at(-1);
const textOf = (message: any): string => (typeof message?.content === "string" ? message.content : (message?.content ?? []).map((p: any) => p.text ?? "").join(""));
const toolNames = (request: any): string[] => (request.tools ?? []).map((tool: any) => tool.function?.name ?? tool.name).sort();
const isChild = (request: any) => systemOf(request).includes("Explore the codebase to answer");

before(async () => {
  if (skip) return;
  llm = await startMockLlm({
    reply: (request: any) => {
      const last = lastOf(request);
      if (isChild(request)) return last?.role === "user" && textOf(last).includes("more") ? ["Still here"] : ["Found", " it"];
      if (last?.role === "tool") return ["Done"];
      const text = textOf(last);
      if (text.includes("background subagent's report")) return ["Thanks"];
      if (text === "delegate") return { toolCalls: [{ name: "Agent", arguments: { subagent_type: "explore", prompt: "look around", description: "Look around" } }] };
      if (text === "delegate later") return { toolCalls: [{ name: "Agent", arguments: { subagent_type: "explore", prompt: "look later", description: "Later", run_in_background: true } }] };
      if (text.startsWith("collect ")) return { toolCalls: [{ name: "get_subagent_result", arguments: { agent_id: text.slice(8) } }] };
      return ["Hi"];
    },
  });
  home = mkdtempSync(join(tmpdir(), "p2w-subagent-real-"));
  writeMockAgentDir(agentDir(), llm.baseUrl);
  // An extension's tool: the parent has it, an explore child must not.
  mkdirSync(join(agentDir(), "extensions"));
  writeFileSync(
    join(agentDir(), "extensions", "kettle-tool.ts"),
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

const json = async (res: Response | Promise<Response>): Promise<any> => (await res).json();
const entriesOf = (file: string) => readFileSync(file, "utf8").trim().split("\n").map((line) => JSON.parse(line));
const switchOn = (on: boolean) => {
  mkdirSync(join(agentDir(), "agents"), { recursive: true });
  writeFileSync(join(agentDir(), "agents", "settings.json"), JSON.stringify({ version: 1, builtInEnabled: on }));
};

async function until<T>(read: () => T | Promise<T>, what: string, ms = 30_000): Promise<NonNullable<T>> {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 100))) {
    const value = await read();
    if (value) return value as NonNullable<T>;
  }
  throw new Error(`timed out waiting for ${what}`);
}

async function settle(processes: { get(id: string): { running: boolean } | undefined }, id: string) {
  for (let i = 0; i < 200 && processes.get(id)?.running !== false; i++) await new Promise((r) => setTimeout(r, 50));
  for (let i = 0; i < 600 && processes.get(id)?.running; i++) await new Promise((r) => setTimeout(r, 50));
}

test("real pi: with subagents off the parent has no Agent tool", { skip, timeout: 60_000 }, async (t) => {
  switchOn(false);
  const { call, processes } = realPiTestApp(t, [...MODULES], home, agentDir());
  const { sessionId } = await json(call("/api/agent/new", { cwd: home, type: "prompt", message: "hello" }));
  await settle(processes, sessionId);
  const tools = toolNames(llm.requests.at(-1));
  assert.ok(tools.includes("kettle_tool") && !tools.includes("Agent"), tools.join());
});

test("real pi: a foreground Agent call runs the profile in a child session and answers with its result", { skip, timeout: 120_000 }, async (t) => {
  switchOn(true);
  const { call, processes } = realPiTestApp(t, [...MODULES], home, agentDir());
  const { sessionId: parent } = await json(call("/api/agent/new", { cwd: home, type: "prompt", message: "delegate" }));
  await settle(processes, parent);
  const parentRequest = llm.requests.find((r: any) => textOf(lastOf(r)) === "delegate") as any;
  assert.ok(toolNames(parentRequest).includes("Agent"), toolNames(parentRequest).join());
  assert.match(parentRequest.tools.find((tool: any) => (tool.function?.name ?? tool.name) === "Agent").function.description, /- explore: Quickly inspect/);

  const childRequest = llm.requests.find(isChild) as any;
  assert.deepEqual(toolNames(childRequest), ["find", "grep", "ls", "read"], "the explore profile's tools only");
  assert.equal(textOf(lastOf(childRequest)), "look around");

  const detail = await json(call(`/api/sessions/${parent}`));
  const result = detail.context.messages.find((m: any) => m.role === "toolResult");
  const childId = result.details.sessionId as string;
  assert.equal(result.details.kind, "pi-web-subagent");
  assert.equal(result.details.status, "completed");
  assert.equal(result.content[0].text, `Subagent ${childId} completed.\n\nFound it`);

  const listed = (await json(call("/api/sessions?force=1"))).sessions.find((s: any) => s.id === childId);
  assert.deepEqual(listed.relation, { kind: "subagent", parentSessionId: parent, profile: "explore", description: "Look around", status: "completed" });
  assert.equal(listed.name, "Look around");
  const types = entriesOf(listed.path).filter((e) => e.type === "custom").map((e) => `${e.customType}:${e.data.status ?? ""}`);
  assert.deepEqual(types, ["pi-web:subagent:", "pi-web:subagent-status:queued", "pi-web:subagent-status:running", "pi-web:subagent-result:completed"]);

  // Reopened later, the child keeps its profile's tools and prompt.
  await processes.close(childId);
  await call(`/api/agent/${childId}`, { type: "prompt", message: "more" });
  await settle(processes, childId);
  const reopened = llm.requests.at(-1) as any;
  assert.ok(isChild(reopened));
  assert.deepEqual(toolNames(reopened), ["find", "grep", "ls", "read"]);
});

test("real pi: a background run reports to its parent, which can also collect it", { skip, timeout: 120_000 }, async (t) => {
  switchOn(true);
  const { call, processes } = realPiTestApp(t, [...MODULES], home, agentDir());
  const { sessionId: parent } = await json(call("/api/agent/new", { cwd: home, type: "prompt", message: "delegate later" }));
  const report = await until(async () => {
    const detail = await json(call(`/api/sessions/${parent}`));
    return detail.context?.messages?.find((m: any) => m.role === "custom" && m.customType === "pi-web:subagent-notification");
  }, "the report");
  assert.match(report.content, /^The following is a background subagent's report/);
  assert.match(report.content, /completed\.\n\nFound it$/);
  assert.equal(report.details.kind, "pi-web-subagent");
  await until(() => llm.requests.some((r: any) => textOf(lastOf(r)).includes("background subagent's report")), "the parent's turn on the report");
  await settle(processes, parent);

  const childId = report.details.sessionId as string;
  await call(`/api/agent/${parent}`, { type: "prompt", message: `collect ${childId}` });
  await settle(processes, parent);
  const detail = await json(call(`/api/sessions/${parent}`));
  const collected = detail.context.messages.filter((m: any) => m.role === "toolResult").at(-1);
  assert.equal(collected.content[0].text, `Subagent ${childId} completed.\n\nFound it`);

  // Another session's child is not this one's to read.
  const { sessionId: other } = await json(call("/api/agent/new", { cwd: home, type: "prompt", message: `collect ${childId}` }));
  await settle(processes, other);
  const foreign = (await json(call(`/api/sessions/${other}`))).context.messages.find((m: any) => m.role === "toolResult");
  assert.equal(foreign.isError, true);
  assert.match(foreign.content[0].text, /^Subagent not found/);
});

test("real pi: Stop in the parent stops its foreground child; a full queue holds the next run back", { skip, timeout: 180_000 }, async (t) => {
  const slow = await startMockLlm({
    delayMs: 150,
    reply: (request: any) => {
      const last = lastOf(request);
      if (isChild(request)) return Array.from({ length: textOf(last) === "long" ? 200 : 8 }, () => "x");
      if (last?.role === "tool") return ["Done"];
      const text = textOf(last);
      if (text.includes("background subagent's report")) return ["Noted"];
      if (text === "delegate long") return { toolCalls: [{ name: "Agent", arguments: { subagent_type: "explore", prompt: "long", description: "Long" } }] };
      if (text === "two") {
        const run = (n: number) => ({ name: "Agent", arguments: { subagent_type: "explore", prompt: `part ${n}`, description: `Part ${n}`, run_in_background: true } });
        return { toolCalls: [run(1), run(2)] };
      }
      return ["Hi"];
    },
  });
  const slowHome = mkdtempSync(join(tmpdir(), "p2w-subagent-slow-"));
  const slowAgent = join(slowHome, "agent");
  t.after(async () => {
    await slow.close();
    rmSync(slowHome, { recursive: true, force: true });
  });
  writeMockAgentDir(slowAgent, slow.baseUrl);
  mkdirSync(join(slowAgent, "agents"));
  writeFileSync(join(slowAgent, "agents", "settings.json"), JSON.stringify({ version: 1, builtInEnabled: true, maxConcurrent: 1 }));
  const { call, processes } = realPiTestApp(t, [...MODULES], slowHome, slowAgent);
  const children = async (parent: string) => (await json(call("/api/sessions?force=1"))).sessions.filter((s: any) => s.relation?.kind === "subagent" && s.relation.parentSessionId === parent);

  const { sessionId: parent } = await json(call("/api/agent/new", { cwd: slowHome, type: "prompt", message: "delegate long" }));
  const [child] = await until(async () => {
    const found = await children(parent);
    return found.length === 1 && found[0].relation.status === "running" && slow.requests.some(isChild) ? found : undefined;
  }, "the running child");
  // The Debug panel (T10.1) lists the run under its parent, states only.
  const debug = (await json(call(`/api/agent/debug?session=${parent}`))).session.subagents;
  assert.equal(debug.active, true);
  assert.deepEqual(debug.runs.map((run: any) => [run.sessionId, run.status, run.profile, run.background, run.abortRequested]), [[child.id, "running", "explore", false, false]]);
  await call(`/api/agent/${parent}`, { type: "abort" });
  await settle(processes, parent);
  const stopped = (await json(call(`/api/sessions/${parent}`))).context.messages.find((m: any) => m.role === "toolResult");
  assert.equal(stopped.content[0].text, `Subagent ${child.id} was stopped.`);
  assert.equal(stopped.details.status, "aborted");
  assert.equal(entriesOf(child.path).at(-1).data.status, "aborted");

  const { sessionId: second } = await json(call("/api/agent/new", { cwd: slowHome, type: "prompt", message: "two" }));
  // With room for one, the second waits queued while the first runs; never both at once.
  const seen = new Set<string>();
  await until(async () => {
    const found = await children(second);
    if (found.length === 2) seen.add(found.map((s: any) => s.relation.status).sort().join());
    const detail = await json(call(`/api/sessions/${second}`));
    return detail.context.messages.filter((m: any) => m.role === "custom" && m.customType === "pi-web:subagent-notification").length === 2;
  }, "both reports", 60_000);
  assert.ok(seen.has("queued,running"), [...seen].join(" | "));
  assert.ok(![...seen].includes("running,running"), [...seen].join(" | "));
  assert.deepEqual((await children(second)).map((s: any) => s.relation.status), ["completed", "completed"]);
});
