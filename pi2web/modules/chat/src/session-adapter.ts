// One adapter per session process, shared by every page that streams it. It
// keeps what a page joining mid-run needs (the reply so far, running tool
// calls, open dialogs) and makes the events Pi Web's server made up around
// pi's own: prompt_done, user_message_entry, bash_output, extension_ui_closed,
// session_ended. See docs/event-adapter.md.
import type { RpcCommand, UiRequest, UiResponse } from "@pi2web/pi-rpc";
import type { ExitReason, ProcessManager, SessionProcess } from "@pi2web/server";
import { isNestedToolEvent, toClientEvent, type ClientEvent } from "./events.ts";
import { ReplyBuilder } from "./reply.ts";

/** A page's stream. */
export interface AdapterSink {
  send(event: ClientEvent): void;
  close(): void;
}

/** Tool updates each carry the whole partial result; a burst goes out as the latest one. */
export const TOOL_UPDATE_COALESCE_MS = 150;
/** A `!` command's output: its tail, at most this often, as pi's TUI draws it. */
export const BASH_OUTPUT_TAIL_CHARS = 16 * 1024;
export const BASH_OUTPUT_INTERVAL_MS = 150;

interface RunningTool {
  start: ClientEvent;
  startedAt: number;
  update?: ClientEvent;
}

interface RunningBash {
  command: string;
  tail: string;
  timer: NodeJS.Timeout | undefined;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export class SessionAdapter {
  readonly proc: SessionProcess;
  private readonly processes: ProcessManager;
  private readonly sinks = new Set<AdapterSink>();
  private readonly reply = new ReplyBuilder();
  private readonly runningTools = new Map<string, RunningTool>();
  /** Ended calls whose result message has not come yet (a parallel batch sends them last). */
  private readonly endedTools = new Map<string, ClientEvent>();
  private readonly pendingUpdates = new Map<unknown, ClientEvent>();
  private updateTimer: NodeJS.Timeout | undefined;
  /** Plain prompts that started a run; they end with its agent_settled. */
  private promptsRunning = 0;
  private bash: RunningBash | undefined;
  private ended = false;

  constructor(proc: SessionProcess, processes: ProcessManager) {
    this.proc = proc;
    this.processes = processes;
    proc.client.onEvent((event) => this.handle(event));
    proc.client.onUiRequest((request) => this.handleUiRequest(request));
  }

  /** Joins a page: what brings it up to date, then every event as it comes. */
  connect(sink: AdapterSink): () => void {
    if (this.ended) {
      sink.close();
      return () => {};
    }
    sink.send({
      type: "connected",
      sessionId: this.proc.sessionId,
      isStreaming: this.proc.running,
      pendingExtensionUiIds: [...this.proc.dialogs.keys()],
    });
    for (const request of this.proc.dialogs.values()) sink.send(request);
    // A replayed start says how long the call has run; the card's clock counts from it.
    const now = performance.now();
    for (const { start, startedAt, update } of this.runningTools.values()) {
      sink.send({ ...start, elapsedMs: Math.max(0, Math.round(now - startedAt)) });
      if (update) sink.send(update);
    }
    for (const end of this.endedTools.values()) sink.send(end);
    const reply = this.reply.current;
    if (reply) {
      const snapshot = toClientEvent({ type: "message_start", message: reply });
      if (snapshot) sink.send(snapshot);
    }
    this.sinks.add(sink);
    return () => this.sinks.delete(sink);
  }

  /** Sends a command from a page and keeps the books that need its answer. */
  async send(command: RpcCommand, timeoutMs: number): Promise<unknown> {
    if (command.type === "bash" && typeof command.command === "string") this.startBash(command.command);
    const plainPrompt = command.type === "prompt" && command.streamingBehavior === undefined;
    try {
      const data = await this.proc.client.request(command, {
        timeoutMs,
        // Synchronous, before the run's events that may come in the same chunk.
        onAnswer: (answer) => {
          const disposition = isRecord(answer) ? answer.disposition : undefined;
          if (!plainPrompt) return;
          if (disposition === "started") this.promptsRunning++;
          // An extension command ran it; nothing more comes for this prompt.
          else if (disposition === "handled") queueMicrotask(() => this.emit({ type: "prompt_done" }));
        },
      });
      // The UI drops the prompt's bubble when pi queued it: the queue row shows it.
      return isRecord(data) && data.disposition === "queued" ? { ...data, queued: true } : data;
    } finally {
      if (command.type === "bash") this.stopBash();
    }
  }

  /** Answers a dialog; every other page that shows it closes it. */
  async respondUi(id: string, response: UiResponse): Promise<void> {
    await this.processes.respondUi(this.proc, id, response);
    this.emit({ type: "extension_ui_closed", id });
  }

  /** The process is gone: pages leave a session pi ended itself, and reconnect otherwise. */
  end(reason: ExitReason): void {
    if (this.ended) return;
    this.ended = true;
    clearTimeout(this.updateTimer);
    this.stopBash();
    if (reason === "exited") this.emit({ type: "session_ended", sessionId: this.proc.sessionId });
    for (const sink of this.sinks) sink.close();
    this.sinks.clear();
  }

  private handle(event: ClientEvent): void {
    this.reply.apply(event);
    this.trackTools(event);
    if (event.type === "bash_execution_update" && typeof event.delta === "string") this.bashOutput(event.delta);
    const client = toClientEvent(event, (index) => this.reply.toolCall(index));
    if (client) this.emitCoalesced(client);
    if (event.type === "message_end" && isRecord(event.message) && event.message.role === "user") {
      void this.announceUserEntry(event.message.timestamp);
    }
    if (event.type === "agent_settled" && this.promptsRunning > 0) {
      this.promptsRunning = 0;
      this.emit({ type: "prompt_done", ...(event.aborted === true ? { aborted: true } : {}) });
    }
  }

  private handleUiRequest(request: UiRequest): void {
    this.emit(request);
    // pi resolves a dialog with a timeout by itself and tells no one.
    if (typeof request.timeout === "number" && request.timeout > 0) {
      setTimeout(() => this.emit({ type: "extension_ui_closed", id: request.id }), request.timeout).unref();
    }
  }

  private trackTools(event: ClientEvent): void {
    if (event.type === "agent_end") {
      this.runningTools.clear();
      this.endedTools.clear();
      return;
    }
    if (event.type === "message_end" && isRecord(event.message) && event.message.role === "toolResult") {
      if (typeof event.message.toolCallId === "string") this.endedTools.delete(event.message.toolCallId);
      return;
    }
    const id = event.toolCallId;
    if (typeof id !== "string" || isNestedToolEvent(event)) return;
    const client = toClientEvent(event);
    if (!client) return;
    if (event.type === "tool_execution_start") {
      this.runningTools.set(id, { start: client, startedAt: performance.now() });
    } else if (event.type === "tool_execution_update") {
      const running = this.runningTools.get(id);
      if (running) running.update = client;
    } else if (event.type === "tool_execution_end") {
      this.runningTools.delete(id);
      if (client.result !== undefined) this.endedTools.set(id, client);
    }
  }

  private emitCoalesced(event: ClientEvent): void {
    if (event.type === "tool_execution_update") {
      this.pendingUpdates.set(event.toolCallId, event);
      this.updateTimer ??= setTimeout(() => this.flushUpdates(), TOOL_UPDATE_COALESCE_MS);
      return;
    }
    // An update sent after its end would show the call as running again.
    if (event.type === "tool_execution_end") this.pendingUpdates.delete(event.toolCallId);
    else if (event.type === "agent_end") this.pendingUpdates.clear();
    this.emit(event);
  }

  private flushUpdates(): void {
    this.updateTimer = undefined;
    const updates = [...this.pendingUpdates.values()];
    this.pendingUpdates.clear();
    for (const update of updates) this.emit(update);
  }

  private emit(event: ClientEvent): void {
    for (const sink of this.sinks) sink.send(event);
  }

  /** pi does not say which entry it wrote for a user message; the page needs it for fork. */
  private async announceUserEntry(timestamp: unknown): Promise<void> {
    if (this.sinks.size === 0) return;
    try {
      const data = await this.proc.client.request({ type: "get_fork_messages" }, { timeoutMs: 10_000 });
      const messages = isRecord(data) && Array.isArray(data.messages) ? data.messages : [];
      const last: unknown = messages[messages.length - 1];
      if (isRecord(last) && typeof last.entryId === "string") {
        this.emit({ type: "user_message_entry", entryId: last.entryId, timestamp });
      }
    } catch {
      // Only fork from that message waits for the run's end instead.
    }
  }

  private startBash(command: string): void {
    this.stopBash();
    this.bash = { command, tail: "", timer: undefined };
  }

  private bashOutput(chunk: string): void {
    const bash = this.bash;
    if (!bash) return;
    bash.tail = (bash.tail + chunk).slice(-BASH_OUTPUT_TAIL_CHARS);
    // A cut through a surrogate pair would start the tail with half a character.
    if (/^[\uDC00-\uDFFF]/.test(bash.tail)) bash.tail = bash.tail.slice(1);
    bash.timer ??= setTimeout(() => {
      bash.timer = undefined;
      this.emit({ type: "bash_output", command: bash.command, output: bash.tail });
    }, BASH_OUTPUT_INTERVAL_MS);
  }

  private stopBash(): void {
    clearTimeout(this.bash?.timer);
    this.bash = undefined;
  }
}
