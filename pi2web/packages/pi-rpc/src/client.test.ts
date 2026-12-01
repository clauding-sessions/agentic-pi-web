import assert from "node:assert/strict";
import { test } from "node:test";
import { RpcClient } from "./client.ts";
import { getCommands, getState, prompt } from "./commands.ts";
import { RpcCommandError, RpcExitError, RpcTimeoutError } from "./errors.ts";
import type { RpcEvent, UiRequest } from "./protocol.ts";
import { FAKE_PI } from "./testing/index.ts";

function start(...flags: string[]) {
  return new RpcClient({
    command: process.execPath,
    args: [FAKE_PI, ...flags],
    env: { PATH: process.env.PATH },
    requestTimeoutMs: 5_000,
  });
}

test("correlates responses and keeps unknown fields", async (t) => {
  const client = start();
  t.after(() => client.close());
  const [state, commands] = await Promise.all([getState(client), getCommands(client)]);
  assert.equal(state.sessionId, "fake");
  assert.equal((state as Record<string, unknown>).extra, "kept");
  assert.deepEqual(commands.map((c) => c.name), ["fake-cmd"]);
});

test("delivers events in order, with U+2028 intact", async (t) => {
  const client = start();
  t.after(() => client.close());
  const events: RpcEvent[] = [];
  const settled = new Promise<void>((resolve) =>
    client.onEvent((e) => {
      events.push(e);
      if (e.type === "agent_settled") resolve();
    }),
  );
  assert.equal(await prompt(client, { message: "hi" }), "started");
  await settled;
  assert.deepEqual(events.map((e) => e.type), ["agent_start", "message_update", "agent_settled"]);
  assert.deepEqual(events[1]?.assistantMessageEvent, { type: "text_delta", delta: "a b" });
});

test("onAnswer sees the answer before the events that follow it", async (t) => {
  const client = start();
  t.after(() => client.close());
  const seen: string[] = [];
  client.onEvent((e) => seen.push(e.type));
  const settled = new Promise<void>((resolve) => client.onEvent((e) => e.type === "agent_settled" && resolve()));
  await client.request({ type: "prompt", message: "hi" }, { onAnswer: () => seen.push("answer") });
  await settled;
  assert.deepEqual(seen, ["answer", "agent_start", "message_update", "agent_settled"]);
});

test("rejects a failed command with pi's message", async (t) => {
  const client = start();
  t.after(() => client.close());
  await assert.rejects(client.request({ type: "fail" }), (e: unknown) => {
    assert.ok(e instanceof RpcCommandError);
    assert.equal(e.command, "fail");
    assert.equal(e.message, "nope");
    return true;
  });
});

test("answers extension dialogs by id", async (t) => {
  const client = start();
  t.after(() => client.close());
  client.onUiRequest((request: UiRequest) => {
    assert.equal(request.method, "select");
    void client.respondUi(request.id, { value: "B" });
  });
  const answer = await client.request({ type: "ask" });
  assert.deepEqual(answer, { type: "extension_ui_response", id: "ui-1", value: "B" });
});

test("reports malformed output and parse failures without breaking the stream", async (t) => {
  const client = start();
  t.after(() => client.close());
  const problems: string[] = [];
  client.onProblem((p) => problems.push(p));
  await client.request({ type: "garbage" });
  assert.deepEqual(problems, ["malformed JSON on stdout", "pi rejected a record: Failed to parse"]);
  assert.equal((await getState(client)).sessionId, "fake");
});

test("a throwing listener is reported and does not stop the others", async (t) => {
  const client = start();
  t.after(() => client.close());
  const problems: string[] = [];
  client.onProblem((p) => problems.push(p));
  client.onEvent(() => {
    throw new TypeError("bad listener");
  });
  const settled = new Promise<void>((resolve) => client.onEvent((e) => e.type === "agent_settled" && resolve()));
  await prompt(client, { message: "hi" });
  await settled;
  assert.equal(problems[0], "a listener threw: TypeError");
});

test("reads records larger than the pipe buffer", async (t) => {
  const client = start();
  t.after(() => client.close());
  const data = (await client.request({ type: "big" })) as { text: string };
  assert.equal(data.text.length, 4 * 1024 * 1024);
});

test("times out a command pi never answers", async (t) => {
  const client = start();
  t.after(() => client.close());
  await assert.rejects(client.request({ type: "silent" }, { timeoutMs: 50 }), RpcTimeoutError);
});

test("rejects pending and later commands when pi crashes", async () => {
  const client = start();
  const pending = client.request({ type: "silent" }, { timeoutMs: 0 });
  await assert.rejects(client.request({ type: "crash" }), RpcExitError);
  await assert.rejects(pending, RpcExitError);
  const exit = await client.exited;
  assert.equal(exit.code, 3);
  assert.match(client.stderr, /boom/);
  assert.equal(client.running, false);
  await assert.rejects(client.request({ type: "get_state" }), RpcExitError);
});

test("reports a missing binary as a spawn error", async () => {
  const client = new RpcClient({ command: "/nonexistent/pi", args: [], env: {} });
  await assert.rejects(client.request({ type: "get_state" }), RpcExitError);
  const exit = await client.exited;
  assert.equal((exit.spawnError as NodeJS.ErrnoException | undefined)?.code, "ENOENT");
});

test("close escalates to SIGTERM and SIGKILL", async () => {
  const graceful = start();
  assert.equal((await graceful.close(1_000)).code, 0);

  const stubborn = start("--ignore-eof", "--ignore-sigterm");
  await getState(stubborn); // wait until its handlers are installed
  const exit = await stubborn.close(100);
  assert.equal(exit.signal, "SIGKILL");
});

test("a process group takes the commands pi started down with it", async () => {
  const client = new RpcClient({
    command: process.execPath,
    args: [FAKE_PI, "--spawn-child", "--ignore-eof", "--ignore-sigterm"],
    env: { PATH: process.env.PATH },
    processGroup: true,
  });
  await getState(client);
  for (let i = 0; i < 100 && !/child:\d+/.test(client.stderr); i++) await new Promise((r) => setTimeout(r, 10));
  const childPid = Number(/child:(\d+)/.exec(client.stderr)?.[1]);
  assert.ok(childPid > 0);
  const exit = await client.close(100);
  assert.equal(exit.signal, "SIGKILL");
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.throws(() => process.kill(childPid, 0), /ESRCH/);
});
