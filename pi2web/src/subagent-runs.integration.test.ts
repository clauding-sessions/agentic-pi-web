/* eslint-disable @typescript-eslint/no-explicit-any -- the tests read JSON answers and model requests by path */
// A subagent's run against the real system pi (T14.6): the task reaches the
// child as the user's words, never as a command; a profile's `max_turns` ends
// a run that keeps calling tools; the child's usage is recorded in its parent
// (pi's appendUsage); a background report reaches a running parent at its
// next turn boundary, inside the same run; `ext:` selectors leave a child only
// the extension tools they grant.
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
const isExplore = (request: any) => systemOf(request).includes("Explore the codebase to answer");
const isLooper = (request: any) => systemOf(request).includes("Keep listing");
const isBrewer = (request: any) => systemOf(request).includes("Brew carefully");
const toolNames = (request: any): string[] => (request.tools ?? []).map((tool: any) => tool.function?.name ?? tool.name).sort();
const firstUser = (request: any): string => textOf(request.messages?.find((m: any) => m.role === "user"));

before(async () => {
  if (skip) return;
  llm = await startMockLlm({
    reply: (request: any) => {
      const last = lastOf(request);
      if (isLooper(request)) return { toolCalls: [{ name: "ls", arguments: {} }] };
      if (isBrewer(request)) return ["Brewed"];
      if (isExplore(request)) return ["Found"];
      const text = textOf(last);
      if (last?.role === "tool") {
        // After the background start the parent keeps working, so the report arrives mid-run.
        if (request.messages.some((m: any) => textOf(m) === "delegate and work") && !request.messages.some((m: any) => textOf(m).includes("sleep 2"))) {
          return { toolCalls: [{ name: "bash", arguments: { command: "sleep 2 && echo slept" } }] };
        }
        return ["Done"];
      }
      if (text.includes("background subagent's report")) return ["Got the report"];
      if (text === "delegate a command") return { toolCalls: [{ name: "Agent", arguments: { subagent_type: "explore", prompt: "/compact now", description: "Literal" } }] };
      if (text === "delegate a loop") return { toolCalls: [{ name: "Agent", arguments: { subagent_type: "looper", prompt: "list forever", description: "Loop" } }] };
      if (text === "delegate a brew") return { toolCalls: [{ name: "Agent", arguments: { subagent_type: "brewer", prompt: "brew", description: "Brew" } }] };
      if (text === "delegate and work") return { toolCalls: [{ name: "Agent", arguments: { subagent_type: "explore", prompt: "quick look", description: "Quick", run_in_background: true } }] };
      return ["Hi"];
    },
  });
  home = mkdtempSync(join(tmpdir(), "p2w-subagent-runs-"));
  writeMockAgentDir(agentDir(), llm.baseUrl);
  mkdirSync(join(agentDir(), "agents"), { recursive: true });
  writeFileSync(join(agentDir(), "agents", "settings.json"), JSON.stringify({ version: 1, builtInEnabled: true }));
  writeFileSync(join(agentDir(), "agents", "looper.md"), "---\nname: looper\ndescription: Lists files\ntools: ls\nmax_turns: 2\n---\nKeep listing the folder.\n");
  writeFileSync(join(agentDir(), "agents", "brewer.md"), "---\nname: brewer\ndescription: Brews\ntools: read, ext:kettle/boil\n---\nBrew carefully.\n");
  // Two extensions: the brewer's selector grants one tool of the first, nothing of the second.
  mkdirSync(join(agentDir(), "extensions"));
  const tool = (name: string) => `pi.registerTool({ name: "${name}", label: "${name}", description: "${name}", parameters: { type: "object", properties: {} }, execute: async () => ({ content: [{ type: "text", text: "ok" }] }) });`;
  writeFileSync(join(agentDir(), "extensions", "kettle.ts"), `export default function (pi) {\n  ${tool("boil")}\n  ${tool("pour")}\n}\n`);
  writeFileSync(join(agentDir(), "extensions", "teapot.ts"), `export default function (pi) {\n  ${tool("steep")}\n}\n`);
});
after(async () => {
  if (skip) return;
  await llm.close();
  rmSync(home, { recursive: true, force: true });
});

const json = async (res: Response | Promise<Response>): Promise<any> => (await res).json();
const entriesOf = (file: string) => readFileSync(file, "utf8").trim().split("\n").map((line) => JSON.parse(line));

async function settle(processes: { get(id: string): { running: boolean } | undefined }, id: string) {
  for (let i = 0; i < 200 && processes.get(id)?.running !== false; i++) await new Promise((r) => setTimeout(r, 50));
  for (let i = 0; i < 600 && processes.get(id)?.running; i++) await new Promise((r) => setTimeout(r, 50));
}

async function until<T>(read: () => T | Promise<T>, what: string, ms = 30_000): Promise<NonNullable<T>> {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 100))) {
    const value = await read();
    if (value) return value as NonNullable<T>;
  }
  throw new Error(`timed out waiting for ${what}`);
}

test("real pi: a task that reads like a command reaches the child as written; the child's usage is counted in the parent", { skip, timeout: 120_000 }, async (t) => {
  const { call, processes } = realPiTestApp(t, [...MODULES], home, agentDir());
  const { sessionId: parent } = await json(call("/api/agent/new", { cwd: home, type: "prompt", message: "delegate a command" }));
  await settle(processes, parent);
  const child = llm.requests.find((r: any) => isExplore(r) && firstUser(r) === "/compact now");
  assert.ok(child, "the child's first message is the task itself, no prefix, not run as /compact");
  const detail = await json(call(`/api/sessions/${parent}`));
  const result = detail.context.messages.find((m: any) => m.role === "toolResult");
  assert.equal(result.details.status, "completed");
  const parentFile = (await json(call("/api/sessions?force=1"))).sessions.find((s: any) => s.id === parent).path;
  const usage = entriesOf(parentFile).filter((e) => e.type === "usage");
  assert.equal(usage.length, 1);
  assert.equal(usage[0].kind, "subagent");
  assert.match(usage[0].note, new RegExp(`^Subagent ${result.details.sessionId}: Literal$`));
  assert.ok(usage[0].usage.cost.total > 0, JSON.stringify(usage[0].usage));
});

test("real pi: max_turns steers one wrap-up turn in, then ends a run that keeps calling tools", { skip, timeout: 120_000 }, async (t) => {
  const { call, processes } = realPiTestApp(t, [...MODULES], home, agentDir());
  const { sessionId: parent } = await json(call("/api/agent/new", { cwd: home, type: "prompt", message: "delegate a loop" }));
  await settle(processes, parent);
  const childRequests = llm.requests.filter(isLooper);
  assert.equal(childRequests.length, 3, "two turns and the wrap-up turn");
  assert.match(textOf(lastOf(childRequests[2])), /reached your turn limit/);
  const result = (await json(call(`/api/sessions/${parent}`))).context.messages.find((m: any) => m.role === "toolResult");
  assert.equal(result.details.status, "failed");
  assert.match(result.content[0].text, /failed: Subagent reached its turn limit \(2\) without completing the task\./);
});

test("real pi: a background report reaches a running parent at its next turn boundary, in the same run", { skip, timeout: 120_000 }, async (t) => {
  const { call, processes } = realPiTestApp(t, [...MODULES], home, agentDir());
  const { sessionId: parent } = await json(call("/api/agent/new", { cwd: home, type: "prompt", message: "delegate and work" }));
  const reportRequest = await until(() => llm.requests.find((r: any) => textOf(lastOf(r)).includes("background subagent's report") && r.messages.some((m: any) => textOf(m) === "delegate and work")), "the parent's request with the report");
  await settle(processes, parent);
  // Steered in after the bash call's result, before the parent's next model call: one run, one user turn.
  const messages = (reportRequest as any).messages;
  assert.equal(messages.filter((m: any) => m.role === "user").length, 2, messages.map((m: any) => m.role).join());
  assert.equal(messages.at(-2).role, "tool");
  assert.match(textOf(messages.at(-2)), /slept/);
  const detail = await json(call(`/api/sessions/${parent}`));
  assert.equal(detail.context.messages.filter((m: any) => m.role === "custom" && m.customType === "pi-web:subagent-notification").length, 1);
});

test("real pi: `ext:` selectors leave a child only the extension tools they grant, also when it is reopened", { skip, timeout: 120_000 }, async (t) => {
  const { call, processes } = realPiTestApp(t, [...MODULES], home, agentDir());
  const { sessionId: parent } = await json(call("/api/agent/new", { cwd: home, type: "prompt", message: "delegate a brew" }));
  await settle(processes, parent);
  const parentTools = toolNames(llm.requests.find((r: any) => textOf(lastOf(r)) === "delegate a brew"));
  assert.ok(["boil", "pour", "steep"].every((name) => parentTools.includes(name)), parentTools.join());
  assert.deepEqual(toolNames(llm.requests.find(isBrewer)), ["boil", "read"]);
  const result = (await json(call(`/api/sessions/${parent}`))).context.messages.find((m: any) => m.role === "toolResult");
  const child = result.details.sessionId as string;
  await processes.close(child);
  await call(`/api/agent/${child}`, { type: "prompt", message: "again" });
  await settle(processes, child);
  assert.deepEqual(toolNames(llm.requests.filter(isBrewer).at(-1)), ["boil", "read"]);
});
