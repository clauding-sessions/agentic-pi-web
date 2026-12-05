// The orchestrator's end of one remote session's stream: pi's records from
// the runner, numbered and acknowledged, and the commands for pi, kept until
// the runner has them (so a command sent while the PC is away arrives once,
// after the reconnect). The records are kept here (the newest 10 000) for the
// client that takes the run over (transport.ts) and handed to listeners.
// A stream is one run of pi: resuming the session later is a new stream.
import type { Dropped, Exit, RpcFrame, RpcMessage } from "@pi2web/remote-protocol";
import { ReliableStream, type Link } from "@pi2web/remote-tls";

/** `gone`: the device was revoked; nothing more comes for this run. */
export type SessionRecord = RpcMessage | Dropped | Exit | { type: "resync"; next: number } | { type: "gone" };

const KEPT = 10_000;

export class RemoteSessionStream {
  readonly deviceId: string;
  readonly sessionId: string;
  readonly records: SessionRecord[] = [];
  exit: { code: number | null; signal: string | null } | undefined;
  private readonly stream: ReliableStream<RpcMessage>;
  private readonly listeners = new Set<(record: SessionRecord) => void>();

  private readonly onExit: (() => void) | undefined;

  /**
   * `sent`: where the command numbering starts; a stream the orchestrator
   * opens for a channel it did not know continues at what the runner has.
   * `onExit`: pi ended; this run's stream takes no new channel after it.
   */
  constructor(deviceId: string, sessionId: string, options: { sent?: number; onExit?(): void } = {}) {
    this.deviceId = deviceId;
    this.sessionId = sessionId;
    this.onExit = options.onExit;
    this.stream = new ReliableStream<RpcMessage>({
      ...(options.sent ? { sent: options.sent } : {}),
      onFrame: (message) => this.record(message as unknown as RpcMessage | Dropped | Exit),
      // The runner lost frames (its replay buffer overflowed): the transcript comes from the session file (T12.4).
      onResync: (next) => this.record({ type: "resync", next }),
    });
  }

  /** The device was revoked: the run's client ends. */
  get gone(): boolean {
    return this.isGone;
  }
  private isGone = false;

  abandon(): void {
    if (this.isGone) return;
    this.isGone = true;
    this.stream.detach();
    for (const listener of [...this.listeners]) listener({ type: "gone" });
  }

  get connected(): boolean {
    return this.stream.connected;
  }
  get received(): number {
    return this.stream.received;
  }
  get link(): Link<{ type: string }> | undefined {
    return this.stream.link;
  }

  /** A command for pi; it reaches pi once, now or after the reconnect. */
  send(frame: RpcFrame): number {
    return this.stream.append({ type: "rpc", frame });
  }

  onRecord(listener: (record: SessionRecord) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  attach(link: Link<{ type: string }>, runnerReceived: number): void {
    this.stream.attach(link, runnerReceived);
  }

  detach(link: Link<{ type: string }>): void {
    this.stream.detach(link);
  }

  receive(message: { type: string; seq?: number; next?: number }): void {
    this.stream.receive(message);
  }

  private record(record: SessionRecord): void {
    if (record.type === "exit") {
      this.exit = { code: record.code, signal: record.signal };
      this.onExit?.();
    }
    this.records.push(record);
    if (this.records.length > KEPT) this.records.splice(0, this.records.length - KEPT);
    for (const listener of [...this.listeners]) listener(record);
  }
}
