// [agentic-fork] In-process bus of Pi session events for the Pi Session Trigger (07 §7). The chat's
// AgentSessionWrapper publishes when a session is created and when a run settles
// (lib/rpc-manager.ts); without a listener nothing is built.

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
  /** Who saw it: Pi Web's own wrapper (default) or the watcher of CLI session files. */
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
      console.error("[pi-web:workflow] session event listener failed:", error instanceof Error ? error.message : error);
    }
  }
}

/** The chat wrapper; its pi AgentSession is read by duck typing (pi-types does not declare these members). */
interface SessionSource {
  readonly sessionId: string;
  readonly sessionFile: string;
  readonly cwd: string;
  readonly inner: object;
}

interface InnerSession {
  messages?: readonly unknown[];
  getSessionStats?(): { tokens?: { input?: number; output?: number; cacheRead?: number; cacheWrite?: number }; cost?: number };
  getLastAssistantText?(): string | undefined;
  sessionManager?: { getSessionName?(): string | undefined };
  model?: { provider?: string; id?: string } | undefined;
}

function innerOf(source: SessionSource): InnerSession {
  return source.inner as InnerSession;
}

function lastAssistant(messages: readonly unknown[]): { stopReason?: string; errorMessage?: string } | undefined {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index] as { role?: string; stopReason?: string; errorMessage?: string } | undefined;
    if (message?.role === "assistant") return message;
  }
  return undefined;
}

function build(event: SessionEventKind, source: SessionSource, error?: string): SessionEvent {
  const inner = innerOf(source);
  const stats = inner.getSessionStats?.() ?? {};
  const model = inner.model;
  const name = inner.sessionManager?.getSessionName?.();
  const text = inner.getLastAssistantText?.();
  return {
    event,
    sessionId: source.sessionId,
    sessionPath: source.sessionFile,
    cwd: source.cwd,
    ...(name ? { name } : {}),
    ...(model?.provider && model.id ? { model: `${model.provider}/${model.id}` } : {}),
    ...(text ? { lastAssistantText: text.slice(0, 20_000) } : {}),
    costUsd: typeof stats.cost === "number" && Number.isFinite(stats.cost) ? stats.cost : 0,
    tokens: { input: stats.tokens?.input ?? 0, output: stats.tokens?.output ?? 0, cacheRead: stats.tokens?.cacheRead ?? 0, cacheWrite: stats.tokens?.cacheWrite ?? 0 },
    ...(error ? { error } : {}),
    at: new Date().toISOString(),
  };
}

/** A run of a chat session settled; an aborted run is neither finished nor failed. */
export function publishSessionRunSettled(source: SessionSource, aborted: boolean): void {
  if (listeners().size === 0 || aborted) return;
  try {
    const last = lastAssistant(innerOf(source).messages ?? []);
    const failed = last?.stopReason === "error";
    publishSessionEvent(build(failed ? "runFailed" : "runFinished", source, failed ? last?.errorMessage ?? "The run failed" : undefined));
  } catch (error) {
    console.error("[pi-web:workflow] could not publish a session event:", error instanceof Error ? error.message : error);
  }
}

/** A wrapper started on a session without messages: a new session. */
export function publishSessionStarted(source: SessionSource): void {
  if (listeners().size === 0 || (innerOf(source).messages?.length ?? 0) > 0) return;
  try {
    publishSessionEvent(build("sessionCreated", source));
  } catch (error) {
    console.error("[pi-web:workflow] could not publish a session event:", error instanceof Error ? error.message : error);
  }
}
