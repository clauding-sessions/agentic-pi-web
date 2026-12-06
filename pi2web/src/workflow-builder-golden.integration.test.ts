/* eslint-disable @typescript-eslint/no-explicit-any -- the tests read JSON answers, fixtures and model requests by path */
// Pi Web's golden prompts A3b.1 (lib/workflows/builder.integration.test.mjs,
// MIT, Copyright (c) 2026 agegr) against the real system pi (T9.3/10): a
// builder session replays the recorded model steps of each prompt in
// __fixtures__/builder-golden (copied unchanged from Pi Web). The proposal
// holds the expected nodes and edges and validates; the builder never writes
// the workflow; a test run is a dry run that starts no agent; a credential's
// secret never reaches the model.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, test } from "node:test";
import { ChosenFolders } from "@pi2web/files";
import { startMockLlm, writeMockAgentDir, type MockLlm } from "@pi2web/pi-rpc/testing";
import { realPiTestApp, skipWithoutPi as skip } from "@pi2web/server/testing";
import { MODULES } from "./modules.ts";
import { firstUser, json, until } from "./workflow-agent.test-support.ts";

const GOLDEN = fileURLToPath(new URL("./__fixtures__/builder-golden/", import.meta.url));
const goldens = readdirSync(GOLDEN).filter((name) => name.endsWith(".json")).sort();
const SECRET = "s3cret-value";

let llm: MockLlm;
let home: string;
let project: string;
const agentDir = () => join(home, "agent");

type Vars = Record<"PROJECT" | "CREDENTIAL" | "PROPOSAL", string>;
/** Each golden prompt's recorded steps and placeholders, by its prompt. */
const replays = new Map<string, { steps: any[]; vars: Vars }>();
/** The credential the bug report's webhook uses, made by the first test. */
let credentialId: string | undefined;

const fill = (value: unknown, vars: Vars): any => {
  if (typeof value === "string") return value.replace(/\{\{(PROJECT|CREDENTIAL|PROPOSAL)\}\}/g, (_, key: keyof Vars) => vars[key]);
  if (Array.isArray(value)) return value.map((entry) => fill(entry, vars));
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, fill(entry, vars)]));
  return value;
};
const textOf = (content: any): string => (typeof content === "string" ? content : (content ?? []).map((p: any) => p.text ?? "").join(""));
const resultsOf = (request: any): string[] => (request.messages ?? []).filter((m: any) => m.role === "tool").map((m: any) => textOf(m.content));
const valueAt = (object: any, path: string) => path.split(".").reduce((current, key) => current?.[key], object);

before(async () => {
  if (skip) return;
  llm = await startMockLlm({
    delayMs: 0,
    reply: (request: any) => {
      const replay = replays.get(firstUser(request));
      if (!replay) return ["agent ran"];
      const results = resultsOf(request);
      const proposed = results.map((text) => /"proposalId":\s*"([^"]+)"/.exec(text)?.[1]).find(Boolean);
      if (proposed) replay.vars.PROPOSAL = proposed;
      const step = replay.steps[results.length];
      if (!step) return ["?"];
      return step.text ? [step.text] : { toolCalls: [{ name: step.tool, arguments: fill(step.args, replay.vars) }] };
    },
  });
  home = realpathSync(mkdtempSync(join(tmpdir(), "p2w-builder-golden-")));
  project = join(home, "project");
  mkdirSync(project);
  writeMockAgentDir(agentDir(), llm.baseUrl);
  const agents = join(agentDir(), "agents");
  mkdirSync(agents, { recursive: true });
  writeFileSync(join(agents, "settings.json"), JSON.stringify({ version: 1, builtInEnabled: true }));
  writeFileSync(join(agents, "reviewer.md"), "---\nname: reviewer\ndescription: Reviews branches\ntools: read, grep, find, ls\n---\nYou review.\n");
  writeFileSync(join(agents, "fixer.md"), "---\nname: fixer\ndescription: Fixes bugs\ntools: read, bash, edit, write\n---\nYou fix.\n");
  await ChosenFolders.at(join(home, ".p2w-state")).add(project);
});
after(async () => {
  if (skip) return;
  await llm.close();
  rmSync(home, { recursive: true, force: true });
});

test("A3b.1: three golden prompts are recorded", () => assert.equal(goldens.length, 3));

for (const file of goldens) {
  test(`A3b.1 golden prompt ${file}`, { skip, timeout: 120_000 }, async (t) => {
    const golden = JSON.parse(readFileSync(join(GOLDEN, file), "utf8"));
    const { call } = realPiTestApp(t, [...MODULES], home, agentDir());
    credentialId ??= (await json(call("/api/workflows/credentials", { name: "Bug report key", type: "httpHeaderAuth", data: { name: "X-Api-Key", value: SECRET } }))).id;
    assert.ok(credentialId);
    const vars: Vars = { PROJECT: project, CREDENTIAL: credentialId, PROPOSAL: "" };
    replays.set(golden.prompt, { steps: golden.steps, vars });
    const created = await json(call("/api/workflows", { workflow: golden.base ? fill(golden.base, vars) : { name: file } }));
    const before = created.workflow;
    assert.ok(before?.id, JSON.stringify(created));

    const sent = await call(`/api/workflows/${before.id}/builder`, { message: golden.prompt, provider: "mock", modelId: "mock-1" });
    assert.equal(sent.status, 201);
    const done = await until(() => llm.requests.find((r: any) => firstUser(r) === golden.prompt && resultsOf(r).length === golden.steps.length - 1), "the builder's last step", 90_000);
    const results = resultsOf(done);
    assert.deepEqual(results.filter((text) => /^Error:/.test(text)), []);
    // The builder never wrote the workflow.
    assert.equal((await json(call(`/api/workflows/${before.id}`))).workflow.versionId, before.versionId);

    const { proposal } = await json(call(`/api/workflows/${before.id}/builder/proposal`));
    assert.ok(proposal, "a proposal is open");
    const errors = proposal.issues.filter((issue: any) => issue.severity === "error");
    assert.deepEqual(errors, [], JSON.stringify(errors));
    const nodes: any[] = proposal.workflow.nodes;
    const types = nodes.map((node) => node.type);
    assert.deepEqual([...types].sort(), [...golden.expect.nodeTypes].sort());
    for (const forbidden of golden.expect.forbidden) assert.ok(!types.includes(forbidden), forbidden);
    const typeOf = new Map(nodes.map((node) => [node.name, node.type]));
    const edges: string[] = [];
    for (const [source, byType] of Object.entries<any>(proposal.workflow.connections)) {
      for (const [type, outputs] of Object.entries<any>(byType)) for (const targets of outputs) for (const target of targets ?? []) edges.push(`${typeOf.get(source)}>${typeOf.get(target.node)}:${type}`);
    }
    for (const [from, to, type] of golden.expect.edges) assert.ok(edges.includes(`${from}>${to}:${type}`), `${from}>${to}:${type} in ${edges.join(", ")}`);
    for (const [type, path, expected] of [...golden.expect.parameters, ...(golden.expect.anyParameters ?? [])]) {
      assert.ok(nodes.some((node) => node.type === type && valueAt(node.parameters, path) === expected), `${type}.${path} = ${expected}`);
    }
    for (const [type, field, expected] of golden.expect.nodeFields ?? []) assert.ok(nodes.some((node) => node.type === type && node[field] === expected), `${type}.${field}`);
    if (golden.expect.diff) {
      assert.deepEqual(proposal.diff.added, golden.expect.diff.added);
      assert.deepEqual(proposal.diff.changed.map((change: any) => change.name), golden.expect.diff.changed);
      assert.deepEqual(proposal.diff.removed, golden.expect.diff.removed);
      // Kept nodes keep their ids.
      for (const node of before.nodes) assert.ok(nodes.some((entry) => entry.id === node.id), node.name);
    }
    // A3b.3: the dry run costs nothing and starts no agent.
    if (golden.expect.testRun) {
      const index = golden.steps.findIndex((step: any) => step.tool === "workflow_test_run");
      const reply = JSON.parse(results[index] ?? "{}");
      assert.equal(reply.status, golden.expect.testRun.status, results[index]);
      assert.equal(reply.dryRun, true);
      assert.equal(reply.costUsd, undefined);
      assert.equal((await json(call(`/api/workflows/executions/${reply.executionId}`))).execution.mode, "builder_test");
    }
    assert.ok(!llm.requests.some((r: any) => !replays.has(firstUser(r))), "no agent session reached the model");
    // The secret of the credential never reached the model.
    assert.ok(!results.some((text) => text.includes(SECRET)));
  });
}
