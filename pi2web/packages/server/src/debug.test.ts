// GET /api/agent/debug: the shape the Debug panel checks before it renders
// (packages/web/components/debug-panel-state.ts, isDebugSnapshotResponse),
// streams appearing and leaving with their page, what modules add, and that a
// read starts nothing.
/* eslint-disable @typescript-eslint/no-explicit-any -- the tests read JSON answers by path */
import assert from "node:assert/strict";
import { test } from "node:test";
import type { P2wModule } from "./app.ts";
import { sse } from "./sse.ts";
import { streamAddress, streamClientLabel } from "./stream-client.ts";
import { fakePiTestApp } from "./testing.ts";

const isNumber = (value: unknown) => typeof value === "number" && Number.isFinite(value);
const isRecord = (value: unknown): value is Record<string, any> => typeof value === "object" && value !== null && !Array.isArray(value);

/** The panel's own check, condensed: anything else it reports instead of rendering. */
function assertPanelShape(body: any): void {
  assert.ok(isNumber(body.now));
  const server = body.server;
  assert.ok(isRecord(server) && isNumber(server.startedAt) && isRecord(server.wrappers) && isRecord(server.eventStreams) && isNumber(server.sseTotal) && Array.isArray(server.pages));
  for (const summary of body.sessions) {
    assert.ok(typeof summary.sessionId === "string" && typeof summary.state === "string" && isNumber(summary.eventStreams));
    assert.ok(summary.nextIdleCheckAt === null || isNumber(summary.nextIdleCheckAt));
  }
  const detail = body.session;
  if (detail === null) return;
  assert.equal(typeof detail.sessionId, "string");
  assert.ok(detail.wrapper === null || (typeof detail.wrapper.state === "string" && isRecord(detail.wrapper.run) && isRecord(detail.wrapper.idle)));
  assert.ok(detail.lifecycle === null || isRecord(detail.lifecycle));
  assert.ok(detail.providers === null || Array.isArray(detail.providers));
  assert.ok(Array.isArray(detail.eventStreams) && Array.isArray(detail.subagents.runs) && Array.isArray(detail.subagents.notifications));
  assert.ok(detail.mcp === null || Array.isArray(detail.mcp.servers));
}

/** A module with one labelled stream and a debug source, standing in for the chat and subagents modules. */
const streams: P2wModule = {
  name: "streams",
  routes(app, ctx) {
    ctx.debug.add({
      heartbeatMs: 12_345,
      run: (proc) => (proc.sessionId === "s1" ? { promptRunning: true, bashRunning: false, queuedMessages: 2, runningTools: 1, replacement: null } : undefined),
      subagentRuns: () => [{ sessionId: "child", parentSessionId: "s1", status: "running", profile: "explore", background: true, resumed: false, dispatchedAt: 1, abortRequested: false, mcpWaiting: false }],
    });
    // A broken source reads as missing, never as a failed snapshot.
    ctx.debug.add({ workflows: () => { throw new Error("broken"); } });
    app.get("/api/test-stream/:id", (c) =>
      sse(c, (sink) => {
        sink.send({ type: "connected" });
        return undefined;
      }, { debug: { kind: c.req.param("id") === "watch" ? "file-watch" : "agent", sessionId: c.req.param("id"), holder: c.req.query("holder") } }),
    );
  },
};

test("the snapshot has the panel's shape with no session, an unknown one and a live one", async (t) => {
  const { call, processes } = fakePiTestApp([streams], { P2W_IDLE_TIMEOUT_MS: "60000" });
  t.after(() => processes.closeAll());

  const empty = (await (await call("/api/agent/debug")).json()) as any;
  assertPanelShape(empty);
  assert.equal(empty.session, null);
  assert.deepEqual(empty.sessions, []);
  assert.equal(empty.server.heartbeatMs, 12_345);
  assert.equal(empty.server.idleTimeoutMs, 60_000);
  assert.equal(empty.server.workflows, null);

  const unknown = (await (await call("/api/agent/debug?session=nope")).json()) as any;
  assertPanelShape(unknown);
  assert.equal(unknown.session.wrapper, null);
  assert.equal(unknown.session.lifecycle, null);
  // Reading about a session starts no pi.
  assert.equal(processes.all().length, 0);

  const proc = await processes.open({ cwd: "/tmp", sessionId: "s1" });
  await proc.client.request({ type: "hold" });
  // The fake pi answers `hold` and then sends agent_start: under load the event comes a moment later.
  let live: any;
  for (const end = Date.now() + 5_000; Date.now() < end; await new Promise((r) => setTimeout(r, 20))) {
    live = await (await call("/api/agent/debug?session=s1")).json();
    if (live.session.wrapper?.lastEvent) break;
  }
  assertPanelShape(live);
  const wrapper = live.session.wrapper;
  assert.equal(wrapper.state, "alive");
  assert.equal(wrapper.extensions, "none");
  assert.deepEqual({ ...wrapper.run }, {
    running: true,
    streaming: true,
    promptRunning: true,
    pendingPrompts: 0,
    bashRunning: false,
    compacting: false,
    retrying: false,
    queuedMessages: 2,
    waitingForMcp: false,
    runningTools: 1,
    mutatingCommands: 0,
    replacement: null,
  });
  assert.equal(wrapper.idle.timeoutMs, 60_000);
  assert.equal(wrapper.idle.nextCheckAt, wrapper.idle.lastResetAt + 60_000);
  assert.equal(wrapper.lastCommand.type, "hold");
  assert.equal(wrapper.lastEvent.type, "agent_start");
  assert.equal(live.session.lifecycle.starts, 1);
  assert.equal(live.session.subagents.active, false);
  assert.deepEqual(live.session.subagents.runs.map((run: any) => run.sessionId), ["child"]);
  assert.deepEqual(live.sessions.map((s: any) => [s.sessionId, s.state, s.running]), [["s1", "alive", true]]);
  // The control process is no session.
  await processes.control();
  assert.equal(((await (await call("/api/agent/debug")).json()) as any).sessions.length, 1);
  assert.equal((await call("/api/agent/debug?session=" + "x".repeat(201))).status, 400);
});

test("streams appear with their page while open and leave when the browser goes", async (t) => {
  const { call, processes } = fakePiTestApp([streams]);
  t.after(() => processes.closeAll());
  const agent = await call("/api/test-stream/s9?holder=page-a", undefined, "GET", { "user-agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36" });
  const watch = await call("/api/test-stream/watch?holder=page-a");
  const reader = agent.body?.getReader();
  assert.ok(reader);
  assert.match(new TextDecoder().decode((await reader.read()).value), /connected/);

  const open = (await (await call("/api/agent/debug?session=s9")).json()) as any;
  assertPanelShape(open);
  assert.equal(open.server.eventStreams.total, 1);
  assert.equal(open.server.sseTotal, 2);
  assert.equal(open.server.fileWatches, 1);
  assert.deepEqual(open.server.pages, [{ holder: "page-a", address: null, client: "Chrome · macOS", agent: 1, fileWatch: 1 }]);
  // A stream without a process: the session is listed as "none".
  assert.deepEqual(open.sessions.map((s: any) => [s.sessionId, s.state, s.eventStreams]), [["s9", "none", 1]]);
  const [row] = open.session.eventStreams;
  assert.equal(row.holder, "page-a");
  assert.ok(row.connectedAt >= row.openedAt && row.lastWriteAt >= row.connectedAt);
  assert.deepEqual(Object.keys(row).sort(), ["address", "client", "connectedAt", "droppedEvents", "holder", "lastWriteAt", "openedAt", "queuedBytes"]);

  await reader.cancel();
  await watch.body?.cancel();
  for (let i = 0; i < 50; i++) {
    const after = (await (await call("/api/agent/debug")).json()) as any;
    if (after.server.sseTotal === 0) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.fail("the streams stayed listed");
});

test("the client label names browser and system only; the address is the socket's, IPv4-mapped shortened", () => {
  assert.equal(streamClientLabel("Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1"), "Safari · iOS");
  assert.equal(streamClientLabel("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36 Edg/131.0"), "Edge · Windows");
  assert.equal(streamClientLabel("curl/8.0"), null);
  assert.equal(streamClientLabel(undefined), null);
  assert.equal(streamAddress("::ffff:10.0.0.2"), "10.0.0.2");
  assert.equal(streamAddress("::1"), "::1");
  assert.equal(streamAddress("<script>"), null);
  assert.equal(streamAddress(undefined), null);
});
