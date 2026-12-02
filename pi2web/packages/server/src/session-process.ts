// A running pi process as the server sees it: which session it serves, what
// it is doing (from its events), and its end of the bridge channel.
import type { RpcClient, UiRequest } from "@pi2web/pi-rpc";
import type { BridgeSlot } from "./bridge-hub.ts";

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
  /** This process's end of the bridge channel, when the server has one. */
  readonly bridge: BridgeSlot | undefined;

  constructor(sessionId: string, cwd: string, client: RpcClient, created = false, bridge?: BridgeSlot) {
    this.sessionId = sessionId;
    this.cwd = cwd;
    this.client = client;
    this.created = created;
    this.bridge = bridge;
  }

  get busy(): boolean {
    return this.running || this.compacting || this.dialogs.size > 0;
  }
}
