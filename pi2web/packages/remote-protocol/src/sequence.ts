// Sequence numbers and acknowledgements of one stream direction. The sender
// keeps what it sent until the receiver acknowledges it and resends the rest
// after a reconnect; the receiver drops what it already has. A stream lives
// as long as its run, not its connection. Nothing is kept on disk: a runner
// that restarts ends its runs with their pi processes, and the session goes on
// from its file. These classes take the numbers to start from.

export class SequenceError extends Error {
  readonly code: "gap" | "ack_unsent" | "received_unsent" | "resync_backwards";
  constructor(code: SequenceError["code"], message: string) {
    super(message);
    this.name = "SequenceError";
    this.code = code;
  }
}

type Entry<T> = { seq: number; size: number; item: T };

export type Replay<T> = {
  /** Set when frames after `received` are gone: send `resync` with this number first. */
  resyncTo: number | null;
  items: { seq: number; item: T }[];
};

export class Outbox<T> {
  // Entries before `head` are gone; the array is compacted now and then, so
  // dropping the oldest stays cheap with many small frames.
  private entries: Entry<T>[] = [];
  private head = 0;
  private bytes = 0;
  private nextSeq: number;
  private readonly maxBytes: number;

  /** `sent`: the last sequence number already used, to continue a stream. */
  constructor(options: { maxBytes: number; sent?: number }) {
    this.maxBytes = options.maxBytes;
    this.nextSeq = (options.sent ?? 0) + 1;
  }

  get sent(): number {
    return this.nextSeq - 1;
  }

  get bufferedBytes(): number {
    return this.bytes;
  }

  /**
   * Numbers an item and keeps it for replay. When the buffer is over its
   * limit, the oldest unacknowledged items go; a replay then needs a resync.
   * The newest item always stays.
   */
  append(item: T, size: number): number {
    const seq = this.nextSeq++;
    this.entries.push({ seq, size, item });
    this.bytes += size;
    while (this.bytes > this.maxBytes && this.entries.length - this.head > 1) this.dropOldest();
    return seq;
  }

  /** The receiver has everything up to `seq`. */
  ack(seq: number): void {
    if (seq > this.sent) throw new SequenceError("ack_unsent", `Acknowledged ${seq}, but only ${this.sent} were sent.`);
    for (let entry = this.entries[this.head]; entry && entry.seq <= seq; entry = this.entries[this.head]) this.dropOldest();
  }

  /** What to send after a reconnect, given the receiver's last `received`. */
  replay(received: number): Replay<T> {
    if (received > this.sent) {
      throw new SequenceError("received_unsent", `The peer reports ${received}, but only ${this.sent} were sent.`);
    }
    this.ack(received);
    const kept = this.entries.slice(this.head);
    const first = kept[0]?.seq ?? this.nextSeq;
    return {
      resyncTo: first > received + 1 ? first : null,
      items: kept.map(({ seq, item }) => ({ seq, item })),
    };
  }

  private dropOldest(): void {
    const entry = this.entries[this.head];
    if (!entry) return;
    this.bytes -= entry.size;
    this.head++;
    if (this.head >= 1024 && this.head * 2 >= this.entries.length) {
      this.entries = this.entries.slice(this.head);
      this.head = 0;
    }
  }
}

export class Inbox {
  private last: number;

  /** `received`: the last sequence number already taken, to continue a stream. */
  constructor(received = 0) {
    this.last = received;
  }

  get received(): number {
    return this.last;
  }

  /** True for the next frame, false for one already taken (a resend); a gap is a protocol error. */
  accept(seq: number): boolean {
    if (seq <= this.last) return false;
    if (seq !== this.last + 1) throw new SequenceError("gap", `Expected frame ${this.last + 1}, got ${seq}.`);
    this.last = seq;
    return true;
  }

  /** The sender lost frames up to `next - 1`: continue at `next`. */
  resync(next: number): void {
    if (next <= this.last + 1) {
      throw new SequenceError("resync_backwards", `Resync to ${next}, but ${this.last} were already received.`);
    }
    this.last = next - 1;
  }
}
