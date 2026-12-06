/* eslint-disable @typescript-eslint/no-explicit-any -- the tests read JSON answers and model requests by path */
// Sensitive places against the real system pi and bubblewrap (T8.1/8): in a
// home granted for writing, a command can write a note but not a shell start
// file, nor make a missing one; freed in Settings › Sandbox, it can. A
// granted pattern (T8.1/3) puts back what matches it.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { findLauncher } from "@pi2web/sandbox";
import { startMockLlm, writeMockAgentDir, type MockLlm } from "@pi2web/pi-rpc/testing";
import { realPiTestApp, skipWithoutPi } from "@pi2web/server/testing";
import { MODULES } from "./modules.ts";

const skip = skipWithoutPi || (findLauncher(process.platform, process.env.PATH)?.platform === "linux" ? false : "no bubblewrap installed");

let llm: MockLlm;
let home: string;
const agentDir = () => join(home, "agent");

const textOf = (message: any): string => (typeof message?.content === "string" ? message.content : (message?.content ?? []).map((p: any) => p.text ?? "").join(""));

before(async () => {
  if (skip) return;
  llm = await startMockLlm({
    reply: (request: any) => {
      const last = request.messages?.at(-1);
      if (last?.role === "tool") return ["Done"];
      const text = textOf(last);
      return text.startsWith("run ") ? { toolCalls: [{ name: "bash", arguments: { command: text.slice(4) } }] } : ["Hi"];
    },
  });
  home = mkdtempSync(join(tmpdir(), "p2w-sensitive-real-"));
  writeMockAgentDir(agentDir(), llm.baseUrl);
  for (const dir of ["notes", "tools/v1/bin", "tools/v2/bin", "project"]) mkdirSync(join(home, dir), { recursive: true });
  writeFileSync(join(home, ".bashrc"), "# start\n");
  writeFileSync(join(home, "tools/v2/bin/tool"), "v2\n");
});
after(async () => {
  if (skip) return;
  await llm.close();
  await rm(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

const json = async (res: Response | Promise<Response>): Promise<any> => (await res).json();

async function settle(processes: { get(id: string): { running: boolean } | undefined }, id: string) {
  for (let i = 0; i < 200 && processes.get(id)?.running !== false; i++) await new Promise((r) => setTimeout(r, 50));
  for (let i = 0; i < 600 && processes.get(id)?.running; i++) await new Promise((r) => setTimeout(r, 50));
}

test("real pi: a home granted for writing keeps its start files; freed, they are writable; patterns grant what matches", { skip, timeout: 180_000 }, async (t) => {
  const { call, processes } = realPiTestApp(t, [...MODULES], home, agentDir());
  const save = async (settings: Record<string, unknown>) => assert.equal((await call("/api/sandbox/settings", { settings: { version: 1, projects: [], ...settings } }, "PUT")).status, 200);
  await save({ folders: [{ path: home, access: "write" }] });
  const created = await json(call("/api/agent/new", { cwd: join(home, "project"), type: "ensure_session", sandbox: { enabled: true, network: false } }));
  const id = created.sessionId as string;
  const run = async (command: string) => {
    await json(call(`/api/agent/${id}`, { type: "prompt", message: `run ${command}` }));
    await settle(processes, id);
    const detail = await json(call(`/api/sessions/${id}`));
    return textOf(detail.context.messages.findLast((m: any) => m.role === "toolResult"));
  };

  await run(`echo note > ${join(home, "notes/n.txt")}`);
  assert.equal(readFileSync(join(home, "notes/n.txt"), "utf8"), "note\n", "the grant holds");
  assert.match(await run(`echo x >> ${join(home, ".bashrc")}`), /Read-only file system/);
  await run(`echo x > ${join(home, ".gitconfig")}`);
  assert.equal(existsSync(join(home, ".gitconfig")), false, "a missing start file cannot be made");
  assert.equal(readFileSync(join(home, ".bashrc"), "utf8"), "# start\n");

  await save({ folders: [{ path: home, access: "write" }], writableSensitive: [join(home, ".bashrc")] });
  await run(`echo freed >> ${join(home, ".bashrc")}`);
  assert.equal(readFileSync(join(home, ".bashrc"), "utf8"), "# start\nfreed\n");

  await save({ folders: [{ path: join(home, "tools/*/bin"), access: "read" }] });
  assert.match(await run(`cat ${join(home, "tools/v2/bin/tool")}`), /v2/);
  assert.match(await run(`cat ${join(home, "notes/n.txt")}`), /No such file or directory/, "what the pattern does not match stays hidden");
});
