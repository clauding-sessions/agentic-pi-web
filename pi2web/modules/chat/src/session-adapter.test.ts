import assert from "node:assert/strict";
import { test } from "node:test";
import { RpcClient, type RpcClientOptions } from "@pi2web/pi-rpc";
import { FAKE_PI } from "@pi2web/pi-rpc/testing";
import { ProcessManager } from "@pi2web/server";
import type { ClientEvent } from "./events.ts";
import { BASH_OUTPUT_INTERVAL_MS, SessionAdapter, TOOL_UPDATE_COALESCE_MS, type AdapterOptions } from "./session-adapter.ts";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function setup(t: { after(fn: () => unknown): void }, options: AdapterOptions = {}) {
  const processes = new ProcessManager({
    piPath: "/usr/bin/pi",
    env: { PATH: process.env.PATH },
    idleTimeoutMs: 0,
    maxProcesses: 4,
    log: { warn() {} },
    shutdownGraceMs: 500,
    createClient: (o: RpcClientOptions) => new RpcClient({ ...o, command: process.execPath, args: [FAKE_PI, ...o.args] }),
  });
  t.after(() => processes.closeAll());
  const adapters: SessionAdapter[] = [];
  processes.onStart((proc) => adapters.push(new SessionAdapter(proc, processes, options)));
  processes.onExit((proc, reason) => adapters.find((a) => a.proc === proc)?.end(reason));
  const proc = await processes.open({ cwd: "/tmp", sessionId: "s" });
  const adapter = adapters[0]!;
  const join = () => {
    const events: ClientEvent[] = [];
    let closed = false;
    const leave = adapter.connect({ send: (e) => events.push(e), close: () => (closed = true) });
    return { events, leave, closed: () => closed };
  };
  /** Makes the fake pi write these records, as if pi sent them. */
  const inject = (records: unknown[]) => adapter.send({ type: "script", answer: null, records }, 5_000);
  return { processes, proc, adapter, join, inject };
}

const types = (events: ClientEvent[]) => events.map((e) => e.type);

test("a plain prompt ends with prompt_done once its run settles, also when pi writes it all at once", async (t) => {
  const { adapter, join } = await setup(t);
  const page = join();
  assert.deepEqual(page.events, [{ type: "connected", sessionId: "s", isStreaming: false, pendingExtensionUiIds: [] }]);
  const data = await adapter.send(
    {
      type: "prompt",
      message: "hi",
      records: [
        { type: "agent_start" },
        { type: "message_start", message: { role: "user", content: "hi", timestamp: 7 } },
        { type: "message_end", message: { role: "user", content: "hi", timestamp: 7 } },
        { type: "agent_end", messages: [] },
        { type: "agent_settled", aborted: true },
      ],
    },
    5_000,
  );
  assert.deepEqual(data, { disposition: "started" });
  await sleep(100);
  assert.deepEqual(types(page.events).slice(1), [
    "agent_start",
    "message_start",
    "message_end",
    "agent_end",
    "agent_settled",
    "prompt_done",
    "user_message_entry",
  ]);
  assert.deepEqual(page.events.at(-2), { type: "prompt_done", aborted: true });
  assert.deepEqual(page.events.at(-1), { type: "user_message_entry", entryId: "e2", timestamp: 7 });
});

test("a prompt an extension handled is done at once; a queued one is marked for the UI", async (t) => {
  const { adapter, join } = await setup(t);
  const page = join();
  await adapter.send({ type: "prompt", message: "/cmd", answer: { disposition: "handled" }, records: [] }, 5_000);
  const queued = await adapter.send({ type: "prompt", message: "x", answer: { disposition: "queued" }, records: [] }, 5_000);
  assert.deepEqual(queued, { disposition: "queued", queued: true });
  await sleep(20);
  assert.deepEqual(types(page.events).slice(1), ["prompt_done"]);
});

test("a page joining mid-reply gets the reply so far and the running tool calls", async (t) => {
  const { inject, join } = await setup(t);
  await inject([
    { type: "agent_start" },
    { type: "tool_execution_start", toolCallId: "t1", toolName: "bash", args: { command: "sleep 9" } },
    { type: "tool_execution_update", toolCallId: "t1", toolName: "bash", args: {}, partialResult: { content: [{ type: "text", text: "…" }] } },
    { type: "message_start", message: { role: "assistant", content: [] } },
    { type: "message_update", assistantMessageEvent: { type: "text_start", contentIndex: 0 } },
    { type: "message_update", assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "Hi" } },
    { type: "message_update", assistantMessageEvent: { type: "toolcall_start", contentIndex: 1, id: "c2", toolName: "read" } },
  ]);
  const page = join();
  assert.deepEqual(types(page.events), ["connected", "tool_execution_start", "tool_execution_update", "message_start"]);
  assert.equal(typeof page.events[1]?.elapsedMs, "number");
  assert.deepEqual(page.events[3], {
    type: "message_start",
    message: {
      role: "assistant",
      content: [
        { type: "text", text: "Hi" },
        { type: "toolCall", id: "c2", name: "read", arguments: {}, partialJson: "" },
      ],
    },
  });
  // A delta of that call now carries its name.
  await inject([{ type: "message_update", assistantMessageEvent: { type: "toolcall_delta", contentIndex: 1, delta: "{" } }]);
  assert.deepEqual(page.events.at(-1), {
    type: "message_update",
    assistantMessageEvent: { type: "toolcall_delta", contentIndex: 1, delta: "{", id: "c2", toolName: "read" },
  });
});

test("tool updates are coalesced, and none arrives after the call's end", async (t) => {
  const { inject, join } = await setup(t);
  const page = join();
  const update = (text: string) => ({ type: "tool_execution_update", toolCallId: "t", toolName: "bash", partialResult: { text } });
  await inject([update("1"), update("2"), update("3")]);
  await sleep(TOOL_UPDATE_COALESCE_MS + 50);
  assert.deepEqual(page.events.slice(1).map((e) => (e.partialResult as { text: string }).text), ["3"]);
  await inject([update("4"), { type: "tool_execution_end", toolCallId: "t", toolName: "bash", isError: false }]);
  await sleep(TOOL_UPDATE_COALESCE_MS + 50);
  assert.deepEqual(types(page.events).slice(2), ["tool_execution_end"]);
});

test("a `!` command's output goes out as tail snapshots", async (t) => {
  const { adapter, join } = await setup(t);
  const page = join();
  const result = await adapter.send({ type: "bash", command: "printf ab" }, 5_000);
  assert.deepEqual(page.events.slice(1), [{ type: "bash_output", command: "printf ab", output: "ab" }]);
  assert.equal((result as { output: string }).output, "ab");
  // The command is over, so later output belongs to nothing.
  await adapter.send({ type: "script", answer: null, records: [{ type: "bash_execution_update", delta: "late" }] }, 5_000);
  await sleep(BASH_OUTPUT_INTERVAL_MS + 50);
  assert.equal(page.events.length, 2);
});

test("dialogs: replayed to a joining page, closed for every page once answered", async (t) => {
  const { adapter, proc, join } = await setup(t);
  const first = join();
  const asked = proc.client.request({ type: "ask" }, { timeoutMs: 5_000 });
  await sleep(50);
  const second = join();
  assert.deepEqual(second.events[0], { type: "connected", sessionId: "s", isStreaming: false, pendingExtensionUiIds: ["ui-1"] });
  assert.equal(second.events[1]?.method, "select");
  await adapter.respondUi("ui-1", { value: "A" });
  assert.deepEqual(await asked, { type: "extension_ui_response", id: "ui-1", value: "A" });
  for (const page of [first, second]) assert.deepEqual(page.events.at(-1), { type: "extension_ui_closed", id: "ui-1" });
});

test("pages leave a session pi ended itself, and are closed on any other exit", async (t) => {
  const { adapter, join } = await setup(t);
  const page = join();
  await adapter.send({ type: "quit" }, 5_000).catch(() => undefined);
  await sleep(100);
  assert.deepEqual(page.events.at(-1), { type: "session_ended", sessionId: "s" });
  assert.equal(page.closed(), true);
  const late = join();
  assert.equal(late.closed(), true);
});

test("a stopped process closes the streams without ending the session", async (t) => {
  const { processes, join } = await setup(t);
  const page = join();
  await processes.close("s");
  await sleep(50);
  assert.equal(page.closed(), true);
  assert.deepEqual(types(page.events), ["connected"]);
});

test("/compact during a run waits for the run's end instead of stopping it", async (t) => {
  const { adapter, proc, join } = await setup(t);
  const page = join();
  await proc.client.request({ type: "hold" });
  let done = false;
  const compacted = adapter.send({ type: "compact" }, 0).then((r) => {
    done = true;
    return r;
  });
  await sleep(100);
  assert.equal(done, false, "held while the run goes on");
  assert.equal(proc.running, true);
  await proc.client.request({ type: "release" });
  assert.deepEqual(await compacted, { summary: "short", tokensBefore: 10 });
  const order = types(page.events).filter((type) => type.startsWith("agent_") || type.startsWith("compaction_"));
  assert.deepEqual(order, ["agent_start", "agent_settled", "compaction_start", "compaction_end"]);
});

test("Stop compaction withdraws a waiting /compact and leaves the run alone", async (t) => {
  const { adapter, proc } = await setup(t);
  await proc.client.request({ type: "hold" });
  const compacted = adapter.send({ type: "compact" }, 0);
  await sleep(20);
  assert.equal(await adapter.send({ type: "abort_compaction" }, 0), null);
  await assert.rejects(compacted, /Compaction cancelled/);
  await sleep(50);
  assert.equal(proc.running, true, "no abort reached pi");
});

test("a prompt sent while pi compacts is parked, shown as queued, and sent once it is done", async (t) => {
  const { adapter, proc, join } = await setup(t);
  const page = join();
  await proc.client.request({ type: "compact_hold" });
  assert.deepEqual(await adapter.send({ type: "prompt", message: "after" }, 5_000), { queued: true });
  assert.deepEqual(page.events.at(-1), { type: "queue_update", steering: ["after"], followUp: [] });
  await proc.client.request({ type: "compact_release" });
  await sleep(100);
  const after = types(page.events).slice(types(page.events).indexOf("compaction_end"));
  assert.deepEqual(after.filter((type) => type !== "queue_update"), ["compaction_end", "agent_start", "message_update", "agent_settled", "prompt_done"]);
  assert.deepEqual(page.events.findLast((e) => e.type === "queue_update"), { type: "queue_update", steering: [], followUp: [] });
});

test("Stop gives back pi's queue and the parked prompts, with their images", async (t) => {
  const { adapter, proc, join } = await setup(t);
  const page = join();
  await proc.client.request({ type: "compact_hold" });
  const image = { type: "image", data: "aGk=", mimeType: "image/png" };
  await adapter.send({ type: "prompt", message: "later", streamingBehavior: "followUp", images: [image] }, 5_000);
  await adapter.send({ type: "prompt", message: "plain" }, 5_000);
  const recalled = await adapter.send({ type: "abort" }, 0);
  assert.deepEqual(recalled, {
    steering: ["queued in pi", "plain"],
    followUp: ["later"],
    images: [{ data: "aGk=", mimeType: "image/png" }],
  });
  assert.ok(page.events.some((e) => e.type === "prompt_done" && e.aborted === true), "the plain prompt's page stops waiting");
  // Nothing is left to send when the compaction ends.
  await proc.client.request({ type: "compact_release" });
  await sleep(100);
  assert.equal(types(page.events).includes("agent_start"), false);
});

test("Recall with nothing queued answers empty lists", async (t) => {
  const { adapter } = await setup(t);
  // The fake's own queue holds one message; Recall returns it, and nothing parked.
  assert.deepEqual(await adapter.send({ type: "clear_queue" }, 5_000), { steering: ["queued in pi"], followUp: [] });
});

test("a parked prompt pi then refuses stays queued for Recall, and the page hears why", async (t) => {
  const { adapter, proc, join } = await setup(t);
  const page = join();
  await proc.client.request({ type: "compact_hold" });
  await adapter.send({ type: "prompt", message: "refuse me" }, 5_000);
  await proc.client.request({ type: "compact_release" });
  await sleep(100);
  assert.deepEqual(page.events.find((e) => e.type === "prompt_error"), { type: "prompt_error", errorMessage: "No model selected" });
  assert.deepEqual(page.events.findLast((e) => e.type === "queue_update"), { type: "queue_update", steering: ["refuse me"], followUp: [] });
  assert.deepEqual(await adapter.send({ type: "clear_queue" }, 5_000), { steering: ["queued in pi", "refuse me"], followUp: [] });
});

test("statuses, widgets and early notices reach a page that connects later", async (t) => {
  const { adapter, join, inject } = await setup(t);
  const ui = (method: string, fields: Record<string, unknown>) => ({ type: "extension_ui_request", id: `${method}-${Math.random()}`, method, ...fields });
  await inject([
    ui("setStatus", { statusKey: "a", statusText: "one" }),
    ui("setStatus", { statusKey: "b", statusText: "gone" }),
    ui("setStatus", { statusKey: "b" }),
    ui("setWidget", { widgetKey: "w", widgetLines: ["x", "y"] }),
    ui("setWidget", { widgetKey: "below", widgetLines: ["z"], widgetPlacement: "belowEditor" }),
    ui("notify", { message: "loaded", notifyType: "info" }),
  ]);
  const first = join();
  const replayed = first.events.filter((e) => e.type === "extension_ui_request");
  assert.deepEqual(
    replayed.map((e) => [e.method, e.statusKey ?? e.widgetKey ?? e.message, e.statusText ?? e.widgetLines ?? e.notifyType]),
    [
      ["setStatus", "a", "one"],
      ["setWidget", "w", ["x", "y"]],
      ["setWidget", "below", ["z"]],
      ["notify", "loaded", "info"],
    ],
  );
  const second = join();
  assert.equal(second.events.some((e) => e.method === "notify"), false, "a notice is shown once");
  assert.deepEqual(adapter.display.state(), {
    extensionStatuses: [{ key: "a", text: "one" }],
    extensionWidgets: [
      { key: "w", lines: ["x", "y"], placement: "aboveEditor" },
      { key: "below", lines: ["z"], placement: "belowEditor" },
    ],
  });
});

test("a prompt's references expand before it goes out, and a later prompt never overtakes it", async (t) => {
  const { adapter } = await setup(t, {
    expandReferences: async (text) => {
      if (text.includes("#session:")) await sleep(150);
      return text.replace(/\[(\w+)\]\(#session:[\w-]+\)/, "<quoted $1>");
    },
  });
  const arrived: unknown[] = [];
  const send = (message: string) =>
    adapter.send({ type: "prompt", message, answer: "echo" }, 5_000).then((data) => arrived.push((data as { message: string }).message));
  await Promise.all([send("see [old](#session:01a1d03f-83b1-7311-b88e-4fa7a73ace2f)"), send("plain")]);
  assert.deepEqual(arrived, ["see <quoted old>", "plain"]);
});

test("no prompt while a `!` command runs, but a steer joins a run beside it", async (t) => {
  const { adapter } = await setup(t);
  const bash = adapter.send({ type: "bash", command: "slow" }, 5_000);
  await sleep(50);
  await assert.rejects(adapter.send({ type: "prompt", message: "now" }, 5_000), /while a shell command is running/);
  await assert.rejects(adapter.send({ type: "prompt", message: "steer", streamingBehavior: "steer" }, 5_000), /shell command/, "no run to join");
  await bash;
  assert.deepEqual(await adapter.send({ type: "prompt", message: "after", answer: "echo" }, 5_000), { disposition: "queued", message: "after", queued: true });
});
