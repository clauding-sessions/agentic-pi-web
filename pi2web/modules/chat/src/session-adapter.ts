// One adapter per session process, shared by every page that streams it. It
// keeps what a page joining mid-run needs (the reply so far, running tool
// calls, open dialogs) and makes the events Pi Web's server made up around
// pi's own: prompt_done, user_message_entry, bash_output, extension_ui_closed,
// session_ended. It also orders what pi would refuse or misread: a /compact
// sent during a run waits for its end, a prompt sent during a compaction
// waits for that (queue.ts). A prompt's # session references expand before
// it goes out, in the order prompts were sent. See docs/event-adapter.md.
import { RpcCommandError, type RpcCommand, type UiRequest, type UiResponse } from "@pi2web/pi-rpc";
import type { ExitReason, ProcessManager, SessionProcess } from "@pi2web/server";
import { isNestedToolEvent, toClientEvent, type ClientEvent } from "./events.ts";
import { ExtensionDisplay } from "./extension-ui.ts";
import { ParkedPrompts, isCompactionBusy, mergeRecalled, type Recalled } from "./queue.ts";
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
/** A prompt refused for a compaction that had already ended is tried again after this. */
const PARKED_RETRY_MS = 1_000;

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

export interface AdapterOptions {
  /** Expands the composer's # session references (session-reference.ts). */
  expandReferences?: (text: string) => Promise<string>;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export class SessionAdapter {
  readonly proc: SessionProcess;
  private readonly processes: ProcessManager;
  private readonly sinks = new Set<AdapterSink>();
  private readonly reply = new ReplyBuilder();
  readonly runningTools = new Map<string, RunningTool>();
  /** Ended calls whose result message has not come yet (a parallel batch sends them last). */
  private readonly endedTools = new Map<string, ClientEvent>();
  private readonly pendingUpdates = new Map<unknown, ClientEvent>();
  private updateTimer: NodeJS.Timeout | undefined;
  /** Plain prompts that started a run; they end with its agent_settled. */
  private promptsRunning = 0;
  private bash: RunningBash | undefined;
  private readonly parked = new ParkedPrompts();
  /** Extension statuses and widgets, for pages that connect later. */
  readonly display = new ExtensionDisplay();
  /** /compact commands waiting for the run to end: true to go, false when withdrawn. */
  private readonly compactWaits = new Set<(go: boolean) => void>();
  private ended = false;
  /** A fork or clone is under way: pi may switch sessions. */
  holding: string | undefined; // what exclusive() is doing, as a refusal says it (read by the Debug panel)
  private readonly expandReferences: (text: string) => Promise<string>;
  /** Prompts go to pi in the order they came, however long their expansion takes. */
  private admission: Promise<void> = Promise.resolve();

  constructor(proc: SessionProcess, processes: ProcessManager, options: AdapterOptions = {}) {
    this.proc = proc;
    this.processes = processes;
    this.expandReferences = options.expandReferences ?? (async (text) => text);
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
    for (const request of this.display.replay()) sink.send(request);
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
    if (this.holding) throw new RpcCommandError(command.type, `The session is being ${this.holding}; try again in a moment.`);
    switch (command.type) {
      case "compact":
        return this.compact(command);
      case "abort_compaction":
        return this.abortCompaction();
      case "abort":
        return this.abort();
      case "clear_queue":
        return (await this.recallAll()) ?? { steering: [], followUp: [] };
      case "prompt":
        return this.admit(command, timeoutMs);
    }
    if (command.type === "bash" && typeof command.command === "string") this.startBash(command.command);
    try {
      return await this.proc.client.request(command, { timeoutMs });
    } finally {
      if (command.type === "bash") this.stopBash();
    }
  }

  /** Expands the prompt's references, then sends it once every earlier prompt went out. */
  private admit(command: RpcCommand, timeoutMs: number): Promise<unknown> {
    const turn = this.admission.then(async () => {
      const message = typeof command.message === "string" ? await this.expandReferences(command.message) : command.message;
      // A steer or follow-up joins a run beside a `!` command, as pi's TUI queues it.
      if (this.bash && !(command.streamingBehavior !== undefined && this.proc.running)) {
        throw new RpcCommandError("prompt", "Cannot send a prompt while a shell command is running");
      }
      // Not awaited here: the next prompt may go out before pi answers this one.
      return { reply: this.prompt(message === command.message ? command : { ...command, message }, timeoutMs) };
    });
    this.admission = turn.then(
      () => undefined,
      () => undefined,
    );
    return turn.then(({ reply }) => reply);
  }

  private async prompt(command: RpcCommand, timeoutMs: number): Promise<unknown> {
    const plain = command.streamingBehavior === undefined;
    try {
      const data = await this.proc.client.request(command, {
        timeoutMs,
        // Synchronous, before the run's events that may come in the same chunk.
        onAnswer: (answer) => {
          const disposition = isRecord(answer) ? answer.disposition : undefined;
          if (!plain) return;
          if (disposition === "started") this.promptsRunning++;
          // An extension command ran it; nothing more comes for this prompt.
          else if (disposition === "handled") queueMicrotask(() => this.emit({ type: "prompt_done" }));
        },
      });
      // The UI drops the prompt's bubble when pi queued it: the queue row shows it.
      return isRecord(data) && data.disposition === "queued" ? { ...data, queued: true } : data;
    } catch (error) {
      // pi refuses prompts while it compacts; they go out when it is done.
      if (!isCompactionBusy(error)) throw error;
      this.parked.park(command);
      this.emitQueue();
      // The refusal can come after the compaction's end already sent the others.
      if (!this.proc.compacting) setTimeout(() => void this.deliverParked(), PARKED_RETRY_MS).unref();
      return { queued: true };
    }
  }

  /** pi's compact stops a run first; one asked for during a run waits for its end instead. */
  private async compact(command: RpcCommand): Promise<unknown> {
    if (this.proc.running) {
      const go = await new Promise<boolean>((resolve) => this.compactWaits.add(resolve));
      if (!go) throw new RpcCommandError("compact", "Compaction cancelled");
    }
    return this.proc.client.request(command, { timeoutMs: 0 });
  }

  private releaseCompactWaits(go: boolean): boolean {
    const any = this.compactWaits.size > 0;
    for (const resolve of this.compactWaits) resolve(go);
    this.compactWaits.clear();
    return any;
  }

  /** "Stop compaction": withdraws a /compact still waiting; pi's abort ends a running one. */
  private async abortCompaction(): Promise<null> {
    if (this.releaseCompactWaits(false)) return null;
    await this.proc.client.request({ type: "abort" }, { timeoutMs: 0 });
    return null;
  }

  /** Stop, as Esc in pi's TUI: the queued messages go back to the composer first, the parked ones too. */
  private async abort(): Promise<Recalled | null> {
    this.releaseCompactWaits(false);
    const recalled = await this.recallAll();
    await this.proc.client.request({ type: "abort" }, { timeoutMs: 0 });
    return recalled;
  }

  private async recallAll(): Promise<Recalled | null> {
    const cleared = (await this.proc.client.request({ type: "clear_queue" })) as Partial<Recalled> | null;
    const { recalled, plain } = this.parked.recall();
    this.emitQueue();
    // A plain prompt's page waits for prompt_done; nothing ran.
    if (plain) this.emit({ type: "prompt_done", aborted: true });
    return mergeRecalled(cleared, recalled);
  }

  /** Sends the parked prompts, oldest first, once the compaction is over. */
  private async deliverParked(): Promise<void> {
    if (this.ended) return;
    for (const entry of this.parked.takeForDelivery()) {
      if (!this.parked.isParked(entry)) continue;
      try {
        await this.prompt(entry.command, 30_000);
        this.parked.delivered(entry);
      } catch (error) {
        // Refused: it stays a queue row, for Recall or the next compaction's end.
        entry.delivering = false;
        this.emit({ type: "prompt_error", errorMessage: error instanceof RpcCommandError ? error.message : "The queued message could not be sent." });
        if (entry.command.streamingBehavior === undefined) this.emit({ type: "prompt_done" });
      }
      this.emitQueue();
    }
  }

  private emitQueue(): void {
    this.emit({ type: "queue_update", ...this.parked.merged() });
  }

  /** What Pi Web's state carried besides pi's: whether a prompt or a `!` command runs, and the queue. */
  liveState(): { isPromptRunning: boolean; isBashRunning: boolean; queuedMessages: { steering: string[]; followUp: string[] } } {
    return { isPromptRunning: this.promptsRunning > 0, isBashRunning: this.bash !== undefined, queuedMessages: this.parked.merged() };
  }

  /** Answers a dialog, or (no response) one pi closed by itself; every other page that shows it closes it. */
  async respondUi(id: string, response?: UiResponse): Promise<void> {
    if (response) await this.processes.respondUi(this.proc, id, response);
    this.emit({ type: "extension_ui_closed", id });
  }

  /** Runs a fork, clone or branch move with page commands held off; dialog answers (`session_before_*`) still pass. */
  async exclusive<T>(work: () => Promise<T>, doing = "copied"): Promise<T> {
    if (this.holding) throw new RpcCommandError("fork", `The session is being ${this.holding} already.`);
    this.holding = doing;
    try {
      return await work();
    } finally {
      this.holding = undefined;
    }
  }

  /** pi moved the process to another session: the old session's pages leave and reconnect to their own. */
  detachPages(): void {
    for (const sink of this.sinks) sink.close();
    this.sinks.clear();
  }

  /** The process is gone: pages leave a session pi ended itself, and reconnect otherwise. */
  end(reason: ExitReason): void {
    if (this.ended) return;
    this.ended = true;
    this.releaseCompactWaits(false);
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
    if (event.type === "queue_update") {
      this.parked.notePiQueue(event);
      this.emitQueue();
    } else {
      const client = toClientEvent(event, (index) => this.reply.toolCall(index));
      if (client) this.emitCoalesced(client);
    }
    if (event.type === "message_end" && isRecord(event.message) && event.message.role === "user") {
      void this.announceUserEntry(event.message.timestamp);
    }
    if (event.type === "agent_settled") {
      if (this.promptsRunning > 0) {
        this.promptsRunning = 0;
        this.emit({ type: "prompt_done", ...(event.aborted === true ? { aborted: true } : {}) });
      }
      this.releaseCompactWaits(true);
    }
    if (event.type === "compaction_end" && this.parked.size > 0) void this.deliverParked();
  }

  private handleUiRequest(request: UiRequest): void {
    this.display.note(request);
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
