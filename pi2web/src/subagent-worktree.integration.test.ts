/* eslint-disable @typescript-eslint/no-explicit-any -- the tests read JSON answers and model requests by path */
// A subagent's worktree isolation against the real system pi (T14.6, T7.3/4):
// the child works in a worktree of its own, removed when its run ends unless
// it still has changes; the parent is told which. In the sandbox the main
// repository's `.git` is writable, so the child commits there.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { findLauncher } from "@pi2web/sandbox";
import { startMockLlm, writeMockAgentDir, type MockLlm } from "@pi2web/pi-rpc/testing";
import { realPiTestApp, skipWithoutPi as skip } from "@pi2web/server/testing";
import { MODULES } from "./modules.ts";

let llm: MockLlm;
let home: string;
const agentDir = () => join(home, "agent");
const repo = () => join(home, "repo");
const noSandbox = skip || (findLauncher(process.platform, process.env.PATH) ? false : "no sandbox program (bwrap) installed");

const systemOf = (request: any): string => request.messages?.find((m: any) => m.role === "system")?.content ?? "";
const textOf = (message: any): string => (typeof message?.content === "string" ? message.content : (message?.content ?? []).map((p: any) => p.text ?? "").join(""));
const firstUser = (request: any): string => textOf(request.messages?.find((m: any) => m.role === "user"));
const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.email=t@example.invalid", "-c", "user.name=T", ...args], { cwd, encoding: "utf8" });

const CHILD_COMMANDS: Record<string, string> = {
  commit: "echo x > a.txt && git add a.txt && git -c user.email=t@example.invalid -c user.name=T commit -qm from-child && git log --format=%s -1",
  leave: "echo y > dirty.txt",
};

before(async () => {
  if (skip) return;
  llm = await startMockLlm({
    reply: (request: any) => {
      const last = request.messages?.at(-1);
      if (last?.role === "tool") return ["Done"];
      if (systemOf(request).includes("Isolated at work")) {
        const command = CHILD_COMMANDS[firstUser(request)];
        return command ? { toolCalls: [{ name: "bash", arguments: { command } }] } : ["Nothing to do"];
      }
      const task = /^isolate (\w+)$/.exec(textOf(last))?.[1];
      return task ? { toolCalls: [{ name: "Agent", arguments: { subagent_type: "isolated", prompt: task, description: "Iso" } }] } : ["Hi"];
    },
  });
  home = mkdtempSync(join(tmpdir(), "p2w-subagent-worktree-"));
  writeMockAgentDir(agentDir(), llm.baseUrl);
  mkdirSync(join(agentDir(), "agents"), { recursive: true });
  writeFileSync(join(agentDir(), "agents", "settings.json"), JSON.stringify({ version: 1, builtInEnabled: true }));
  writeFileSync(join(agentDir(), "agents", "isolated.md"), "---\nname: isolated\ndescription: Isolated\ntools: bash\nisolation: worktree\n---\nIsolated at work.\n");
  mkdirSync(repo());
  git(repo(), "init", "-q", "-b", "main");
  writeFileSync(join(repo(), "README.md"), "repo\n");
  git(repo(), "add", "README.md");
  git(repo(), "commit", "-qm", "init");
  mkdirSync(join(home, "plain"));
});
after(async () => {
  if (skip) return;
  await llm.close();
  rmSync(home, { recursive: true, force: true });
});

const json = async (res: Response | Promise<Response>): Promise<any> => (await res).json();

async function settle(processes: { get(id: string): { running: boolean } | undefined }, id: string) {
  for (let i = 0; i < 200 && processes.get(id)?.running !== false; i++) await new Promise((r) => setTimeout(r, 50));
  for (let i = 0; i < 600 && processes.get(id)?.running; i++) await new Promise((r) => setTimeout(r, 50));
}

/** The parent's Agent result for `isolate <task>` in `cwd`. */
async function isolate(t: Parameters<typeof realPiTestApp>[0], task: string, cwd = repo(), sandbox?: { enabled: boolean; network: boolean }): Promise<any> {
  const { call, processes } = realPiTestApp(t, [...MODULES], home, agentDir());
  const { sessionId } = await json(call("/api/agent/new", { cwd, type: "prompt", message: `isolate ${task}`, ...(sandbox ? { sandbox } : {}) }));
  await settle(processes, sessionId);
  return (await json(call(`/api/sessions/${sessionId}`))).context.messages.find((m: any) => m.role === "toolResult");
}

test("real pi: an isolated child's clean worktree is removed when its run ends; the branch stays", { skip, timeout: 120_000 }, async (t) => {
  const result = await isolate(t, "nothing");
  assert.equal(result.details.status, "completed");
  const { worktreePath, worktreeBranch } = result.details;
  assert.match(worktreeBranch, /^pi-web-agent-[0-9a-f-]{36}$/);
  assert.equal(worktreePath, join(`${repo()}-worktrees`, worktreeBranch));
  assert.match(textOf(result), new RegExp(`completed\\.\\n\\nIts worktree was removed; branch ${worktreeBranch} keeps any commits it made\\.\\n\\nNothing to do$`));
  assert.equal(existsSync(worktreePath), false);
  assert.match(git(repo(), "branch", "--list", worktreeBranch), new RegExp(worktreeBranch));
  // The child ran in its worktree: pi names its folder in the prompt.
  assert.ok(systemOf(llm.requests.findLast((r: any) => systemOf(r).includes("Isolated at work"))).includes(worktreePath));
});

test("real pi: a worktree with uncommitted files is kept, and the parent is told where", { skip, timeout: 120_000 }, async (t) => {
  const result = await isolate(t, "leave");
  const { worktreePath, worktreeBranch } = result.details;
  assert.match(textOf(result), new RegExp(`Its worktree was kept at ${worktreePath} \\(branch ${worktreeBranch}\\) because it still has uncommitted or untracked files\\.`));
  assert.equal(existsSync(join(worktreePath, "dirty.txt")), true);
  assert.ok(!textOf(result).includes("--force"), "git's own words stay out of the text");
});

test("real pi: outside a git repository an isolated child is refused", { skip, timeout: 120_000 }, async (t) => {
  const result = await isolate(t, "nothing", join(home, "plain"));
  assert.equal(result.isError, true);
  assert.match(textOf(result), /Worktree isolation failed: .* It needs the session folder to be in a git repository\./);
});

test("real pi: in the sandbox the child commits to the main repository's .git", { skip: noSandbox, timeout: 180_000 }, async (t) => {
  const result = await isolate(t, "commit", repo(), { enabled: true, network: false });
  assert.equal(result.details.status, "completed", textOf(result));
  const branch = result.details.worktreeBranch as string;
  assert.match(textOf(result), /Its worktree was removed; branch .* keeps any commits it made\./);
  assert.equal(git(repo(), "log", "--format=%s", "-1", branch).trim(), "from-child");
  const childRun: any = llm.requests.findLast((r: any) => systemOf(r).includes("Isolated at work") && r.messages.at(-1)?.role === "tool");
  assert.match(textOf(childRun.messages.at(-1)), /from-child/);
});
