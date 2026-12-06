// The bridge's subagent tools (subagents.ts): registered only when the server
// says so, each call one request, Stop a cancel; a child's entries and a
// parent's report go through pi's API only in their own shapes.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Peer } from "./channel.ts";
import type { ExtensionApi, ToolDefinitionView } from "./pi-api.ts";
import { appendSubagentEntries, appendSubagentUsage, registerSubagentTools } from "./subagents.ts";

function fakePi() {
  const tools: ToolDefinitionView[] = [];
  const entries: [string, unknown][] = [];
  const messages: unknown[] = [];
  const names: string[] = [];
  const pi = {
    registerTool: (tool: ToolDefinitionView) => tools.push(tool),
    appendEntry: (type: string, data: unknown) => entries.push([type, data]),
    sendMessage: (message: unknown, options: unknown) => messages.push([message, options]),
    setSessionName: (name: string) => names.push(name),
  } as unknown as ExtensionApi;
  return { pi, tools, entries, messages, names };
}

function fakePeer(answers: Record<string, (params: unknown) => unknown>) {
  const sent: { method: string; params: unknown; timeoutMs?: number }[] = [];
  const peer = {
    request: async (method: string, params?: unknown, timeoutMs?: number) => {
      sent.push({ method, params, ...(timeoutMs ? { timeoutMs } : {}) });
      return answers[method]?.(params);
    },
  } as unknown as Peer;
  return { peer, sent };
}

test("with subagents off no tool is registered", async () => {
  const { pi, tools } = fakePi();
  const { peer } = fakePeer({ "subagent.tools": () => ({ enabled: false, agentDescription: "", subagentTypeDescription: "" }) });
  assert.equal(await registerSubagentTools(pi, peer), false);
  assert.equal(tools.length, 0);
});

test("a call is one request answered as the tool's result; Stop sends a cancel", async () => {
  const { pi, tools } = fakePi();
  let release = (_value: unknown) => {};
  const { peer, sent } = fakePeer({
    "subagent.tools": () => ({ enabled: true, agentDescription: "Delegate.", subagentTypeDescription: "Types." }),
    "subagent.call": () => new Promise((resolve) => (release = resolve)),
    "subagent.cancel": () => ({}),
  });
  assert.equal(await registerSubagentTools(pi, peer), true);
  assert.deepEqual(tools.map((tool) => [tool.name, tool.exposure]), [["Agent", "model-only"], ["get_subagent_result", "model-only"], ["steer_subagent", "model-only"]]);
  assert.equal(tools[0]?.description, "Delegate.");
  const stop = new AbortController();
  const running = tools[0]?.execute("call-1", { prompt: "p", description: "d", wait_timeout: 60 }, stop.signal);
  await new Promise((resolve) => setImmediate(resolve));
  stop.abort();
  await new Promise((resolve) => setImmediate(resolve));
  release({ text: "Subagent c1 was stopped.", details: { kind: "pi-web-subagent", status: "aborted" } });
  assert.deepEqual(await running, { content: [{ type: "text", text: "Subagent c1 was stopped." }], details: { kind: "pi-web-subagent", status: "aborted" } });
  assert.deepEqual(sent.slice(1).map((s) => [s.method, s.params, s.timeoutMs]), [
    ["subagent.call", { tool: "Agent", toolCallId: "call-1", params: { prompt: "p", description: "d", wait_timeout: 60 } }, 180_000],
    ["subagent.cancel", { toolCallId: "call-1" }, undefined],
  ]);
});

test("a child's entries are only subagent lifecycle entries", () => {
  const { pi, entries, messages, names } = fakePi();
  appendSubagentEntries(pi, { entries: [{ customType: "pi-web:subagent-result", data: { version: 1, status: "completed" } }], name: "Renamed" });
  assert.deepEqual(entries, [["pi-web:subagent-result", { version: 1, status: "completed" }]]);
  assert.deepEqual(names, ["Renamed"]);
  assert.throws(() => appendSubagentEntries(pi, { entries: [{ customType: "pi-web:side", data: {} }] }), /Invalid subagent entries/);
  assert.throws(() => appendSubagentEntries(pi, { entries: [{ customType: "pi-web:subagent", data: {} }], name: " " }), /Invalid subagent entries/);
  assert.deepEqual(messages, []);
});

test("a child's usage is recorded in the parent with pi's appendUsage, only in its shape", () => {
  const recorded: unknown[] = [];
  const pi = { appendUsage: (record: unknown) => recorded.push(record) } as unknown as ExtensionApi;
  const usage = { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, totalTokens: 15, cost: { input: 0.1, output: 0.2, cacheRead: 0, cacheWrite: 0, total: 0.3 } };
  appendSubagentUsage(pi, { records: [{ provider: "p", model: "m", usage }], note: "Subagent c1: Look" });
  assert.deepEqual(recorded, [{ kind: "subagent", provider: "p", model: "m", usage, note: "Subagent c1: Look" }]);
  for (const bad of [{ records: [{ provider: "p", model: "m", usage: { ...usage, input: -1 } }], note: "n" }, { records: [], note: 3 }, { records: "x", note: "n" }]) {
    assert.throws(() => appendSubagentUsage(pi, bad), /Invalid subagent usage/);
  }
  assert.equal(recorded.length, 1);
});
