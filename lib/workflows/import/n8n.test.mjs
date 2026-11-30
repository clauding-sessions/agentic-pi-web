import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

// D5: an n8n workflow (export shape) becomes a Pi Web workflow that validates and runs; what has no
// counterpart is reported.
const jiti = createJiti(import.meta.url, { interopDefault: true });
const { importWorkflow } = await jiti.import("./n8n.ts");
const root = mkdtempSync(join(tmpdir(), "pi-web-workflow-import-"));
process.env.PI_CODING_AGENT_DIR = join(root, "agent");
test.after(() => rmSync(root, { recursive: true, force: true }));

const n8n = {
  name: "From n8n",
  nodes: [
    { id: "a", name: "Every day", type: "n8n-nodes-base.scheduleTrigger", typeVersion: 1.2, position: [0, 0], parameters: { rule: { interval: [{ field: "cronExpression", expression: "0 9 * * 1-5" }] } } },
    { id: "b", name: "Edit Fields", type: "n8n-nodes-base.set", typeVersion: 3.4, position: [220, 0], parameters: { mode: "manual", assignments: { assignments: [{ id: "x", name: "greeting", value: "hi", type: "string" }] }, options: {} } },
    { id: "c", name: "Code", type: "n8n-nodes-base.code", typeVersion: 2, position: [440, 0], parameters: { jsCode: "return $input.all();" } },
    { id: "d", name: "HTTP Request", type: "n8n-nodes-base.httpRequest", typeVersion: 4.2, position: [660, 0], parameters: { url: "https://example.com" }, credentials: { httpHeaderAuth: { id: "1", name: "x" } } },
    { id: "e", name: "AI Agent", type: "@n8n/n8n-nodes-langchain.agent", typeVersion: 1.7, position: [440, 200], parameters: { promptType: "define", text: "=Summarise {{ $json.greeting }}", options: { systemMessage: "Be brief" } } },
    { id: "f", name: "OpenAI Chat Model", type: "@n8n/n8n-nodes-langchain.lmChatOpenAi", typeVersion: 1, position: [440, 400], parameters: {} },
  ],
  connections: {
    "Every day": { main: [[{ node: "Edit Fields", type: "main", index: 0 }]] },
    "Edit Fields": { main: [[{ node: "Code", type: "main", index: 0 }]] },
    Code: { main: [[{ node: "HTTP Request", type: "main", index: 0 }]] },
    "OpenAI Chat Model": { ai_languageModel: [[{ node: "AI Agent", type: "ai_languageModel", index: 0 }]] },
  },
  settings: { executionOrder: "v1", timezone: "Europe/Berlin" },
  tags: [{ id: "1", name: "imported" }],
};

test("an n8n workflow maps onto Pi Web types; unknown nodes and credentials are reported", async () => {
  const { workflow, warnings, native } = importWorkflow(n8n);
  assert.equal(native, false);
  const types = Object.fromEntries(workflow.nodes.map((node) => [node.name, node.type]));
  assert.deepEqual(types, { "Every day": "pi.scheduleTrigger", "Edit Fields": "core.set", Code: "core.code", "HTTP Request": "n8n-nodes-base.httpRequest", "AI Agent": "pi.agent", "OpenAI Chat Model": "pi.model" });
  assert.deepEqual(workflow.nodes[0].parameters, { rules: { rule: [{ interval: "cron", expression: "0 9 * * 1-5" }] } });
  assert.equal(workflow.nodes[2].parameters.jsCode, "return $input.all();");
  assert.equal(workflow.nodes[4].parameters.systemPrompt, "Be brief");
  assert.deepEqual(workflow.connections["OpenAI Chat Model"], { ai_model: [[{ node: "AI Agent", type: "ai_model", index: 0 }]] });
  assert.equal(workflow.settings.timezone, "Europe/Berlin");
  assert.deepEqual(workflow.tags, ["imported"]);
  assert.ok(warnings.some((line) => /HTTP Request.*no counterpart/.test(line)));
  assert.ok(warnings.some((line) => /AI Agent.*project folder/.test(line)));

  // Imported and run (the part before the unknown node).
  const { createWorkflowService } = await jiti.import("../service.ts");
  const service = createWorkflowService({ agentDir: join(root, "agent"), assertCwdAllowed: async () => {}, startTriggers: false });
  const created = service.store.create(workflow, "import");
  assert.equal(service.store.versions(created.id)[0].source, "import");
  const issues = service.validate(created);
  assert.ok(issues.some((issue) => issue.code === "unknown_node_type" && issue.nodeName === "HTTP Request"));
  const trimmed = { ...created, nodes: created.nodes.filter((node) => ["Every day", "Edit Fields", "Code"].includes(node.name)), connections: { "Every day": created.connections["Every day"], "Edit Fields": created.connections["Edit Fields"] } };
  const run = service.run({ workflow: trimmed, mode: "manual", triggerNode: "Every day" });
  const [summary, result] = await Promise.all([run.done, run.result]);
  assert.equal(summary.status, "success", summary.errorMessage);
  assert.equal(result.runData.Code[0].data.main[0][0].json.greeting, "hi");
  await service.close();
});

test("a Pi Web export imports as itself", () => {
  const own = { schemaVersion: 1, id: "x", name: "Mine", active: true, nodes: [{ id: "a", name: "Start", type: "pi.manualTrigger", typeVersion: 1, position: [0, 0], parameters: {} }], connections: {} };
  const { workflow, native, warnings } = importWorkflow(own);
  assert.equal(native, true);
  assert.equal(workflow.active, false);
  assert.equal(workflow.id, undefined);
  assert.deepEqual(warnings, []);
  assert.throws(() => importWorkflow([]), /not a workflow/);
});

test("export to n8n maps types, sub-node ports and parameters back, and imports again", async () => {
  const { exportToN8n } = await jiti.import("./n8n.ts");
  const workflow = {
    name: "Round trip",
    nodes: [
      { id: "s", name: "Every day", type: "pi.scheduleTrigger", typeVersion: 1, position: [0, 0], parameters: { rules: { rule: [{ interval: "days", triggerAtHour: 9 }] } } },
      { id: "c", name: "Code", type: "core.code", typeVersion: 1, position: [200, 0], parameters: { language: "javaScript", mode: "runOnceForAllItems", jsCode: "return $input.all();" } },
      { id: "a", name: "Agent", type: "pi.agent", typeVersion: 1, position: [400, 0], parameters: { promptSource: "define", prompt: "Hi", cwd: "/x" }, credentials: { any: { id: "k", name: "K", data: "secret" } } },
      { id: "p", name: "Parser", type: "pi.outputParser", typeVersion: 1, position: [400, 200], parameters: { schemaType: "fromExample", example: "{\"a\":1}" } },
      { id: "n", name: "Notify", type: "pi.notify", typeVersion: 1, position: [600, 0], parameters: { title: "x" } },
    ],
    connections: {
      "Every day": { main: [[{ node: "Code", type: "main", index: 0 }]] },
      Code: { main: [[{ node: "Agent", type: "main", index: 0 }]] },
      Parser: { ai_outputParser: [[{ node: "Agent", type: "ai_outputParser", index: 0 }]] },
      Agent: { main: [[{ node: "Notify", type: "main", index: 0 }]] },
    },
  };
  const { workflow: exported, unmapped } = exportToN8n(workflow);
  assert.deepEqual(exported.nodes.map((node) => node.type), ["n8n-nodes-base.scheduleTrigger", "n8n-nodes-base.code", "@n8n/n8n-nodes-langchain.agent", "@n8n/n8n-nodes-langchain.outputParserStructured", "pi.notify"]);
  assert.deepEqual(unmapped, ["pi.notify"]);
  assert.equal(exported.nodes[0].parameters.rule.interval[0].field, "days");
  assert.deepEqual(exported.nodes[2].credentials, { any: { id: "k", name: "K" } }, "no secrets in an export");
  assert.equal(exported.connections.Parser.ai_outputParser[0][0].type, "ai_outputParser");
  const again = importWorkflow(exported).workflow;
  assert.deepEqual(again.nodes.map((node) => node.type), workflow.nodes.map((node) => node.type));
  assert.equal(again.nodes[0].parameters.rules.rule[0].interval, "days");
  assert.equal(again.nodes[1].parameters.jsCode, "return $input.all();");
  assert.equal(again.nodes[2].parameters.prompt, "Hi");
});
