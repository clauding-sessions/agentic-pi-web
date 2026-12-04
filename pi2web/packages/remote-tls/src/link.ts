// A channel after its handshake, on either side: every frame checked against
// the channel's schema for its direction, a ping after a quiet spell, the
// connection closed when the peer stays silent too long, `bye` answered by
// closing. What a channel carries (control requests, session records) is the
// owner's: it gets the other messages through `onMessage`.
import type { z } from "zod";
import { TIMING, parseMessage, type Bye } from "@pi2web/remote-protocol";
import type { FramedSocket } from "./framed.ts";

export interface LinkTiming {
  pingIntervalMs: number;
  peerTimeoutMs: number;
}

export interface LinkOptions<In> {
  /** The schema of what the peer sends on this channel. */
  schema: z.ZodType<In>;
  onMessage(message: In): void;
  /** Once, when the connection is gone; `bye`: the peer's reason, when it said one. */
  onClose(bye: Bye | undefined): void;
  timing?: Partial<LinkTiming>;
}

let nonces = 0;

export class Link<In extends { type: string }> {
  private readonly framed: FramedSocket;
  private readonly options: LinkOptions<In>;
  private readonly timing: LinkTiming;
  private pingTimer: NodeJS.Timeout | undefined;
  private peerTimer: NodeJS.Timeout | undefined;
  private peerBye: Bye | undefined;
  private done = false;

  constructor(framed: FramedSocket, options: LinkOptions<In>) {
    this.framed = framed;
    this.options = options;
    this.timing = { pingIntervalMs: TIMING.pingIntervalMs, peerTimeoutMs: TIMING.peerTimeoutMs, ...options.timing };
    this.armPing();
    this.armPeer();
    framed.stream((text) => (text === null ? this.finish() : this.receive(text)));
  }

  get open(): boolean {
    return !this.done && !this.framed.socket.destroyed;
  }

  get socket(): FramedSocket["socket"] {
    return this.framed.socket;
  }

  /** Sends a message; a closed link drops it (the sender's buffer resends it on the next connection). */
  send(message: unknown): void {
    if (!this.open) return;
    this.framed.send(message);
    this.armPing();
  }

  /** Says why and closes. */
  close(reason: Bye["reason"], message?: string): void {
    if (!this.open) return this.finish();
    this.framed.finish({ type: "bye", reason, ...(message ? { message } : {}) });
    this.finish();
  }

  /** Closes without a word, as a dropped network would. */
  destroy(): void {
    this.framed.socket.destroy();
    this.finish();
  }

  private receive(text: string): void {
    if (this.done) return;
    this.armPeer();
    const parsed = parseMessage(this.options.schema, text);
    if (!parsed.ok) return this.close("protocol_error", parsed.message);
    const message = parsed.message as In & { nonce?: string; reason?: Bye["reason"]; message?: string };
    if (message.type === "ping") return this.send({ type: "pong", nonce: message.nonce });
    if (message.type === "pong") return;
    if (message.type === "bye") {
      this.peerBye = message as unknown as Bye;
      this.framed.socket.end();
      return this.finish();
    }
    try {
      this.options.onMessage(message);
    } catch (error) {
      // A message the owner cannot take (a gap in a stream, an ack of what was never sent) is the peer's fault.
      this.close("protocol_error", error instanceof Error && error.name === "SequenceError" ? error.message : "Message could not be handled.");
    }
  }

  private armPing(): void {
    clearTimeout(this.pingTimer);
    if (this.done) return;
    this.pingTimer = setTimeout(() => this.send({ type: "ping", nonce: `p${++nonces}` }), this.timing.pingIntervalMs);
    this.pingTimer.unref();
  }

  private armPeer(): void {
    clearTimeout(this.peerTimer);
    if (this.done) return;
    this.peerTimer = setTimeout(() => this.close("timeout", "Nothing received in time."), this.timing.peerTimeoutMs);
    this.peerTimer.unref();
  }

  private finish(): void {
    if (this.done) return;
    this.done = true;
    clearTimeout(this.pingTimer);
    clearTimeout(this.peerTimer);
    if (!this.framed.socket.destroyed) this.framed.socket.destroySoon();
    this.options.onClose(this.peerBye);
  }
}
