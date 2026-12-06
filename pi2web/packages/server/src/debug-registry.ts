// What the server holds for the Debug panel besides its processes: the open
// event streams (sse.ts registers each one) and what modules add (a session's
// run as the chat adapter sees it, subagent runs, the workflow service).
// Everything here is a state, a count or a time; never a message, a prompt or
// a path. Reading it starts, keeps alive or reconnects nothing.
import type { SessionProcess } from "./session-process.ts";

/** One open SSE response. */
export interface DebugStream {
  kind: "agent" | "file-watch";
  /** The session an agent stream follows; null for other kinds. */
  sessionId: string | null;
  /** The page id the stream was opened with (`?holder=`); null without one. */
  holder: string | null;
  address: string | null;
  client: string | null;
  openedAt: number;
  /** The first write (an agent stream's `connected`); null while the stream still starts. */
  connectedAt: number | null;
  lastWriteAt: number | null;
  droppedEvents: number;
  /** Bytes the browser has not read yet. */
  queuedBytes: number;
}

/** What the chat adapter knows of a session's run beyond the process manager's flags. */
export interface DebugRunExtras {
  promptRunning: boolean;
  bashRunning: boolean;
  queuedMessages: number;
  runningTools: number;
  /** A copy of the session being made now (T10.1/10); the session itself goes on. */
  replacement: "fork" | "clone" | null;
}

/** A subagent run, as the Debug panel lists it. */
export interface DebugSubagentRun {
  sessionId: string;
  parentSessionId: string;
  status: string;
  profile: string | null;
  background: boolean;
  resumed: boolean;
  dispatchedAt: number | null;
  abortRequested: boolean;
  mcpWaiting: boolean;
}

/** The workflow manager's line in the panel. */
export interface DebugWorkflows {
  status: string;
  lockOwnerPid?: number;
  running: number;
  queued: number;
  waiting: number;
  activeWorkflows: number;
  webhookRoutes: number;
  nextDue: { workflowId: string; nextDueAt: string }[];
  dbSizeBytes: number;
}

/** A module's contribution; each part optional. A part that throws reads as missing. */
export interface DebugSource {
  run?(proc: SessionProcess): DebugRunExtras | undefined;
  subagentRuns?(): DebugSubagentRun[];
  workflows?(): DebugWorkflows | null;
  /** How often an agent stream sends a data heartbeat. */
  heartbeatMs?: number;
}

export class DebugRegistry {
  /** When this server process started (a restart reads apart from a stopped pi). */
  readonly startedAt = Math.round(Date.now() - process.uptime() * 1000);
  private readonly open = new Set<DebugStream>();
  private readonly sources: DebugSource[] = [];

  /** A stream opened; the entry is updated in place until `untrack`. */
  track(stream: Omit<DebugStream, "openedAt" | "connectedAt" | "lastWriteAt" | "droppedEvents" | "queuedBytes">): DebugStream {
    const entry: DebugStream = { ...stream, openedAt: Date.now(), connectedAt: null, lastWriteAt: null, droppedEvents: 0, queuedBytes: 0 };
    this.open.add(entry);
    return entry;
  }

  untrack(entry: DebugStream): void {
    this.open.delete(entry);
  }

  streams(): DebugStream[] {
    return [...this.open].map((stream) => ({ ...stream }));
  }

  add(source: DebugSource): void {
    this.sources.push(source);
  }

  /** The first answer of any source to `read`; a source that throws counts as none. */
  first<T>(read: (source: DebugSource) => T | undefined): T | undefined {
    for (const source of this.sources) {
      try {
        const value = read(source);
        if (value !== undefined) return value;
      } catch {
        // One broken source must not take the panel down; the panel polls, so no log.
      }
    }
    return undefined;
  }

  /** Every source's answer to `read`, joined. */
  all<T>(read: (source: DebugSource) => T[] | undefined): T[] {
    return this.sources.flatMap((source) => {
      try {
        return read(source) ?? [];
      } catch {
        return [];
      }
    });
  }
}
