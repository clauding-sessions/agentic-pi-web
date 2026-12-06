// In-process bus of Pi session events for the Pi Session Trigger (07 §7). The watcher of
// pi's session files (cli-sessions.ts) publishes; the trigger nodes listen.

export type SessionEventKind = "runFinished" | "runFailed" | "sessionCreated";

export interface SessionEvent {
  event: SessionEventKind;
  sessionId: string;
  sessionPath: string;
  cwd: string;
  name?: string;
  model?: string;
  lastAssistantText?: string;
  costUsd: number;
  tokens: { input: number; output: number; cacheRead: number; cacheWrite: number };
  error?: string;
  at: string;
  /** Who saw it: the watcher of CLI session files (`cli`) or the server itself (default). */
  source?: "pi-web" | "cli";
}

type Listener = (event: SessionEvent) => void;

const KEY = Symbol.for("pi-web.workflowSessionEvents");

function listeners(): Set<Listener> {
  const scope = globalThis as Record<symbol, Set<Listener> | undefined>;
  return (scope[KEY] ??= new Set());
}

export function subscribeSessionEvents(listener: Listener): () => void {
  listeners().add(listener);
  return () => listeners().delete(listener);
}

export function publishSessionEvent(event: SessionEvent): void {
  for (const listener of [...listeners()]) {
    try {
      listener(event);
    } catch (error) {
      console.error("[pi2web:workflow] session event listener failed:", error instanceof Error ? error.message : error);
    }
  }
}
