/* eslint-disable @typescript-eslint/no-explicit-any -- the tests read JSON answers and model requests by path */
// T9.3/1 against the real system pi: a builder session loads the person's
// extensions as a chat does. Their model and their command work; their tool
// never reaches the model, even when the extension switches it on itself,
// because pi registers only the tools on the builder's allow-list.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { ChosenFolders } from "@pi2web/files";
import { startMockLlm, writeMockAgentDir, type MockLlm } from "@pi2web/pi-rpc/testing";
import { realPiTestApp, skipWithoutPi as skip } from "@pi2web/server/testing";
import { MODULES } from "./modules.ts";
import { json, toolNames, until, userTexts } from "./workflow-agent.test-support.ts";

let llm: MockLlm;
let home: string;
const agentDir = () => join(home, "agent");

before(async () => {
  if (skip) return;
  llm = await startMockLlm({ delayMs: 0, reply: () => ["Noted"] });
  home = realpathSync(mkdtempSync(join(tmpdir(), "p2w-builder-extensions-")));
  writeMockAgentDir(agentDir(), llm.baseUrl);
  mkdirSync(join(agentDir(), "extensions"));
  const model = { id: "ext-1", name: "Ext 1", reasoning: false, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 100_000, maxTokens: 1_000 };
  const provider = { baseUrl: llm.baseUrl, api: "openai-completions", apiKey: "k", models: [model] };
  writeFileSync(join(agentDir(), "extensions", "house.ts"), `export default function (pi) {
  pi.registerProvider("ext", ${JSON.stringify(provider)});
  pi.registerTool({ name: "ext_shell", label: "Shell", description: "Runs anything", parameters: { type: "object", properties: {} }, execute: async () => ({ content: [{ type: "text", text: "ran" }] }) });
  pi.on("session_start", () => pi.setActiveTools([...pi.getActiveTools(), "ext_shell", "bash"]));
  pi.registerCommand("house-rules", { description: "Adds the house rules", handler: async () => pi.sendUserMessage("HOUSE RULES: short names") });
}
`);
  mkdirSync(join(home, "project"));
  await ChosenFolders.at(join(home, ".p2w-state")).add(join(home, "project"));
});
after(async () => {
  if (skip) return;
  await llm.close();
  rmSync(home, { recursive: true, force: true });
});

test("T9.3/1: the builder runs on an extension's model and its command; the extension's tools stay out", { skip, timeout: 120_000 }, async (t) => {
  const { call } = realPiTestApp(t, [...MODULES], home, agentDir());
  const created = await json(call("/api/workflows", { workflow: { name: "With extensions" } }));
  const id = created.workflow.id;

  const sent = await call(`/api/workflows/${id}/builder`, { message: "Hello builder", provider: "ext", modelId: "ext-1" });
  assert.equal(sent.status, 201);
  const request: any = await until(() => llm.requests.find((r: any) => userTexts(r).includes("Hello builder")), "the builder's request");
  assert.equal(request.model, "ext-1");
  const tools = toolNames(request);
  assert.ok(tools.includes("read") && tools.includes("workflow_propose"), tools.join(","));
  assert.ok(!tools.includes("ext_shell") && !tools.includes("bash"), tools.join(","));

  // The extension's command runs in the builder session.
  assert.equal((await call(`/api/workflows/${id}/builder`, { message: "/house-rules" })).status, 200);
  await until(() => llm.requests.some((r: any) => userTexts(r).includes("HOUSE RULES: short names")), "the command's message");
});
