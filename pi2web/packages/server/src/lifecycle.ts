// What the Debug panel knows of a session's processes beyond the live one:
// how often its pi started and when it last stopped (bounded), and per
// process its last event, last command and whether pi retries a model call.
import type { SessionProcess } from "./session-process.ts";

/** Ids whose start history is kept; the oldest is forgotten first. */
const MAX_LIFECYCLES = 1000;
/** Commands that only read state: pages and the panel poll them, so they say nothing about what the session did. */
const STATUS_READS = new Set(["get_state", "get_session_stats", "get_commands", "get_available_models", "get_messages", "get_fork_messages", "get_last_assistant_text"]);

/** A session id's process starts since the server started. */
export interface ProcessLifecycle {
  starts: number;
  firstStartedAt: number;
  lastStartedAt: number;
  lastClosedAt: number | null;
}

export class Lifecycles {
  private readonly entries = new Map<string, ProcessLifecycle>();

  started(sessionId: string, now = Date.now()): void {
    const known = this.entries.get(sessionId);
    // Re-inserted, so the map's order is least recently started first.
    this.entries.delete(sessionId);
    this.entries.set(sessionId, known ? { ...known, starts: known.starts + 1, lastStartedAt: now } : { starts: 1, firstStartedAt: now, lastStartedAt: now, lastClosedAt: null });
    const oldest = this.entries.keys().next();
    if (this.entries.size > MAX_LIFECYCLES && !oldest.done) this.entries.delete(oldest.value);
  }

  closed(sessionId: string, now = Date.now()): void {
    const entry = this.entries.get(sessionId);
    if (entry) entry.lastClosedAt = now;
  }

  get(sessionId: string): ProcessLifecycle | undefined {
    const entry = this.entries.get(sessionId);
    return entry ? { ...entry } : undefined;
  }
}

/** Types and times only: never an event's or a command's content. */
export function observeForDebug(proc: SessionProcess): void {
  proc.client.onEvent((event) => {
    proc.lastEvent = { type: event.type, at: Date.now() };
    if (event.type === "auto_retry_start") proc.retrying = true;
    else if (event.type === "auto_retry_end" || event.type === "agent_settled") proc.retrying = false;
  });
  proc.client.onResponse(({ command }) => {
    if (!STATUS_READS.has(command)) proc.lastCommand = { type: command, at: Date.now() };
  });
}
