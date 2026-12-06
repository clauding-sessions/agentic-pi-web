/* eslint-disable @typescript-eslint/no-explicit-any -- the tests read JSON answers and model requests by path */
// Pi Web's A3.2 (lib/workflows/agent-profiles.integration.test.mjs) against the
// real system pi (T9.3/10): structured output corrected in the same session, a
// fallback model after a provider error, a persistent session per memory key,
// a worktree per run, the node budget. The mock provider answers by the
// prompt's tag.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { ChosenFolders } from "@pi2web/files";
import { startMockLlm, writeMockAgentDir, type MockLlm } from "@pi2web/pi-rpc/testing";
import { realPiTestApp, skipWithoutPi as skip } from "@pi2web/server/testing";
import { MODULES } from "./modules.ts";
import { connect, entriesOf, firstUser, node, outputOf, runWorkflow, systemOf, userTexts } from "./workflow-agent.test-support.ts";

let llm: MockLlm;
let home: string;
let project: string;
let repo: string;
const agentDir = () => join(home, "agent");

const answers: Record<string, (request: any) => string[] | { toolCalls: { name: string; arguments: Record<string, unknown> }[] }> = {
  "[structured]": (request) => (userTexts(request).some((text) => text.includes("does not match")) ? ["```json\n{\"title\": \"Fixed\", \"tags\": [\"a\"]}\n```"] : ["Here:\n```json\n{\"title\": 3}\n```"]),
  "[fallback]": () => ["from the fallback"],
  "[persistent]": (request) => [`answer ${userTexts(request).length}`],
  "[worktree]": () => ["worked"],
  "[budget]": (request) => (request.messages?.at(-1)?.role === "tool" ? ["never"] : { toolCalls: [{ name: "read", arguments: { path: "missing.txt" } }] }),
};

before(async () => {
  if (skip) return;
  llm = await startMockLlm({
    reply: (request: any) => {
      const tag = Object.keys(answers).find((key) => firstUser(request).includes(key));
      return tag ? (answers[tag]?.(request) ?? ["?"]) : ["Hi"];
    },
    // The node's model fails with a rate limit; its fallback answers.
    fail: (request: any) => (firstUser(request).includes("[fallback]") && request.model === "mock-1" ? 429 : undefined),
  });
  home = realpathSync(mkdtempSync(join(tmpdir(), "p2w-workflow-a3-")));
  project = join(home, "project");
  repo = join(home, "repo");
  mkdirSync(project);
  mkdirSync(repo);
  writeMockAgentDir(agentDir(), llm.baseUrl);
  const models = JSON.parse(readFileSync(join(agentDir(), "models.json"), "utf8"));
  models.providers.mock.models.push({ id: "mock-spare", contextWindow: 100_000, maxTokens: 1_000 });
  writeFileSync(join(agentDir(), "models.json"), JSON.stringify(models));
  // No retries: the rate limit reaches the node at once.
  const settings = JSON.parse(readFileSync(join(agentDir(), "settings.json"), "utf8"));
  writeFileSync(join(agentDir(), "settings.json"), JSON.stringify({ ...settings, retry: { enabled: false } }));
  const env = { ...process.env, GIT_AUTHOR_NAME: "T", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "T", GIT_COMMITTER_EMAIL: "t@example.com" };
  const git = (...args: string[]) => execFileSync("git", ["-C", repo, ...args], { env });
  git("init", "-q", "-b", "main");
  writeFileSync(join(repo, "a.txt"), "a");
  git("add", ".");
  git("commit", "-qm", "init");
  for (const folder of [project, repo]) await ChosenFolders.at(join(home, ".p2w-state")).add(folder);
});
after(async () => {
  if (skip) return;
  await llm.close();
  rmSync(home, { recursive: true, force: true });
});

const app = (t: Parameters<typeof realPiTestApp>[0]) => realPiTestApp(t, [...MODULES], home, agentDir());

test("A3.2: structured output is validated and corrected in the same session", { skip, timeout: 120_000 }, async (t) => {
  const { call } = app(t);
  const done = await runWorkflow(call, {
    name: "Structured",
    nodes: [
      node("Start", "pi.manualTrigger"),
      node("Agent", "pi.agent", { cwd: project, prompt: "[structured] Summarise", model: "mock/mock-1" }, [200, 0]),
      node("Parser", "pi.outputParser", { schemaType: "fromExample", example: "{\"title\": \"x\", \"tags\": [\"y\"]}", maxCorrections: 1 }, [200, 200]),
    ],
    connections: connect([["Start", "Agent"], ["Parser", "Agent", "ai_outputParser"]]),
  });
  assert.equal(done.execution.status, "success", JSON.stringify(done.runData?.Agent?.[0]?.error));
  const output = outputOf(done, "Agent");
  assert.deepEqual(output.structured, { title: "Fixed", tags: ["a"] });
  const prompts = entriesOf(output.sessionPath).filter((entry) => entry.type === "message" && entry.message.role === "user").map((entry) => JSON.stringify(entry.message.content));
  assert.equal(prompts.length, 2);
  assert.match(prompts[0] ?? "", /JSON Schema/);
  assert.match(prompts[1] ?? "", /does not match/);
});

test("A3.2: a provider error switches to the fallback model and repeats the prompt", { skip, timeout: 120_000 }, async (t) => {
  const { call } = app(t);
  const done = await runWorkflow(call, {
    name: "Fallback",
    nodes: [
      node("Start", "pi.manualTrigger"),
      node("Agent", "pi.agent", { cwd: project, prompt: "[fallback] Go" }, [200, 0]),
      node("Model", "pi.model", { model: "mock/mock-1", fallbacks: { entries: [{ model: "mock/mock-spare", on: ["rate_limit"] }] } }, [200, 200]),
    ],
    connections: connect([["Start", "Agent"], ["Model", "Agent", "ai_model"]]),
  });
  assert.equal(done.execution.status, "success", JSON.stringify(done.runData?.Agent?.[0]?.error));
  const output = outputOf(done, "Agent");
  assert.equal(output.text, "from the fallback");
  assert.deepEqual(output.usedFallback, { provider: "mock", modelId: "mock-spare" });
  assert.equal(llm.requests.filter((request: any) => firstUser(request).includes("[fallback]")).at(-1)?.["model" as never], "mock-spare");
});

test("A3.2: a persistent session continues per memory key and starts anew when the configuration changes", { skip, timeout: 120_000 }, async (t) => {
  const { call } = app(t);
  const flow = (tools: string) => ({
    name: "Persistent",
    nodes: [node("Start", "pi.manualTrigger"), node("Agent", "pi.agent", { cwd: project, prompt: "[persistent] Next", model: "mock/mock-1", sessionMode: "persistent", memoryKey: "customer-1", tools }, [200, 0])],
    connections: connect([["Start", "Agent"]]),
  });
  const first = await runWorkflow(call, flow("read-only"));
  const second = await runWorkflow(call, flow("read-only"), first.workflowId);
  assert.equal(second.execution.status, "success", JSON.stringify(second.runData?.Agent?.[0]?.error));
  const [a, b] = [outputOf(first, "Agent"), outputOf(second, "Agent")];
  assert.equal(a.sessionId, b.sessionId);
  assert.equal(b.text, "answer 2", "the second run continued the conversation");
  // Same workflow, other tools: a new session.
  const third = await runWorkflow(call, flow("chatOnly"), first.workflowId);
  assert.equal(third.execution.status, "success", JSON.stringify(third.runData?.Agent?.[0]?.error));
  assert.notEqual(outputOf(third, "Agent").sessionId, a.sessionId);
});

test("A3.2: a worktree per run is created in a git project and removed after success", { skip, timeout: 120_000 }, async (t) => {
  const { call } = app(t);
  const done = await runWorkflow(call, {
    name: "Isolated",
    nodes: [node("Start", "pi.manualTrigger"), node("Agent", "pi.agent", { cwd: repo, prompt: "[worktree] Edit", model: "mock/mock-1", isolation: "worktree", worktreeCleanup: "onSuccess" }, [200, 0])],
    connections: connect([["Start", "Agent"]]),
  });
  assert.equal(done.execution.status, "success", JSON.stringify(done.runData?.Agent?.[0]?.error));
  const output = outputOf(done, "Agent");
  assert.match(output.worktreeBranch, /^pi-workflow\/isolated\//);
  assert.equal(output.worktreeRemoved, true);
  assert.equal(existsSync(output.worktreePath), false);
  const meta = entriesOf(output.sessionPath)[1];
  assert.equal(meta.customType, "pi-web:workflow-run");
  assert.equal(meta.data.worktreePath, output.worktreePath);
  // The agent worked in the worktree, not in the repository.
  const request = llm.requests.find((r: any) => firstUser(r).includes("[worktree]"));
  assert.ok(systemOf(request).includes(output.worktreePath), "the session ran outside the worktree");
});

test("A3.2: the node budget counts and stops the run", { skip, timeout: 120_000 }, async (t) => {
  const { call } = app(t);
  const done = await runWorkflow(call, {
    name: "Budget",
    nodes: [node("Start", "pi.manualTrigger"), node("Agent", "pi.agent", { cwd: project, prompt: "[budget] Spend", model: "mock/mock-1", limits: { maxTokens: 1 } }, [200, 0])],
    connections: connect([["Start", "Agent"]]),
  });
  assert.equal(done.execution.status, "error");
  assert.equal(done.runData.Agent[0].error.code, "budget_exceeded");
});
