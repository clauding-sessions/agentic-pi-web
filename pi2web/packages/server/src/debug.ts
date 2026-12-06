// GET /api/agent/debug (T10.1): the Debug panel's read-only snapshot, in the
// shape of packages/web/lib/debug/debug-types.ts. Pi Web read its in-process
// wrappers; here a session is a pi process, so the snapshot reads the process
// manager, the open streams and what modules add (debug-registry.ts).
// Synchronous and read-only: it starts no pi, opens no stream, moves no idle
// timer and sends pi nothing.
import type { ServerContext } from "./app.ts";
import type { DebugRunExtras, DebugStream, DebugSubagentRun, DebugWorkflows } from "./debug-registry.ts";
import type { SessionProcess } from "./session-process.ts";

/** Pi Web's data heartbeat; the chat module says its own (DebugSource.heartbeatMs). */
const DEFAULT_HEARTBEAT_MS = 30_000;
const CONTROL_ID = "control";

type StreamRow = Omit<DebugStream, "kind" | "sessionId">;

export interface DebugSnapshot {
  now: number;
  server: {
    startedAt: number;
    idleTimeoutMs: number;
    heartbeatMs: number;
    wrappers: { alive: number; closing: number; starting: number };
    eventStreams: { total: number };
    sseTotal: number;
    pages: { holder: string | null; address: string | null; client: string | null; agent: number; fileWatch: number }[];
    fileWatches: number;
    workflows: DebugWorkflows | null;
  };
  sessions: {
    sessionId: string;
    state: "alive" | "closing" | "none";
    running: boolean;
    awaitingInput: boolean;
    subagent: boolean;
    eventStreams: number;
    providers: number;
    nextIdleCheckAt: number | null;
    forcedByStop: boolean;
    starts: number;
  }[];
  session: {
    sessionId: string;
    wrapper: ReturnType<typeof wrapperSnapshot> | null;
    lifecycle: { starts: number; firstStartedAt: number; lastStartedAt: number; lastClosedAt: number | null } | null;
    starting: boolean;
    providers: never[];
    eventStreams: StreamRow[];
    subagents: { active: boolean; runs: DebugSubagentRun[]; notifications: never[] };
    mcp: null;
  } | null;
}

const NO_EXTRAS: DebugRunExtras = { promptRunning: false, bashRunning: false, queuedMessages: 0, runningTools: 0, replacement: null };

function streamRow(stream: DebugStream): StreamRow {
  const { holder, address, client, openedAt, connectedAt, lastWriteAt, droppedEvents, queuedBytes } = stream;
  return { holder, address, client, openedAt, connectedAt, lastWriteAt, droppedEvents, queuedBytes };
}

/** A session's process as Pi Web's wrapper snapshot named it; what RPC has no counterpart for is false, 0 or null. */
function wrapperSnapshot(ctx: ServerContext, proc: SessionProcess, streams: number) {
  const extras = ctx.debug.first((source) => source.run?.(proc)) ?? NO_EXTRAS;
  const timeoutMs = ctx.config.idleTimeoutMs;
  const link = proc.bridge;
  return {
    sessionId: proc.sessionId,
    state: proc.closing ? ("closing" as const) : ("alive" as const),
    stale: false,
    subagent: proc.relation === "subagent",
    chatOnly: proc.relation === "chat-only",
    createdAt: proc.startedAt,
    startedAt: proc.startedAt,
    closingAt: proc.closingAt ?? null,
    // The bridge is Pi2Web's extension binding: none for Chat only, which loads no extension.
    extensions: !link || proc.relation === "chat-only" ? ("none" as const) : link.connected ? ("bound" as const) : proc.ready ? ("failed" as const) : ("binding" as const),
    run: {
      running: proc.running || proc.compacting || extras.bashRunning,
      streaming: proc.running,
      promptRunning: extras.promptRunning,
      pendingPrompts: 0,
      bashRunning: extras.bashRunning,
      compacting: proc.compacting,
      retrying: proc.retrying,
      queuedMessages: extras.queuedMessages,
      waitingForMcp: false,
      runningTools: extras.runningTools,
      mutatingCommands: 0,
      replacement: extras.replacement,
    },
    idle: {
      timeoutMs,
      // touch() arms the timer a full timeout after the last activity; it checks, then stops pi if idle.
      nextCheckAt: timeoutMs > 0 && !proc.closing ? proc.lastActivityAt + timeoutMs : null,
      lastResetAt: proc.lastActivityAt,
      forcedByStop: false,
    },
    awaitingInput: proc.dialogs.size > 0,
    pendingUiRequests: proc.dialogs.size,
    customUis: 0,
    eventListeners: streams,
    lastEvent: proc.lastEvent ?? null,
    lastCommand: proc.lastCommand ?? null,
  };
}

export function buildDebugSnapshot(ctx: ServerContext, sessionId: string | null, now = Date.now()): DebugSnapshot {
  const procs = ctx.processes.all().filter((proc) => proc.sessionId !== CONTROL_ID);
  const byId = new Map(procs.map((proc) => [proc.sessionId, proc]));
  const streams = ctx.debug.streams();
  const agentStreams = streams.filter((stream) => stream.kind === "agent" && stream.sessionId !== null);
  const starting = ctx.processes.startingIds();
  const subagentRuns = ctx.debug.all((source) => source.subagentRuns?.());
  const childIds = new Set(subagentRuns.map((run) => run.sessionId));
  const streamsOf = (id: string) => agentStreams.filter((stream) => stream.sessionId === id);

  const ids = new Set([...byId.keys(), ...agentStreams.map((stream) => stream.sessionId as string)]);
  const sessions = [...ids].map((id) => {
    const proc = byId.get(id);
    const wrapper = proc ? wrapperSnapshot(ctx, proc, streamsOf(id).length) : undefined;
    return {
      sessionId: id,
      state: wrapper?.state ?? ("none" as const),
      running: wrapper?.run.running ?? false,
      awaitingInput: wrapper?.awaitingInput ?? false,
      subagent: wrapper?.subagent === true || childIds.has(id),
      eventStreams: streamsOf(id).length,
      providers: 0,
      nextIdleCheckAt: wrapper?.idle.nextCheckAt ?? null,
      forcedByStop: false,
      starts: ctx.processes.lifecycles.get(id)?.starts ?? 0,
    };
  });

  // Each page with its streams of every kind, labelled by its first stream's request.
  const pages = new Map<string | null, DebugSnapshot["server"]["pages"][number]>();
  for (const stream of streams) {
    let page = pages.get(stream.holder);
    if (!page) pages.set(stream.holder, (page = { holder: stream.holder, address: stream.address, client: stream.client, agent: 0, fileWatch: 0 }));
    if (stream.kind === "agent") page.agent += 1;
    else page.fileWatch += 1;
  }

  const detailProc = sessionId === null ? undefined : byId.get(sessionId);
  return {
    now,
    server: {
      startedAt: ctx.debug.startedAt,
      idleTimeoutMs: ctx.config.idleTimeoutMs,
      heartbeatMs: ctx.debug.first((source) => source.heartbeatMs) ?? DEFAULT_HEARTBEAT_MS,
      wrappers: {
        alive: procs.filter((proc) => !proc.closing).length,
        closing: procs.filter((proc) => proc.closing).length,
        starting: starting.filter((id) => !byId.has(id)).length,
      },
      eventStreams: { total: streams.filter((stream) => stream.kind === "agent").length },
      sseTotal: streams.length,
      pages: [...pages.values()],
      fileWatches: streams.filter((stream) => stream.kind === "file-watch").length,
      workflows: ctx.debug.first((source) => source.workflows?.()) ?? null,
    },
    sessions,
    session:
      sessionId === null
        ? null
        : {
            sessionId,
            wrapper: detailProc ? wrapperSnapshot(ctx, detailProc, streamsOf(sessionId).length) : null,
            lifecycle: ctx.processes.lifecycles.get(sessionId) ?? null,
            starting: starting.includes(sessionId),
            // pi's extensions keep no liveness registry that RPC could read.
            providers: [],
            eventStreams: streamsOf(sessionId).map(streamRow),
            subagents: {
              active: ctx.processes.activeSubagents().some((run) => run.parentSessionId === sessionId),
              runs: subagentRuns.filter((run) => run.parentSessionId === sessionId || run.sessionId === sessionId),
              // A report reaches the parent as a pi follow-up (T7.3/5): nothing is held for delivery.
              notifications: [],
            },
            // pi hosts MCP itself; its servers' state is not visible over RPC.
            mcp: null,
          },
  };
}
