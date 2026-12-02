// The server's view of one connected bridge: typed requests whose answers are
// validated, and events checked against their schema before anyone sees them.
import type { Socket } from "node:net";
import { BridgeError, BridgePeer } from "./peer.ts";
import type { z } from "zod";
import {
  BRIDGE_METHODS,
  BridgeEventSchema,
  SERVER_METHODS,
  type BridgeEvent,
  type BridgeMethod,
  type ServerMethod,
  type ServerMethodParams,
  type ServerMethodResult,
} from "./protocol.ts";

type BridgeMethodParams<M extends BridgeMethod> = z.infer<(typeof BRIDGE_METHODS)[M]["params"]>;
type BridgeMethodResult<M extends BridgeMethod> = z.input<(typeof BRIDGE_METHODS)[M]["result"]>;

/** A method without params takes none; the others must have theirs. */
type RequestArgs<M extends ServerMethod> = undefined extends ServerMethodParams<M>
  ? [params?: undefined, options?: { timeoutMs?: number }]
  : [params: ServerMethodParams<M>, options?: { timeoutMs?: number }];

export class BridgeLink {
  /** pi's process id, as the bridge reported it. */
  readonly pid: number;
  readonly closed: Promise<void>;
  private readonly peer: BridgePeer;
  private readonly listeners = new Set<(event: BridgeEvent) => void>();
  private readonly log: { warn(message: string): void };

  constructor(socket: Socket, pid: number, leftover: Buffer, log: { warn(message: string): void }) {
    this.pid = pid;
    this.log = log;
    this.peer = new BridgePeer(socket, leftover);
    this.closed = this.peer.closed;
    this.peer.onEvent((name, data) => this.dispatch(name, data));
  }

  get open(): boolean {
    return this.peer.open;
  }

  async request<M extends ServerMethod>(method: M, ...[params, options]: RequestArgs<M>): Promise<ServerMethodResult<M>> {
    const result = await this.peer.request(method, params, options?.timeoutMs);
    const parsed = SERVER_METHODS[method].result.safeParse(result);
    if (!parsed.success) throw new BridgeError(`The bridge answered ${method} in an unexpected form.`);
    return parsed.data as ServerMethodResult<M>;
  }

  /** Answers what the bridge asks; its params are checked before `handler` sees them. */
  handle<M extends BridgeMethod>(method: M, handler: (params: BridgeMethodParams<M>) => Promise<BridgeMethodResult<M>> | BridgeMethodResult<M>): void {
    this.peer.handle(method, (params) => {
      const parsed = BRIDGE_METHODS[method].params.safeParse(params);
      if (!parsed.success) throw new BridgeError(`Invalid ${method} request.`);
      return handler(parsed.data as BridgeMethodParams<M>);
    });
  }

  onEvent(listener: (event: BridgeEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  close(): void {
    this.peer.close();
  }

  private dispatch(name: string, data: unknown): void {
    const event = BridgeEventSchema.safeParse({ name, ...(data === undefined ? {} : { data }) });
    if (!event.success) {
      this.log.warn(`bridge event ${name} ignored: unexpected form`);
      return;
    }
    for (const listener of this.listeners) {
      try {
        listener(event.data);
      } catch {
        this.log.warn(`a bridge ${name} listener failed`);
      }
    }
  }
}
