/* eslint-disable @typescript-eslint/no-explicit-any -- the tests read JSON answers and pi's records by path */
// T12.6 acceptance: a remote PC whose pi has no logins of its own works with
// the orchestrator's models. The orchestrator's pi holds the only key the
// model accepts; the PC's requests run through it, the cost is recorded for
// the device, and the key appears in no file of the PC. Switched back to its
// own logins, the PC gets the orchestrator's refusal. Both sides run the real
// system pi against the mock model.
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { skipWithoutPi as skip } from "@pi2web/server/testing";
import { events, json, remotePcApp, until } from "./remote.test-support.ts";

const SECRET = "sk-orchestrator-only-5d1e9a";

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    const stats = statSync(path, { throwIfNoEntry: false });
    return stats?.isDirectory() ? files(path) : stats?.isFile() ? [path] : [];
  });
}

// The runner names a new session after its first reply (T14.11): that request
// runs through the orchestrator's models too and is the device's cost as well.
const isTitleRequest = (body: any) => body?.messages?.[0]?.role === "system" && String(body.messages[0].content).startsWith("You name chat sessions");
const chatRequests = (requests: unknown[]) => requests.filter((body) => !isTitleRequest(body));

const assistantText = (seen: any[]) =>
  seen
    .filter((e) => e.type === "message_end" && e.message?.role === "assistant")
    .map((e) => ({ text: (e.message.content ?? []).map((part: any) => part.text ?? "").join(""), error: e.message.errorMessage as string | undefined }));

test("a runner without its own logins works through the orchestrator's models; the key never reaches the PC", { skip, timeout: 180_000 }, async (t) => {
  const app = await remotePcApp(t, { llm: { apiKey: SECRET, reply: () => ["Proxied", " answer"] }, orchestratorKey: SECRET, pcWithoutModels: true });
  const { call, deviceId, project, root, llm, runner } = app;
  const device = async () => (await json(call("/api/remote"))).devices.find((d: any) => d.id === deviceId);
  assert.equal((await device()).models, "own");
  assert.equal((await call(`/api/remote/devices/${deviceId}/models`, { mode: "everything" }, "PUT")).status, 400);
  assert.equal((await call("/api/remote/devices/nobody/models", { mode: "orchestrator" }, "PUT")).status, 404);
  const switched = await json(call(`/api/remote/devices/${deviceId}/models`, { mode: "orchestrator" }, "PUT"));
  assert.equal(switched.devices.find((d: any) => d.id === deviceId).models, "orchestrator");

  // A new session on the PC starts with the orchestrator's default model and answers through it.
  const cwd = `/@remote/${deviceId}${project}`;
  const { sessionId } = await json(call("/api/agent/new", { cwd, type: "ensure_session" }));
  const stream = await events(call, sessionId);
  t.after(() => stream.close());
  const { state } = await json(call(`/api/agent/${sessionId}?systemPrompt=0`));
  assert.equal(`${state.model?.provider}/${state.model?.id}`, "mock/mock-1");
  await call(`/api/agent/${sessionId}`, { type: "prompt", message: "Hello" });
  await until(() => stream.seen.some((e) => e.type === "agent_end"), "the reply");
  assert.deepEqual(assistantText(stream.seen), [{ text: "Proxied answer", error: undefined }]);
  await until(() => llm.requests.some(isTitleRequest), "the session's title");
  assert.equal(chatRequests(llm.requests).length, 1, "one request, made with the orchestrator's key");
  assert.ok(JSON.stringify(chatRequests(llm.requests)[0]).includes("Hello"));
  assert.equal(llm.requests.length, 2, "the reply and the title");

  // The cost is the device's: the reply and the title.
  const usage = await until(async () => ((await device()).usage.month.requests >= 2 ? (await device()).usage : undefined), "the device's usage");
  assert.equal(usage.month.requests, 2);
  assert.equal(usage.month.input, 20);
  assert.equal(usage.month.output, 4);
  assert.ok(usage.month.cost > 0, JSON.stringify(usage));

  // The session resumes on the orchestrator's models too.
  await app.processes.close(sessionId);
  await until(() => !app.processes.get(sessionId), "the session to close");
  await until(() => !runner.status().sessions.some((s) => s.sessionId === sessionId.split(".").at(-1) && s.state !== "exited"), "the PC's run to end");
  const resumed = await events(call, sessionId);
  t.after(() => resumed.close());
  await call(`/api/agent/${sessionId}`, { type: "prompt", message: "Again" });
  await until(() => resumed.seen.some((e) => e.type === "agent_end"), "the resumed reply");
  assert.deepEqual(assistantText(resumed.seen), [{ text: "Proxied answer", error: undefined }]);

  // The key is on no file of the PC: not in its pi home, its session files, its runner folder or its audit log.
  const pcFiles = files(join(root, "pc"));
  assert.ok(pcFiles.some((path) => path.endsWith(".jsonl")), "the PC wrote its session");
  for (const path of pcFiles) assert.ok(!readFileSync(path, "utf8").includes(SECRET), path);

  // Back on its own logins (it has none), the PC's next request is refused by the orchestrator.
  await json(call(`/api/remote/devices/${deviceId}/models`, { mode: "own" }, "PUT"));
  resumed.seen.length = 0;
  await call(`/api/agent/${sessionId}`, { type: "prompt", message: "Once more" });
  await until(() => resumed.seen.some((e) => e.type === "agent_end"), "the refused reply");
  assert.match(assistantText(resumed.seen).at(-1)?.error ?? "", /own logins/);
  assert.equal(chatRequests(llm.requests).length, 2, "the resumed reply; the refused one never reached the model");
  assert.equal(llm.requests.length, 3);
  const audit = await json(call("/api/remote/audit?limit=100"));
  assert.deepEqual(
    audit.entries.filter((e: any) => e.event === "device.models").map((e: any) => e.fields?.mode ?? e.mode),
    ["own", "orchestrator"],
    "newest first",
  );
});
