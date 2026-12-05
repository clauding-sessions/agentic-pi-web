// One pi process serving one session, as the process manager keeps it.
import type { RpcClient, UiRequest } from "@pi2web/pi-rpc";
import type { BridgeLink } from "@pi2web/bridge/host";
import type { WorkflowSessionInfo } from "@pi2web/shared/workflow-session";
import type { RelationKind } from "./session-relation.ts";
import type { RemoteSessionInfo } from "./remote-host.ts";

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
  /** When `close()` began; the Debug panel shows how long a stop takes. */
  closingAt: number | undefined;
  /** pi retries a failed model call (`auto_retry_start` until `auto_retry_end`). */
  retrying = false;
  /** The type of pi's last event and of the last command it answered (status reads left out), for the Debug panel. */
  lastEvent: { type: string; at: number } | undefined;
  lastCommand: { type: string; at: number } | undefined;
  /** Set once pi answered its first command; a failed start is not a crash. */
  ready = false;
  /** The channel to the bridge extension in this pi, when it has one. */
  bridge: BridgeLink | undefined;
  /** What the session is to another one (its file's relation entry, session-relation.ts); pi then runs with that relation's limits. */
  readonly relation: RelationKind | undefined;
  /** A workflow agent's or builder's entry, as its file said when pi started (never what the bridge says). */
  readonly workflow: WorkflowSessionInfo | undefined;
  /** Set for a session on a remote PC (T12.4): pi runs there, this client reaches it over the device's link. */
  remote: RemoteSessionInfo | undefined;
  /** Pages streaming the session now (the chat's event streams); a workflow waits for them before it cancels a dialog. */
  watchers = 0;

  constructor(sessionId: string, cwd: string, client: RpcClient, created = false, relation?: RelationKind, workflow?: WorkflowSessionInfo) {
    this.sessionId = sessionId;
    this.cwd = cwd;
    this.client = client;
    this.created = created;
    this.relation = relation;
    this.workflow = workflow;
  }

  get busy(): boolean {
    return this.running || this.compacting || this.dialogs.size > 0;
  }
}
