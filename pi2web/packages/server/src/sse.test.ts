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
