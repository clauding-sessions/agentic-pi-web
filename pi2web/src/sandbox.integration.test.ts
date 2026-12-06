/* eslint-disable @typescript-eslint/no-explicit-any -- the tests read JSON answers and model requests by path */
// The session sandbox against the real system pi and bubblewrap (T8.1): with
// it on, a command the model runs, a `!` command and pi's read tool cannot
// reach ~/.ssh or pi's own folder, while the project stays writable; without
// it the same read succeeds. The choice stays in the session across a restart.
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

const skip = skipWithoutPi || (findLauncher(process.platform, process.env.PATH) ? false : "no sandbox program (bwrap) installed");

let llm: MockLlm;
let home: string;
const agentDir = () => join(home, "agent");
const secret = () => join(home, ".ssh", "id_test");

const lastOf = (request: any): any => request.messages?.at(-1);
const textOf = (message: any): string => (typeof message?.content === "string" ? message.content : (message?.content ?? []).map((p: any) => p.text ?? "").join(""));

before(async () => {
  if (skip) return;
  llm = await startMockLlm({
    reply: (request: any) => {
      const last = lastOf(request);
      if (last?.role === "tool") return ["Done"];
      const text = textOf(last);
      if (text.startsWith("run ")) return { toolCalls: [{ name: "bash", arguments: { command: text.slice(4) } }] };
      if (text.startsWith("read ")) return { toolCalls: [{ name: "read", arguments: { path: text.slice(5) } }] };
      return ["Hi"];
    },
  });
  home = mkdtempSync(join(tmpdir(), "p2w-sandbox-real-"));
  writeMockAgentDir(agentDir(), llm.baseUrl);
  mkdirSync(join(home, ".ssh"), { recursive: true });
  writeFileSync(secret(), "secret key\n");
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

/** The last tool result's text in the session. */
async function lastToolResult(call: any, id: string): Promise<{ text: string; isError: boolean }> {
  const detail = await json(call(`/api/sessions/${id}`));
  const result = detail.context.messages.findLast((m: any) => m.role === "toolResult");
  return { text: textOf(result), isError: result?.isError === true };
}

test("real pi: ~/.ssh is out of reach in the sandbox and readable without it; the project stays writable", { skip, timeout: 180_000 }, async (t) => {
  const { call, processes } = realPiTestApp(t, [...MODULES], home, agentDir());
  const cwd = join(home, "project");
  mkdirSync(cwd, { recursive: true });
  const prompt = async (id: string, message: string) => {
    await json(call(`/api/agent/${id}`, { type: "prompt", message }));
    await settle(processes, id);
    return lastToolResult(call, id);
  };

  const created = await json(call("/api/agent/new", { cwd, type: "prompt", message: `run cat ${secret()}`, sandbox: { enabled: true, network: false } }));
  const id = created.sessionId as string;
  await settle(processes, id);
  const inside = await lastToolResult(call, id);
  assert.equal(inside.text.includes("secret key"), false, inside.text);
  // It ran, in the sandbox: the file is not there, not merely refused.
  assert.match(inside.text, /No such file or directory/, inside.text);
  assert.deepEqual((await json(call(`/api/agent/${id}`, { type: "get_sandbox" }))).data, { enabled: true, network: false, state: "on" });
  // The session's detail names the stored choice (the composer shows it without starting pi).
  assert.deepEqual((await json(call(`/api/sessions/${id}`))).sandbox, { enabled: true, network: false });

  assert.equal((await prompt(id, `run cat ${join(agentDir(), "models.json")}`)).text.includes("baseUrl"), false, "pi's folder is hidden");
  const read = await prompt(id, `read ${secret()}`);
  assert.equal(read.isError, true);
  assert.match(read.text, /sandbox/);
  await prompt(id, "run echo made > made.txt");
  assert.equal(readFileSync(join(cwd, "made.txt"), "utf8"), "made\n");
  const net = await prompt(id, "run cat /proc/net/dev");
  assert.equal(/^\s*(eth|en|wl)/m.test(net.text), false, net.text);
  const bang = await json(call(`/api/agent/${id}`, { type: "bash", command: `cat ${secret()}` }));
  assert.equal(JSON.stringify(bang.data).includes("secret key"), false, JSON.stringify(bang.data));

  // The choice is in the session: a new pi on the file runs sandboxed from its start (and runs, not refused).
  await processes.close(id);
  const restarted = await prompt(id, `run cat ${secret()}`);
  assert.match(restarted.text, /No such file or directory/, restarted.text);
  assert.equal((await json(call(`/api/agent/${id}`, { type: "get_sandbox" }))).data.state, "on");

  // A granted folder in the hidden home: writable once saved, in the running session; hidden again once taken back.
  const shared = join(home, "shared");
  mkdirSync(shared);
  const grant = async (folders: unknown[]) => assert.equal((await call("/api/sandbox/settings", { settings: { version: 1, folders, projects: [] } }, "PUT")).status, 200);
  await grant([{ path: shared, access: "write" }]);
  await prompt(id, `run echo shared > ${join(shared, "x.txt")}`);
  assert.equal(readFileSync(join(shared, "x.txt"), "utf8"), "shared\n");
  await grant([]);
  assert.match((await prompt(id, `run cat ${join(shared, "x.txt")}`)).text, /No such file or directory/);

  const off = await json(call(`/api/agent/${id}`, { type: "set_sandbox", enabled: false, network: true }));
  assert.deepEqual(off.data, { enabled: false, network: true, state: "off" });
  assert.equal((await json(call(`/api/sessions/${id}`))).sandbox, undefined);
  assert.match((await prompt(id, `run cat ${secret()}`)).text, /secret key/, "without the sandbox the same read works");
});

test("real pi: a folder the sandbox cannot protect is refused, and no session is left", { skip, timeout: 60_000 }, async (t) => {
  const { call, processes } = realPiTestApp(t, [...MODULES], home, agentDir());
  const res = await call("/api/agent/new", { cwd: home, type: "ensure_session", sandbox: { enabled: true, network: false } });
  assert.equal(res.status, 409);
  assert.match((await json(res)).error, /project folder/);
  assert.equal(processes.sessions().length, 0);
  assert.equal(existsSync(join(home, "made.txt")), false);
});

test("real pi: a new session that names no sandbox gets its project's choice; an explicit off stays off; an unreadable file starts it on", { skip, timeout: 90_000 }, async (t) => {
  const { call } = realPiTestApp(t, [...MODULES], home, agentDir());
  const project = join(home, "chosen");
  mkdirSync(project, { recursive: true });
  const saved = await call("/api/sandbox/settings", { settings: { version: 1, folders: [], projects: [{ path: project, enabled: true, network: false }] } }, "PUT");
  assert.equal(saved.status, 200);
  const stateOf = async (body: Record<string, unknown>) => {
    const created = await json(call("/api/agent/new", { cwd: project, type: "ensure_session", ...body }));
    return (await json(call(`/api/agent/${created.sessionId}`, { type: "get_sandbox" }))).data;
  };

  assert.deepEqual(await stateOf({}), { enabled: true, network: false, state: "on" });
  assert.equal((await stateOf({ sandbox: { enabled: false, network: true } })).state, "off");

  writeFileSync(join(home, ".p2w-state", "sandbox.json"), "{ not json");
  const unreadable = await stateOf({});
  assert.equal(unreadable.state, "on");
  assert.equal(unreadable.network, true);
});

test("real pi: a session's own folders are granted to it alone, kept across on/off and a restart, taken back with an empty list", { skip, timeout: 120_000 }, async (t) => {
  const { call, processes } = realPiTestApp(t, [...MODULES], home, agentDir());
  const cwd = join(home, "own-folders");
  const mine = join(home, "mine");
  mkdirSync(cwd, { recursive: true });
  mkdirSync(mine, { recursive: true });
  const folders = [{ path: mine, access: "write" }];
  const created = await json(call("/api/agent/new", { cwd, type: "ensure_session", sandbox: { enabled: true, network: false, folders } }));
  const id = created.sessionId as string;
  const prompt = async (message: string) => {
    await json(call(`/api/agent/${id}`, { type: "prompt", message }));
    await settle(processes, id);
    return lastToolResult(call, id);
  };
  assert.deepEqual((await json(call(`/api/agent/${id}`, { type: "get_sandbox" }))).data, { enabled: true, network: false, state: "on", folders });
  await prompt(`run echo mine > ${join(mine, "a.txt")}`);
  assert.equal(readFileSync(join(mine, "a.txt"), "utf8"), "mine\n");
  assert.deepEqual((await json(call(`/api/sessions/${id}`))).sandbox, { enabled: true, network: false, folders });

  // Another session of the same project does not get them.
  const other = await json(call("/api/agent/new", { cwd, type: "ensure_session", sandbox: { enabled: true, network: false } }));
  await json(call(`/api/agent/${other.sessionId}`, { type: "prompt", message: `run cat ${join(mine, "a.txt")}` }));
  await settle(processes, other.sessionId);
  assert.match((await lastToolResult(call, other.sessionId)).text, /No such file or directory/);

  // On/off alone keeps them, and so does a new pi on the file.
  assert.deepEqual((await json(call(`/api/agent/${id}`, { type: "set_sandbox", enabled: true, network: true }))).data.folders, folders);
  await processes.close(id);
  assert.match((await prompt(`run cat ${join(mine, "a.txt")}`)).text, /mine/);
  const cleared = await json(call(`/api/agent/${id}`, { type: "set_sandbox", enabled: true, network: true, folders: [] }));
  assert.equal(cleared.data.folders, undefined);
  assert.match((await prompt(`run cat ${join(mine, "a.txt")}`)).text, /No such file or directory/);
  assert.equal((await call(`/api/agent/${id}`, { type: "set_sandbox", enabled: true, network: true, folders: [{ path: "relative", access: "write" }] })).status, 400);
});
