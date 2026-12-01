/* eslint-disable @typescript-eslint/no-explicit-any -- the tests read JSON answers by path */
// Fork and clone against the real system pi with a mock model (T4.3): the
// sidebar's Fork (pi --fork), the Fork of a session whose folder is gone into
// another one, Fork from a message and /clone (pi's RPC fork and clone, which
// move the session's process to the copy), and a `session_before_fork`
// handler that says no. pi writes every copy; Pi2Web writes none.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { startMockLlm, writeMockAgentDir, type MockLlm } from "@pi2web/pi-rpc/testing";
import { realPiTestApp, skipWithoutPi as skip, type Call } from "@pi2web/server/testing";
import { MODULES } from "./modules.ts";

let llm: MockLlm;
let home: string;
/** While this file exists, the test extension cancels every fork and clone. */
let refuseMarker: string;

const isTitleRequest = (body: unknown) => {
  const messages = (body as { messages?: { role: string; content: unknown }[] }).messages;
  return messages?.[0]?.role === "system" && String(messages[0].content).startsWith("You name chat sessions");
};

before(async () => {
  if (skip) return;
  llm = await startMockLlm({ reply: (body) => (isTitleRequest(body) ? ["Kettle plan"] : ["Sure"]) });
  home = mkdtempSync(join(tmpdir(), "p2w-fork-real-"));
  const agentDir = join(home, "agent");
  writeMockAgentDir(agentDir, llm.baseUrl);
  refuseMarker = join(home, "refuse-forks");
  mkdirSync(join(agentDir, "extensions"));
  writeFileSync(
    join(agentDir, "extensions", "refuse-fork.ts"),
    `import { existsSync } from "node:fs";
export default function (pi) {
  pi.on("session_before_fork", () => (existsSync(${JSON.stringify(refuseMarker)}) ? { cancel: true } : undefined));
}
`,
  );
});
after(async () => {
  if (skip) return;
  await llm.close();
  rmSync(home, { recursive: true, force: true });
});

const json = async <R = Record<string, any>>(res: Response | Promise<Response>) => (await res).json() as Promise<R>;

async function settle(processes: { get(id: string): { running: boolean } | undefined }, id: string) {
  for (let i = 0; i < 200 && processes.get(id)?.running !== false; i++) await new Promise((r) => setTimeout(r, 50));
  for (let i = 0; i < 200 && processes.get(id)?.running; i++) await new Promise((r) => setTimeout(r, 50));
}

async function waitForName(call: Call, id: string): Promise<string | undefined> {
  for (let i = 0; i < 100; i++) {
    const name = (await json(call("/api/sessions?force=1"))).sessions.find((s: { id: string }) => s.id === id)?.name;
    if (name) return name;
    await new Promise((r) => setTimeout(r, 100));
  }
  return undefined;
}

/** A session in `cwd` with two exchanges and its automatic title. */
async function twoTurns(call: Call, processes: Parameters<typeof settle>[0], cwd: string): Promise<string> {
  const { sessionId } = await json(call("/api/agent/new", { cwd, type: "prompt", message: "plan the kettle" }));
  await settle(processes, sessionId);
  assert.equal(await waitForName(call, sessionId), "Kettle plan");
  await call(`/api/agent/${sessionId}`, { type: "prompt", message: "and the second step" });
  await settle(processes, sessionId);
  return sessionId;
}

const texts = (detail: any) => detail.context.messages.map((m: any) => (typeof m.content === "string" ? m.content : m.content[0]?.text));

test("real pi: the sidebar's Fork copies the session beside it, named, and leaves the source as it was", { skip, timeout: 90_000 }, async (t) => {
  const { call, processes } = realPiTestApp(t, [...MODULES], home, join(home, "agent"));
  const source = await twoTurns(call, processes, home);
  const sourceProc = processes.get(source);
  const sourceFile = (await json(call(`/api/sessions/${source}`))).filePath;
  const before = readFileSync(sourceFile, "utf8");

  const res = await call(`/api/sessions/${source}/fork`, {});
  assert.equal(res.status, 200);
  const { sessionId, session } = await json(res);
  assert.match(session.name, /^Kettle plan · [0-9a-f]{4}$/);
  assert.equal(session.parentSessionId, source);
  assert.deepEqual(session.relation, { kind: "fork", originSessionId: source });
  assert.equal(session.cwd, home);

  const copy = await json(call(`/api/sessions/${sessionId}`));
  assert.deepEqual(texts(copy), ["plan the kettle", "Sure", "and the second step", "Sure"]);
  assert.equal(copy.info.parentSessionId, source);
  // The source: same pi, same file.
  assert.equal(processes.get(source), sourceProc);
  assert.equal(readFileSync(sourceFile, "utf8"), before);
  // A fork of the copy replaces its suffix instead of adding one.
  const again = await json(call(`/api/sessions/${sessionId}/fork`, {}));
  assert.match(again.session.name, /^Kettle plan · [0-9a-f]{4}$/);
  assert.equal(again.session.parentSessionId, sessionId);
});

test("real pi: Fork from a message and /clone move the session's pi to the copy", { skip, timeout: 90_000 }, async (t) => {
  const { call, processes } = realPiTestApp(t, [...MODULES], home, join(home, "agent"));
  const source = await twoTurns(call, processes, home);
  const detail = await json(call(`/api/sessions/${source}`));
  const [firstUser, , secondUser] = detail.context.entryIds as string[];
  const proc = processes.get(source);

  // Fork before the second prompt: the copy holds the first exchange, the composer gets the prompt back.
  const forked = await json(call(`/api/agent/${source}`, { type: "fork", entryId: secondUser }));
  assert.equal(forked.data.cancelled, false);
  assert.equal(forked.data.text, "and the second step");
  const forkId = forked.data.newSessionId;
  assert.equal(processes.get(forkId), proc, "the same pi serves the copy");
  assert.equal(processes.get(source), undefined);
  const fork = await json(call(`/api/sessions/${forkId}`));
  assert.deepEqual(texts(fork), ["plan the kettle", "Sure"]);
  assert.equal(fork.info.parentSessionId, source);
  // The source opens again from its file, whole.
  assert.deepEqual(texts(await json(call(`/api/sessions/${source}`))), ["plan the kettle", "Sure", "and the second step", "Sure"]);

  // /clone of the branch pi is on; the page names that branch's leaf.
  const leaf = fork.leafId;
  const wrongLeaf = await call(`/api/agent/${forkId}`, { type: "clone", leafId: firstUser });
  assert.equal(wrongLeaf.status, 409, "pi can only clone the branch it is on");
  const cloned = await json(call(`/api/agent/${forkId}`, { type: "clone", leafId: leaf }));
  assert.equal(cloned.data.cancelled, false);
  const clone = await json(call(`/api/sessions/${cloned.data.newSessionId}`));
  assert.deepEqual(texts(clone), ["plan the kettle", "Sure"]);
  assert.equal(clone.info.parentSessionId, forkId);

  // Fork at the first prompt: an empty copy, written by pi with its first message.
  const atFirst = await json(call(`/api/agent/${source}`, { type: "fork", entryId: firstUser }));
  const emptyId = atFirst.data.newSessionId;
  assert.equal(atFirst.data.text, "plan the kettle");
  assert.deepEqual(texts(await json(call(`/api/sessions/${emptyId}`))), []);
  await call(`/api/agent/${emptyId}`, { type: "prompt", message: "a fresh start" });
  await settle(processes, emptyId);
  const started = await json(call(`/api/sessions/${emptyId}`));
  assert.deepEqual(texts(started), ["a fresh start", "Sure"]);
  assert.ok(existsSync(started.filePath));
  assert.equal(started.info.parentSessionId, source);
});

test("real pi: a session_before_fork handler that says no keeps the session where it was", { skip, timeout: 90_000 }, async (t) => {
  const { call, processes } = realPiTestApp(t, [...MODULES], home, join(home, "agent"));
  const source = await twoTurns(call, processes, home);
  const detail = await json(call(`/api/sessions/${source}`));
  writeFileSync(refuseMarker, "");
  t.after(() => rmSync(refuseMarker, { force: true }));
  const fork = await json(call(`/api/agent/${source}`, { type: "fork", entryId: detail.context.entryIds[2] }));
  assert.deepEqual(fork.data, { cancelled: true });
  const clone = await json(call(`/api/agent/${source}`, { type: "clone", leafId: detail.leafId }));
  assert.deepEqual(clone.data, { cancelled: true, byExtension: true });
  assert.ok(processes.get(source), "pi still serves the source");
});

test("real pi: a session whose folder is gone is forked into another folder, every entry and its name along", { skip, timeout: 90_000 }, async (t) => {
  const { call, processes } = realPiTestApp(t, [...MODULES], home, join(home, "agent"));
  const project = join(home, "moved-away");
  mkdirSync(project);
  const source = await twoTurns(call, processes, project);
  await processes.close(source);
  rmSync(project, { recursive: true });

  const refused = await call(`/api/agent/${source}`, { type: "prompt", message: "still there?" });
  assert.equal(refused.status, 400);
  assert.equal((await json(refused)).reason, "cwd-missing");
  assert.equal(processes.get(source), undefined);

  const target = join(home, "new-home");
  mkdirSync(target);
  const res = await call(`/api/sessions/${source}/fork`, { cwd: target });
  assert.equal(res.status, 200);
  const { sessionId, session } = await json(res);
  assert.equal(session.cwd, target);
  assert.equal(session.name, "Kettle plan", "the copy keeps the source's name");
  assert.equal(session.parentSessionId, source);
  const copy = await json(call(`/api/sessions/${sessionId}`));
  assert.deepEqual(texts(copy), ["plan the kettle", "Sure", "and the second step", "Sure"]);
  // The copy runs in its folder.
  await call(`/api/agent/${sessionId}`, { type: "prompt", message: "continue here" });
  await settle(processes, sessionId);
  assert.equal(texts(await json(call(`/api/sessions/${sessionId}`))).length, 6);
});
