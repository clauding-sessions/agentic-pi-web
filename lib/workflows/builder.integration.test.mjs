import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createFauxCore, fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai";
import { createJiti } from "jiti";

// A3b.1–A3b.3 (13-testing.md): the golden prompts of 10-builder.md §6 against recorded model
// responses. A real builder session (startRpcSession) with only `read` and the builder tools
// proposes; the proposal holds the expected nodes and edges and validates; a test run is a dry
// run that costs nothing; a real run only after the person confirmed.
const GOLDEN = fileURLToPath(new URL("./builder/__fixtures__/golden/", import.meta.url));
const root = await mkdtemp(join(tmpdir(), "pi-web-workflow-builder-"));
const agentDir = join(root, "agent");
const project = join(root, "project");
process.env.PI_CODING_AGENT_DIR = agentDir;
process.env.HOME = root;
test.after(() => rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 }));

const faux = createFauxCore({ api: "wfb-faux-api", provider: "wfb-faux", models: [{ id: "builder" }] });
globalThis.__wfbFauxCore = faux;
await mkdir(join(agentDir, "extensions"), { recursive: true });
await mkdir(join(agentDir, "agents"), { recursive: true });
await mkdir(project, { recursive: true });
await writeFile(join(agentDir, "extensions", "wfb-faux.ts"), `export default function (pi) {
  const core = globalThis.__wfbFauxCore;
  pi.registerProvider("wfb-faux", { baseUrl: "http://127.0.0.1:9", apiKey: "dummy", api: core.api, streamSimple: core.streamSimple,
    models: [{ id: "builder", name: "builder", reasoning: false, input: ["text"], cost: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 }, contextWindow: 100000, maxTokens: 1000 }] });
}
`);
await writeFile(join(agentDir, "settings.json"), JSON.stringify({ defaultProvider: "wfb-faux", defaultModel: "builder", retry: { enabled: false } }));
await writeFile(join(agentDir, "agents", "settings.json"), JSON.stringify({ builtInEnabled: true }));
await writeFile(join(agentDir, "agents", "reviewer.md"), "---\ndescription: Reviews branches\ntools: read, grep, find, ls\n---\nYou review.\n");
await writeFile(join(agentDir, "agents", "fixer.md"), "---\ndescription: Fixes bugs\ntools: read, bash, edit, write\n---\nYou fix.\n");

const jiti = createJiti(import.meta.url, { interopDefault: true });
const { createWorkflowService } = await jiti.import("./service.ts");
const { getRpcSession } = await jiti.import("../rpc-manager.ts");
const host = await jiti.import("./builder/host.ts");
const { BUILDER_TOOL_NAMES } = await jiti.import("./builder/meta.ts");
const { setAgentSessionDriver } = await jiti.import("./agent/session.ts");
const { getByPath } = await jiti.import("./parameters.ts").catch(() => ({}));

const service = createWorkflowService({ agentDir, assertCwdAllowed: async () => {}, startTriggers: false });
test.after(async () => {
  for (const wrapper of [...(globalThis.__piSessions?.values() ?? [])]) await wrapper.shutdown?.().catch(() => undefined);
  await service.close();
});
// No agent session may start in a dry run.
let agentSessions = 0;
const restoreDriver = setAgentSessionDriver({ createSession: async () => { agentSessions += 1; throw new Error("an agent ran"); }, hasUnsettledSubagents: () => false });
test.after(restoreDriver);

const credential = service.credentials.create({ name: "Bug report key", type: "httpHeaderAuth", data: { name: "X-Api-Key", value: "s3cret-value" } });

function fill(value, vars) {
  if (typeof value === "string") return value.replace(/\{\{(PROJECT|CREDENTIAL|PROPOSAL)\}\}/g, (_, key) => vars[key] ?? "");
  if (Array.isArray(value)) return value.map((entry) => fill(entry, vars));
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, fill(entry, vars)]));
  return value;
}

function valueAt(object, path) {
  if (getByPath) return getByPath(object, path);
  return path.split(".").reduce((current, key) => current?.[key], object);
}

/** Waits until the builder session has answered the prompt and its run ended. */
async function settled(sessionId) {
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    const session = getRpcSession(sessionId);
    if (session && !session.isRunning() && faux.getPendingResponseCount() === 0) return session;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error("the builder session did not settle");
}

const toolResults = [];
function recordedSteps(steps, vars) {
  return steps.map((step) => (context) => {
    const last = context.messages[context.messages.length - 1];
    if (last?.role === "toolResult") {
      const text = last.content.map((block) => block.text ?? "").join("");
      toolResults.push({ tool: last.toolName, text });
      const match = /"proposalId":\s*"([^"]+)"/.exec(text);
      if (match) vars.PROPOSAL = match[1];
    }
    if (step.text) return fauxAssistantMessage([fauxText(step.text)]);
    return fauxAssistantMessage([fauxToolCall(step.tool, fill(step.args, vars))], { stopReason: "toolUse" });
  });
}

const goldens = (await readdir(GOLDEN)).filter((name) => name.endsWith(".json")).sort();
assert.equal(goldens.length, 3);

for (const file of goldens) {
  test(`A3b.1 golden prompt ${file}`, async () => {
    const golden = JSON.parse(await readFile(join(GOLDEN, file), "utf8"));
    const vars = { PROJECT: project, CREDENTIAL: credential.id };
    const workflow = service.store.create(golden.base ? fill(golden.base, vars) : { name: file });
    const before = structuredClone(workflow);
    toolResults.length = 0;
    faux.setResponses(recordedSteps(golden.steps, vars));
    const { sessionId, created } = await host.sendBuilderMessage(workflow.id, { message: golden.prompt });
    assert.equal(created, true);
    await settled(sessionId);
    // The builder never wrote the workflow.
    assert.equal(service.store.get(workflow.id).versionId, before.versionId);
    const failed = toolResults.filter((result) => /^Error:/.test(result.text));
    assert.deepEqual(failed, []);

    const proposal = host.getProposal(workflow.id);
    assert.ok(proposal, "a proposal is open");
    const errors = proposal.issues.filter((issue) => issue.severity === "error");
    assert.deepEqual(errors, [], JSON.stringify(errors));
    const types = proposal.workflow.nodes.map((node) => node.type);
    assert.deepEqual([...types].sort(), [...golden.expect.nodeTypes].sort());
    for (const forbidden of golden.expect.forbidden) assert.ok(!types.includes(forbidden), forbidden);
    const typeOf = new Map(proposal.workflow.nodes.map((node) => [node.name, node.type]));
    const edges = [];
    for (const [source, byType] of Object.entries(proposal.workflow.connections)) {
      for (const [type, outputs] of Object.entries(byType)) for (const targets of outputs) for (const target of targets ?? []) edges.push(`${typeOf.get(source)}>${typeOf.get(target.node)}:${type}`);
    }
    for (const [from, to, type] of golden.expect.edges) assert.ok(edges.includes(`${from}>${to}:${type}`), `${from}>${to}:${type} in ${edges.join(", ")}`);
    for (const [type, path, expected] of golden.expect.parameters) {
      assert.ok(proposal.workflow.nodes.some((node) => node.type === type && valueAt(node.parameters, path) === expected), `${type}.${path} = ${expected}`);
    }
    for (const [type, path, expected] of golden.expect.anyParameters ?? []) {
      assert.ok(proposal.workflow.nodes.some((node) => node.type === type && valueAt(node.parameters, path) === expected), `${type}.${path} = ${expected}`);
    }
    for (const [type, field, expected] of golden.expect.nodeFields ?? []) {
      assert.ok(proposal.workflow.nodes.some((node) => node.type === type && node[field] === expected), `${type}.${field}`);
    }
    if (golden.expect.diff) {
      assert.deepEqual(proposal.diff.added, golden.expect.diff.added);
      assert.deepEqual(proposal.diff.changed.map((change) => change.name), golden.expect.diff.changed);
      assert.deepEqual(proposal.diff.removed, golden.expect.diff.removed);
      // Kept nodes keep their ids.
      for (const node of before.nodes) assert.ok(proposal.workflow.nodes.some((entry) => entry.id === node.id));
    }
    // A3b.3: the dry run costs nothing and starts no agent.
    if (golden.expect.testRun) {
      const run = toolResults.find((result) => result.tool === "workflow_test_run");
      assert.ok(run, "the builder test-ran the proposal");
      const reply = JSON.parse(run.text);
      assert.equal(reply.status, golden.expect.testRun.status, run.text);
      assert.equal(reply.dryRun, true);
      assert.equal(reply.costUsd, undefined);
      assert.equal(agentSessions, 0);
      assert.equal(service.executions.get(reply.executionId).mode, "builder_test");
    }
    // The secret of the credential never reached the model.
    assert.ok(!toolResults.some((result) => result.text.includes("s3cret-value")));
  });
}

test("the builder session has only read and the builder tools, the skill, and its entry", async () => {
  const workflow = service.store.create({ name: "Loadout" });
  const seen = [];
  faux.setResponses([(context) => {
    const tools = new Set();
    let prompt = "";
    for (const message of context.messages.filter((entry) => entry.role === "system")) {
      for (const tool of message.toolsAdded ?? []) tools.add(tool.name);
      for (const tool of message.toolsRemoved ?? []) tools.delete(tool.name);
      prompt += (typeof message.content === "string" ? message.content : message.content.map((block) => block.text ?? "").join("")) + Object.values(message.sections ?? {}).join("\n");
    }
    seen.push({ tools: [...tools].sort(), prompt });
    return fauxAssistantMessage([fauxText("ok")]);
  }]);
  const { sessionId } = await host.sendBuilderMessage(workflow.id, { message: "Hello" });
  const session = await settled(sessionId);
  assert.deepEqual(seen[0].tools, ["read", ...BUILDER_TOOL_NAMES].sort());
  assert.match(seen[0].prompt, /Building Pi Web workflows/);
  const entries = session.inner.sessionManager.getEntries();
  assert.ok(entries.some((entry) => entry.type === "custom" && entry.customType === "pi-web:workflow-builder" && entry.data.workflowId === workflow.id));
  // The same session answers the next message.
  faux.setResponses([fauxAssistantMessage([fauxText("again")])]);
  const next = await host.sendBuilderMessage(workflow.id, { message: "Again" });
  assert.equal(next.sessionId, sessionId);
  assert.equal(next.created, false);
  await settled(sessionId);
});

test("A3b.2/A3b.3: accept is one save with source builder, a conflict is refused, a real run needs a yes", async () => {
  const workflow = service.store.create({
    name: "Accept",
    nodes: [{ id: "t", name: "Start", type: "pi.manualTrigger", typeVersion: 1, position: [0, 0], parameters: {} }],
  });
  const proposal = await host.propose(workflow.id, {
    summary: "Adds an agent",
    patch: [{ op: "add", path: "/nodes/-", value: { name: "Agent", type: "pi.agent", parameters: { agentProfile: "reviewer", cwd: project, prompt: "Hi" } } },
      { op: "add", path: "/connections/Start", value: { main: [[{ node: "Agent", type: "main", index: 0 }]] } }],
  });
  assert.deepEqual(proposal.diff.added, ["Agent"]);
  // The person declines a real test run: nothing runs.
  const vars = { PROPOSAL: proposal.id };
  toolResults.length = 0;
  const declined = [];
  faux.setResponses(recordedSteps([
    { tool: "workflow_test_run", args: { proposalId: "{{PROPOSAL}}", realAgents: true } },
    { text: "ok" },
  ], vars));
  const { sessionId } = await host.sendBuilderMessage(workflow.id, { message: "Test it for real" });
  const live = getRpcSession(sessionId);
  const off = live.onEvent((event) => {
    if (event.type !== "extension_ui_request" || event.method !== "confirm") return;
    declined.push(event.title);
    void live.send({ type: "extension_ui_response", id: event.id, confirmed: false });
  });
  await settled(sessionId);
  off();
  assert.equal(declined.length, 1);
  assert.match(toolResults.find((result) => result.tool === "workflow_test_run").text, /declined/);
  assert.equal(agentSessions, 0);

  // Stale versionId: conflict; the current one: saved once with source builder.
  await assert.rejects(host.acceptProposal(workflow.id, proposal.id, "stale"), (error) => error.code === "version_conflict");
  const saved = await host.acceptProposal(workflow.id, proposal.id, workflow.versionId);
  assert.deepEqual(saved.nodes.map((node) => node.name), ["Start", "Agent"]);
  assert.equal(saved.meta.builtWith, "pi");
  assert.equal(service.store.versions(workflow.id)[0].source, "builder");
  assert.equal(host.getProposal(workflow.id), undefined);
  const next = await host.workflowForBuilder(workflow.id);
  assert.equal(next.lastProposal, "accepted");

  // A rejected proposal is reported to the agent on its next workflow_get.
  const second = await host.propose(workflow.id, { summary: "Drop it", patch: [{ op: "remove", path: "/nodes/1" }] });
  host.rejectProposal(workflow.id, second.id);
  assert.equal((await host.workflowForBuilder(workflow.id)).lastProposal, "rejected");
  // The draft is what workflow_get reads.
  host.setDraft(workflow.id, { ...saved, name: "Draft name" });
  assert.equal((await host.workflowForBuilder(workflow.id)).workflow.name, "Draft name");
});
