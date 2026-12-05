// A workflow agent's running pi as the engine drives it (AgentSessionLike):
// commands go to the session's `pi --mode rpc`, its events and dialogs come
// back. The process is the one the chat uses too, so a page can watch the run
// and answer a dialog; the engine sees it through this wrapper only.
import { abort, type RpcEvent, type UiRequest } from "@pi2web/pi-rpc";
import type { ProcessManager, SessionProcess } from "@pi2web/server";
import type { AgentEventLike, AgentSessionLike } from "@pi2web/workflows/agent/session";

/** Commands that wait for the model or a long operation: no deadline, the run's own limits stop them. */
const UNBOUNDED = new Set(["abort", "compact"]);
const COMMAND_TIMEOUT_MS = 30_000;

export class RpcAgentSession implements AgentSessionLike {
  readonly sessionId: string;
  readonly sessionFile: string;
  private readonly proc: SessionProcess;
  private readonly processes: ProcessManager;

  constructor(processes: ProcessManager, proc: SessionProcess, sessionFile: string) {
    this.processes = processes;
    this.proc = proc;
    this.sessionId = proc.sessionId;
    this.sessionFile = proc.sessionFile ?? sessionFile;
  }

  async send(command: Record<string, unknown>): Promise<unknown> {
    const type = typeof command.type === "string" ? command.type : "";
    // A dialog's answer is no command: it goes back as pi's extension UI response.
    if (type === "extension_ui_response" && typeof command.id === "string") {
      await this.processes.respondUi(this.proc, command.id, { cancelled: true });
      return undefined;
    }
    this.processes.lease(this.sessionId);
    if (type === "abort") return abort(this.proc.client);
    return this.proc.client.request({ ...command, type }, { timeoutMs: UNBOUNDED.has(type) ? 0 : COMMAND_TIMEOUT_MS });
  }

  onEvent(listener: (event: AgentEventLike) => void): () => void {
    const offEvents = this.proc.client.onEvent((event: RpcEvent) => listener(event));
    // pi sends dialogs as their own records; the engine reads them as `extension_ui_request` events.
    const offDialogs = this.proc.client.onUiRequest((request: UiRequest) => listener(request));
    return () => {
      offEvents();
      offDialogs();
    };
  }

  isRunning(): boolean {
    return this.proc.running || this.proc.compacting;
  }

  isAlive(): boolean {
    return this.proc.client.running && !this.proc.closing;
  }
}
