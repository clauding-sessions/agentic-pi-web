import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { WorkflowError } from "../../errors.ts";
import { RpcClosedError, RpcEndpoint, RpcTimeoutError } from "./rpc-endpoint.ts";

const CHILD = fileURLToPath(new URL("./rpc-child.test-support.ts", import.meta.url));

function start(t: { after(fn: () => void): void }) {
  const rpc = new RpcEndpoint("server", CHILD);
  rpc.handleSync("double", (params) => (params as number) * 2);
  t.after(() => rpc.close());
  return rpc;
}

test("calls answer asynchronously and synchronously; Buffers and errors keep their kind", async (t) => {
  const rpc = start(t);
  assert.deepEqual(await rpc.request("echo", { a: [1, 2] }), { a: [1, 2] });
  assert.equal(rpc.requestSync("add", [1, 2, 3], 5_000), 6);
  const bytes = await rpc.request("buffer", Buffer.from("hi"));
  assert.ok(Buffer.isBuffer(bytes) && bytes.toString() === "hi!");
  await assert.rejects(rpc.request("fail", null), (error: Error) => error.name === "TypeError" && error.message === "nope");
  await assert.rejects(rpc.request("missing", null), /unknown method missing/);
});

test("synchronous calls in opposite directions do not deadlock", async (t) => {
  const rpc = start(t);
  // The child answers by asking us synchronously while we wait synchronously.
  assert.equal(rpc.requestSync("askBack", 21, 5_000), 42);
  assert.equal(await rpc.request("askBackAsync", 4), 8);
});

test("a stuck child times out a synchronous call; a crash rejects what is pending", async (t) => {
  const rpc = start(t);
  const started = Date.now();
  assert.throws(() => rpc.requestSync("loop", null, 300), RpcTimeoutError);
  assert.ok(Date.now() - started < 2_000);
  rpc.close();
  const other = start(t);
  const closed = new Promise((resolve) => other.onClose(resolve));
  await assert.rejects(other.request("crash", null), RpcClosedError);
  assert.equal(((await closed) as { code: number }).code, 3);
  assert.throws(() => other.requestSync("add", [1], 1_000), RpcClosedError);
});

test("a cancelled request aborts the handler's signal", async (t) => {
  const rpc = start(t);
  const controller = new AbortController();
  const answer = rpc.request("wait", null, { signal: controller.signal });
  setTimeout(() => controller.abort(), 50);
  assert.equal(await answer, "cancelled");
  assert.ok(new WorkflowError("x", "y"));
});
