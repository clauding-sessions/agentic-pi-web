// The bridge's workflow tools (workflow-tools.ts): the server defines them,
// malformed definitions are dropped, a call is one request, a question goes to
// pi's confirm dialog and the answer back with its token.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Peer } from "./channel.ts";
import type { ExtensionApi, ExtensionContext, ToolDefinitionView } from "./pi-api.ts";
import { registerWorkflowTools } from "./workflow-tools.ts";

function setup(answers: Record<string, (params: unknown) => unknown>) {
  const tools: ToolDefinitionView[] = [];
  const pi = { registerTool: (tool: ToolDefinitionView) => tools.push(tool) } as unknown as ExtensionApi;
  const sent: [string, unknown][] = [];
  const peer = {
    request: async (method: string, params?: unknown) => {
      sent.push([method, params]);
      return answers[method]?.(params);
    },
  } as unknown as Peer;
  return { pi, peer, tools, sent };
}

const def = (name: string) => ({ name, label: name, description: `Runs ${name}`, parameters: { type: "object" }, timeoutMs: 60_000 });
const ctx = (answer: boolean, hasUI = true) => {
  const asked: [string, string][] = [];
  const context = { hasUI, ui: { confirm: async (title: string, message: string) => (asked.push([title, message]), answer) } } as unknown as ExtensionContext;
  return { context, asked };
};

test("only well-formed definitions are registered, as model-only tools", async () => {
  const { pi, peer, tools } = setup({ "workflow.tools": () => ({ tools: [def("lookup"), { ...def("bad name") }, { name: "x", label: "x" }, def("other")] }) });
  assert.deepEqual(await registerWorkflowTools(pi, peer), ["lookup", "other"]);
  assert.deepEqual(tools.map((tool) => [tool.name, tool.exposure]), [["lookup", "model-only"], ["other", "model-only"]]);
  const none = setup({ "workflow.tools": () => ({ tools: "nope" }) });
  assert.deepEqual(await registerWorkflowTools(none.pi, none.peer), []);
  const failing = setup({ "workflow.tools": () => Promise.reject(new Error("closed")) });
  assert.deepEqual(await registerWorkflowTools(failing.pi, failing.peer), []);
});

test("a call answers with the server's text; an unexpected answer is an error", async () => {
  const { pi, peer, tools, sent } = setup({ "workflow.tools": () => ({ tools: [def("lookup")] }), "workflow.call": () => ({ text: "gold", details: { executionId: "e1" } }) });
  await registerWorkflowTools(pi, peer);
  assert.deepEqual(await tools[0]?.execute("c1", { customer: "ACME" }, undefined), { content: [{ type: "text", text: "gold" }], details: { executionId: "e1" } });
  assert.deepEqual(sent[1], ["workflow.call", { tool: "lookup", toolCallId: "c1", params: { customer: "ACME" } }]);
  const odd = setup({ "workflow.tools": () => ({ tools: [def("lookup")] }), "workflow.call": () => ({ nope: true }) });
  await registerWorkflowTools(odd.pi, odd.peer);
  assert.equal((await odd.tools[0]?.execute("c1", {}, undefined))?.isError, true);
});

test("a question goes to pi's confirm dialog; the answer goes back with its token", async () => {
  const answers = {
    "workflow.tools": () => ({ tools: [def("workflow_test_run")] }),
    "workflow.call": () => ({ confirm: { title: "Run the test for real?", message: "2 agent nodes" }, token: "t".repeat(32) }),
    "workflow.confirm": (params: unknown) => ({ text: (params as { confirmed: boolean }).confirmed ? "ran" : "declined" }),
  };
  const yes = setup(answers);
  await registerWorkflowTools(yes.pi, yes.peer);
  const accepted = ctx(true);
  assert.equal((await yes.tools[0]?.execute("c1", { realAgents: true }, undefined, undefined, accepted.context))?.content[0]?.text, "ran");
  assert.deepEqual(accepted.asked, [["Run the test for real?", "2 agent nodes"]]);
  assert.deepEqual(yes.sent.at(-1), ["workflow.confirm", { token: "t".repeat(32), confirmed: true }]);
  // Without a UI nobody can say yes: the server hears no.
  const headless = setup(answers);
  await registerWorkflowTools(headless.pi, headless.peer);
  assert.equal((await headless.tools[0]?.execute("c1", {}, undefined, undefined, ctx(true, false).context))?.content[0]?.text, "declined");
});
