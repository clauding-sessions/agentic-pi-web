import assert from "node:assert/strict";
import { test } from "node:test";
import { Hono } from "hono";
import { sse } from "./sse.ts";

test("streams JSON events, heartbeats, and unsubscribes when closed", async () => {
  let unsubscribed = false;
  const app = new Hono();
  app.get("/events", (c) =>
    sse(
      c,
      (sink) => {
        sink.send({ type: "a", text: "x\ny" });
        sink.send({ n: 2 }, "named");
        setTimeout(() => sink.close(), 30);
        return () => {
          unsubscribed = true;
        };
      },
      { heartbeatMs: 10 },
    ),
  );
  const res = await app.request("/events");
  assert.equal(res.headers.get("content-type"), "text/event-stream");
  assert.equal(res.headers.get("cache-control"), "no-store");
  const text = await res.text();
  assert.match(text, /^data: \{"type":"a","text":"x\\ny"\}\n\n/);
  assert.match(text, /event: named\ndata: \{"n":2\}\n\n/);
  assert.match(text, /: ping\n\n/);
  assert.ok(unsubscribed);
});

test("drops a client that stops reading", async () => {
  let unsubscribed = false;
  const app = new Hono();
  app.get("/events", (c) =>
    sse(
      c,
      (sink) => {
        for (let i = 0; i < 50; i++) sink.send({ i, pad: "x".repeat(1024) });
        return () => {
          unsubscribed = true;
        };
      },
      { maxQueued: 10, heartbeatMs: 60_000 },
    ),
  );
  const res = await app.request("/events");
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.ok(unsubscribed);
  await res.body?.cancel();
});

test("drops a client whose backlog outgrows the byte limit", async () => {
  let unsubscribed = false;
  const app = new Hono();
  app.get("/events", (c) =>
    sse(
      c,
      (sink) => {
        // Few events, but large: an image read's result.
        for (let i = 0; i < 5; i++) sink.send({ i, pad: "x".repeat(64 * 1024) });
        return () => {
          unsubscribed = true;
        };
      },
      { maxQueuedBytes: 128 * 1024, heartbeatMs: 60_000 },
    ),
  );
  const res = await app.request("/events");
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.ok(unsubscribed);
  await res.body?.cancel();
});

test("skips droppable events while the client is behind, never the others", async () => {
  const app = new Hono();
  app.get("/events", (c) =>
    sse(
      c,
      (sink) => {
        for (let i = 0; i < 20; i++) sink.send({ type: i % 2 ? "delta" : "end", i, pad: "x".repeat(1024) });
        setTimeout(() => sink.close(), 20);
        return undefined;
      },
      { highWaterBytes: 4 * 1024, heartbeatMs: 60_000, isDroppable: (d) => (d as { type: string }).type === "delta" },
    ),
  );
  const text = await (await app.request("/events")).text();
  const sent = [...text.matchAll(/"type":"(\w+)","i":(\d+)/g)].map((m) => `${m[1]}${m[2]}`);
  assert.equal(sent.filter((s) => s.startsWith("end")).length, 10, "every end arrives");
  assert.ok(sent.filter((s) => s.startsWith("delta")).length < 10, "deltas were dropped");
});
