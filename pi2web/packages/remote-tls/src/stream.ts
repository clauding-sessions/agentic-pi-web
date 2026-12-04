// One session's numbered stream on either side (protocol: session channel).
// It outlives its connections: what is sent waits in the Outbox until the
// peer acknowledges it and is resent after a reconnect; what arrives passes
// the Inbox, which drops a resend and refuses a gap. Acknowledgements go
// after 64 frames or 500 ms, whichever comes first.
import { Inbox, LIMITS, Outbox, SequenceError, TIMING } from "@pi2web/remote-protocol";
import type { Link } from "./link.ts";

/** A numbered message without its number; the stream adds it. */
export type Unnumbered<T> = T extends { seq: number } ? Omit<T, "seq"> : never;

type Numbered = { type: string; seq: number };
type Incoming = { type: string; seq?: number; next?: number };

export interface StreamOptions<Out extends Numbered> {
  /** Called once per new numbered frame from the peer, in order. */
  onFrame(message: Incoming & { seq: number }): void;
  /** The peer lost frames before `next` (runner → orchestrator only). */
  onResync?(next: number): void;
  /** The peer is missing frames this side no longer has; undefined: refuse (close the link). */
  resyncMessage?(next: number): Out | { type: "resync"; next: number };
  maxBytes?: number;
  sent?: number;
  received?: number;
  ack?: { everyFrames: number; delayMs: number };
}

export class ReliableStream<Out extends Numbered> {
  private readonly outbox: Outbox<Out>;
  private readonly inbox: Inbox;
  private readonly options: StreamOptions<Out>;
  private link_: Link<{ type: string }> | undefined;
  private unacked = 0;
  private acked = 0;
  private ackTimer: NodeJS.Timeout | undefined;

  constructor(options: StreamOptions<Out>) {
    this.options = options;
    this.outbox = new Outbox<Out>({ maxBytes: options.maxBytes ?? LIMITS.replayBytes, ...(options.sent ? { sent: options.sent } : {}) });
    this.inbox = new Inbox(options.received ?? 0);
  }

  /** The last number sent, and the last one received from the peer (the handshake's `received`). */
  get sent(): number {
    return this.outbox.sent;
  }
  get received(): number {
    return this.inbox.received;
  }
  /** The last number the peer acknowledged. */
  get acknowledged(): number {
    return this.acked;
  }
  /** The connection the stream is sent on now. */
  get link(): Link<{ type: string }> | undefined {
    return this.link_;
  }
  get connected(): boolean {
    return this.link_?.open === true;
  }

  /** Numbers the message, keeps it for a resend, and sends it now if connected. */
  append(message: Unnumbered<Out>): number {
    const seq = this.outbox.sent + 1;
    const full = { ...message, seq } as unknown as Out;
    this.outbox.append(full, Buffer.byteLength(JSON.stringify(full)));
    if (this.link_?.open) this.link_.send(full);
    return seq;
  }

  /** A new connection, after the handshake: `peerReceived` is what the peer said it has; the rest goes again. */
  attach(link: Link<{ type: string }>, peerReceived: number): void {
    this.detach();
    this.link_ = link;
    const replay = this.outbox.replay(peerReceived);
    this.acked = Math.max(this.acked, peerReceived);
    if (replay.resyncTo !== null) {
      const resync = this.options.resyncMessage?.(replay.resyncTo);
      if (!resync) throw new SequenceError("received_unsent", "Frames the peer misses are gone.");
      link.send(resync);
    }
    for (const { item } of replay.items) link.send(item);
  }

  /** The connection ended; frames wait for the next one. */
  detach(link?: Link<{ type: string }>): void {
    if (link && link !== this.link_) return;
    clearTimeout(this.ackTimer);
    this.ackTimer = undefined;
    this.unacked = 0;
    this.link_ = undefined;
  }

  /** A message from the peer; throws SequenceError on a gap (the link closes). Returns false for a message that is not the stream's. */
  receive(message: Incoming): boolean {
    if (message.type === "ack" && message.seq !== undefined) {
      this.outbox.ack(message.seq);
      this.acked = Math.max(this.acked, message.seq);
      return true;
    }
    if (message.type === "resync" && message.next !== undefined) {
      this.inbox.resync(message.next);
      this.options.onResync?.(message.next);
      return true;
    }
    if (message.seq === undefined) return false;
    if (this.inbox.accept(message.seq)) this.options.onFrame(message as Incoming & { seq: number });
    this.scheduleAck();
    return true;
  }

  private scheduleAck(): void {
    const { everyFrames, delayMs } = this.options.ack ?? { everyFrames: TIMING.ackEveryFrames, delayMs: TIMING.ackDelayMs };
    if (++this.unacked >= everyFrames) return this.sendAck();
    this.ackTimer ??= setTimeout(() => this.sendAck(), delayMs);
  }

  private sendAck(): void {
    clearTimeout(this.ackTimer);
    this.ackTimer = undefined;
    this.unacked = 0;
    if (this.link_?.open && this.inbox.received > 0) this.link_.send({ type: "ack", seq: this.inbox.received });
  }
}
