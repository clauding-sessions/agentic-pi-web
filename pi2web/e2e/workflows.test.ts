/* eslint-disable @typescript-eslint/no-explicit-any -- the mock model reads OpenAI requests by path */
// The workflow UI end to end (T9.6; in e2e/, run by `npm run test:slow`: minutes, not the 60 s of `npm test`): Pi Web's acceptance scripts P1–P4 and P6
// and a new one for P7 (e2e/workflows/*.mjs) against the real server, the system pi and a mock
// model. Each script runs in its own Node process with Playwright; this file
// starts what they share: the server with both listeners, an agent folder
// with two models and two agent profiles, and a chosen project folder.
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { startMockLlm, writeMockAgentDir, type MockLlm, type MockToolCalls } from "@pi2web/pi-rpc/testing";
import { skipE2e as skip } from "../src/e2e-support.ts";

const SCRIPTS = new URL("./workflows/", import.meta.url).pathname;
const MAIN = new URL("../src/main.ts", import.meta.url).pathname;

const textOf = (message: any): string => (typeof message?.content === "string" ? message.content : (message?.content ?? []).map((p: any) => p.text ?? "").join(""));
const isBuilder = (request: any): boolean => (request.messages ?? []).some((m: any) => m.role === "system" && textOf(m).includes("Building Pi2Web workflows"));

const greeting = {
  summary: "A manual start, a Greeting field and a Done step.",
  workflow: {
    nodes: [
      { name: "Start", type: "pi.manualTrigger" },
      { name: "Greeting", type: "core.set", parameters: { mode: "manual", assignments: { assignments: [{ id: "a1", name: "greeting", value: "Hello", type: "string" }] } } },
      { name: "Done", type: "core.noOp" },
    ],
    connections: {
      Start: { main: [[{ node: "Greeting", type: "main", index: 0 }]] },
      Greeting: { main: [[{ node: "Done", type: "main", index: 0 }]] },
    },
  },
};

/** The builder's script, as Pi Web's faux model played it: read, propose, test-run (not when asked "again"). */
function builderStep(request: any): string[] | MockToolCalls {
  const messages: any[] = request.messages ?? [];
  let lastUser = messages.length - 1;
  while (lastUser >= 0 && messages[lastUser].role !== "user") lastUser -= 1;
  const prompt = textOf(messages[lastUser]).toLowerCase();
  const results = messages.slice(lastUser + 1).filter((m) => m.role === "tool").map(textOf);
  const proposalId = () => /"proposalId":\s*"([^"]+)"/.exec(results.join("\n"))?.[1] ?? "";
  const script: [string, () => Record<string, unknown>][] = /greeting|conflict|again/.test(prompt)
    ? [["workflow_get", () => ({})], ["workflow_propose", () => greeting], ...(/again/.test(prompt) ? [] : [["workflow_test_run", () => ({ proposalId: proposalId() })] as [string, () => Record<string, unknown>]])]
    : [];
  const step = script[results.length];
  if (step) return { toolCalls: [{ name: step[0], arguments: step[1]() }] };
  return [script.length ? "BUILDER DONE: the proposal is on the canvas." : "BUILDER: tell me what to build."];
}

/** An agent node's answer, in pieces, so the page can watch the run live. */
function agentAnswer(request: any): string[] {
  const last = [...(request.messages ?? [])].reverse().find((m: any) => m.role === "user");
  return ["FAUX ", "ANSWER: ", textOf(last).slice(0, 80)];
}

/** pi's folder: the mock model under two providers' names (Pi Web's faux "e2e-faux/steady" and "quick"), two profiles, subagents on. */
function writeAgentDir(dir: string, baseUrl: string): void {
  writeMockAgentDir(dir, baseUrl);
  const model = (id: string) => ({ id, name: `E2E ${id}`, input: ["text"], contextWindow: 100_000, maxTokens: 1_000, cost: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 } });
  writeFileSync(join(dir, "models.json"), JSON.stringify({ providers: { "e2e-faux": { baseUrl, api: "openai-completions", apiKey: "mock-key", models: [model("steady"), model("quick")] } } }));
  writeFileSync(join(dir, "settings.json"), JSON.stringify({ defaultProvider: "e2e-faux", defaultModel: "steady", retry: { enabled: false } }));
  mkdirSync(join(dir, "agents"));
  writeFileSync(join(dir, "agents", "settings.json"), JSON.stringify({ builtInEnabled: true }));
  writeFileSync(join(dir, "agents", "researcher.md"), '---\ndescription: Finds things out\ntools: read, grep, find, ls\nmodel: e2e-faux/steady\ncolor: "#2f80ed"\n---\nYou research carefully.\n');
  writeFileSync(join(dir, "agents", "reviewer.md"), '---\ndescription: Reviews the result\ntools: read\nmodel: e2e-faux/quick\ncolor: "#27ae60"\n---\nYou review strictly.\n');
}

let llm: MockLlm;
let home: string;
let server: ChildProcess;
let env: Record<string, string>;

before(async () => {
  if (skip) return;
  llm = await startMockLlm({ delayMs: 300, reply: (request) => (isBuilder(request) ? builderStep(request) : agentAnswer(request)) });
  home = realpathSync(mkdtempSync(join(tmpdir(), "p2w-workflows-e2e-")));
  writeAgentDir(join(home, ".pi", "agent"), llm.baseUrl);
  const project = join(home, "project");
  mkdirSync(project);
  server = spawn(process.execPath, [MAIN], { env: { PATH: process.env.PATH, HOME: home, PI_OFFLINE: "1", P2W_PORT: "0", P2W_PUBLIC_PORT: "0" } });
  const { startUrl, publicUrl } = await new Promise<{ startUrl: string; publicUrl: string }>((resolve, reject) => {
    let out = "";
    const timer = setTimeout(() => reject(new Error(`server did not start: ${out}`)), 15_000);
    server.stdout?.on("data", (d) => {
      out += d;
      const start = /Open: (\S+)/.exec(out)?.[1];
      const pub = /Public routes \(webhooks, forms, chats\): (\S+)/.exec(out)?.[1];
      if (start && pub) {
        clearTimeout(timer);
        resolve({ startUrl: start, publicUrl: pub });
      }
    });
  });
  // The scripts start no pi: they inherit the environment for Playwright (its browsers, NODE_PATH).
  env = { ...(process.env as Record<string, string>), E2E_START_URL: startUrl, E2E_PUBLIC_URL: publicUrl, E2E_PROJECT: project, E2E_ARTIFACTS: join(home, "screenshots") };
});

after(async () => {
  if (skip) return;
  server.kill("SIGTERM");
  await new Promise((resolve) => server.once("exit", resolve));
  await llm.close();
  rmSync(home, { recursive: true, force: true });
});

/** Runs one script; its output is the failure message. */
async function run(script: string): Promise<void> {
  const child = spawn(process.execPath, [join(SCRIPTS, script)], { env, cwd: SCRIPTS });
  let out = "";
  child.stdout.on("data", (d) => (out += d));
  child.stderr.on("data", (d) => (out += d));
  const code = await new Promise<number | null>((resolve) => child.once("exit", resolve));
  assert.equal(code, 0, `${script}:\n${out.slice(-4000)}`);
}

const scenarios: [string, string][] = [
  ["P1 editor: build, edit, executions, themes", "editor.mjs"],
  ["P2 triggers: credentials, webhook with header auth, mapping, expressions, activation", "triggers.mjs"],
  ["P3a agents: profiles, subagents, a live run, save as profile", "agents.mjs"],
  ["P3b Build with pi: proposal, review, undo, discard, conflict, dry run", "builder.mjs"],
  ["P4 flow and data: Code node, files, retry, debug in editor, wait", "flow-data.mjs"],
  ["P6 extras: templates, hosted form and chat, evaluations, insights, German", "extras.mjs"],
  ["P7 plugins: the bundled connectors in the settings and the Node Creator", "plugins.mjs"],
];

for (const [name, script] of scenarios) {
  test(name, { skip, timeout: 600_000 }, () => run(script));
}
