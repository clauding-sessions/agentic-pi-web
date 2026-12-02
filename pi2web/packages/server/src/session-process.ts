// One pi process as the server tracks it: which session it serves and what it
// is doing, from pi's events (ProcessManager.track).
import type { RpcClient, UiRequest } from "@pi2web/pi-rpc";
import type { BridgeLink } from "@pi2web/bridge";

export class SessionProcess {
  /** Changes when pi switches the process to another session (fork, clone: ProcessManager.replaceSession). */
  sessionId: string;
  readonly cwd: string;
  readonly client: RpcClient;
  /** Started for a new session (`--session-id`), not to open an existing file. */
  readonly created: boolean;
  readonly startedAt = Date.now();
  sessionFile: string | undefined;
  lastActivityAt = Date.now();
  running = false;
  compacting = false;
  /** Open extension dialogs by request id: the session waits for the user. */
  readonly dialogs = new Map<string, UiRequest>();
  idleTimer: NodeJS.Timeout | undefined;
  closing = false;
  /** Set once pi answered its first command; a failed start is not a crash. */
  ready = false;
  /** The bridge extension's connection (packages/bridge), once it has connected. */
  bridge: BridgeLink | undefined;

  constructor(sessionId: string, cwd: string, client: RpcClient, created = false) {
    this.sessionId = sessionId;
    this.cwd = cwd;
    this.client = client;
    this.created = created;
  }

  get busy(): boolean {
    return this.running || this.compacting || this.dialogs.size > 0;
  }
}

const CRASH_WINDOW_MS = 60_000;
const MAX_CRASHES = 3;

/** Unexpected exits per session in the last minute: a session that keeps crashing is not restarted at once. */
export class CrashLog {
  private readonly crashes = new Map<string, number[]>();

  record(sessionId: string): void {
    const now = Date.now();
    this.crashes.set(sessionId, [...this.recent(sessionId, now), now]);
  }

  looping(sessionId: string): boolean {
    return this.recent(sessionId, Date.now()).length >= MAX_CRASHES;
  }

  private recent(sessionId: string, now: number): number[] {
    return (this.crashes.get(sessionId) ?? []).filter((t) => now - t < CRASH_WINDOW_MS);
  }
}
