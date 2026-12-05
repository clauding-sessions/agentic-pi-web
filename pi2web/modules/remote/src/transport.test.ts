// The RpcClient's transport over a remote session's stream (T12.4): its own
// commands carry a prefix, answers to another client's commands stay out,
// a dialog's answer keeps pi's id, and the run's end or a revocation ends it.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { RemoteSessionStream, SessionRecord } from "./session-stream.ts";
import { RemoteTransport } from "./transport.ts";

function fakeStream(initial: SessionRecord[] = []) {
  const listeners = new Set<(record: SessionRecord) => void>();
  const sent: Record<string, unknown>[] = [];
  const stream = {
    records: initial,
    gone: false,
    onRecord(listener: (record: SessionRecord) => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    send(frame: Record<string, unknown>) {
      sent.push(frame);
      return sent.length;
    },
  };
  const push = (record: SessionRecord) => {
    for (const listener of listeners) listener(record);
  };
  return { stream: stream as unknown as RemoteSessionStream, sent, push };
}

const rpc = (frame: Record<string, unknown>): SessionRecord => ({ type: "rpc", seq: 0, frame: frame as { type: string } });

test("commands get the client's prefix; only answers with it come back, without it", async () => {
  const { stream, sent, push } = fakeStream([rpc({ type: "response", id: "other-1", success: true }), rpc({ type: "agent_start" })]);
  const transport = new RemoteTransport(stream, { stop: async () => true });
  const seen: unknown[] = [];
  transport.start({ onRecord: (value) => seen.push(value), onProblem: () => {} });
  assert.deepEqual(seen, [{ type: "agent_start" }], "a record kept from before is replayed; another client's answer is not");

  await transport.write({ type: "prompt", id: "7", message: "hi" });
  await transport.write({ type: "extension_ui_response", id: "dialog-1", value: "Beta" });
  const prefixed = String(sent[0]?.id);
  assert.match(prefixed, /^o[\w-]+-7$/);
  assert.equal(sent[1]?.id, "dialog-1", "a dialog's answer keeps pi's id");

  push(rpc({ type: "response", id: prefixed, success: true }));
  push(rpc({ type: "response", id: "7", success: true }));
  assert.deepEqual(seen.at(-1), { type: "response", id: "7", success: true });
  assert.equal(seen.length, 2);
});

test("exit and revocation end the transport; problems are reported; close asks the runner to stop", async () => {
  const one = fakeStream();
  const problems: string[] = [];
  const first = new RemoteTransport(one.stream, { stop: async () => true });
  first.start({ onRecord: () => {}, onProblem: (message) => problems.push(message) });
  one.push({ type: "dropped", bytes: 99 } as SessionRecord);
  one.push({ type: "resync", next: 3 });
  one.push({ type: "exit", code: 0, signal: null } as SessionRecord);
  assert.deepEqual(await first.exited, { code: 0, signal: null });
  assert.equal(problems.length, 2);

  const two = fakeStream();
  const second = new RemoteTransport(two.stream, { stop: async () => true });
  second.start({ onRecord: () => {}, onProblem: () => {} });
  two.push({ type: "gone" });
  assert.deepEqual(await second.exited, { code: null, signal: null });

  // The runner has no such run: close ends at once.
  const three = fakeStream();
  let stops = 0;
  const third = new RemoteTransport(three.stream, { stop: async () => (stops++, false) });
  third.start({ onRecord: () => {}, onProblem: () => {} });
  assert.deepEqual(await third.close(100), { code: null, signal: null });
  assert.equal(stops, 1);
});
