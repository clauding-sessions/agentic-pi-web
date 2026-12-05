// An RpcClient's transport over one remote session's stream (T12.4): pi's
// records as the runner forwards them, commands kept until the runner has
// them. The stream may already carry records of an earlier client (a run the
// orchestrator took over after a restart), so this client's command ids get a
// prefix of its own, and answers without it are left out: they belong to
// another client, never to this one's requests.
import { randomBytes } from "node:crypto";
import type { ExitInfo, RpcTransport, TransportHandlers } from "@pi2web/pi-rpc";
import type { RemoteSessionStream, SessionRecord } from "./session-stream.ts";

export interface RemoteTransportOptions {
  /** Asks the runner to stop the session (`session.stop`); a PC out of reach gets it after its reconnect. False: the runner has no such run. */
  stop(): Promise<boolean>;
}

/** How long close() waits for pi's exit to come back after the stop was asked. */
const EXIT_WAIT_MS = 10_000;

export class RemoteTransport implements RpcTransport {
  readonly pid = undefined;
  readonly stderr = "";
  readonly exited: Promise<ExitInfo>;
  private readonly stream: RemoteSessionStream;
  private readonly options: RemoteTransportOptions;
  private readonly prefix = `o${randomBytes(6).toString("base64url")}-`;
  private finish!: (info: ExitInfo) => void;
  private done = false;
  private off: (() => void) | undefined;

  constructor(stream: RemoteSessionStream, options: RemoteTransportOptions) {
    this.stream = stream;
    this.options = options;
    this.exited = new Promise((resolve) => {
      this.finish = (info) => {
        if (this.done) return;
        this.done = true;
        this.off?.();
        resolve(info);
      };
    });
  }

  /** The records the stream holds already, then each as it comes. */
  start(handlers: TransportHandlers): void {
    const deliver = (record: SessionRecord) => this.deliver(record, handlers);
    this.off = this.stream.onRecord(deliver);
    for (const record of this.stream.records) deliver(record);
    if (this.stream.gone) this.finish({ code: null, signal: null });
  }

  private deliver(record: SessionRecord, handlers: TransportHandlers): void {
    if (this.done) return;
    switch (record.type) {
      case "rpc": {
        const frame = record.frame;
        if (frame.type === "response" && typeof frame.id === "string") {
          if (!frame.id.startsWith(this.prefix)) return;
          handlers.onRecord({ ...frame, id: frame.id.slice(this.prefix.length) });
          return;
        }
        handlers.onRecord(frame);
        return;
      }
      case "dropped":
        handlers.onProblem(`the remote PC dropped a ${record.bytes}-byte record over the size limit`);
        return;
      case "resync":
        handlers.onProblem("the remote PC lost records; the transcript comes from its session file");
        return;
      case "exit":
        this.finish({ code: record.code, signal: record.signal as NodeJS.Signals | null });
        return;
      case "gone":
        this.finish({ code: null, signal: null });
    }
  }

  write(record: Record<string, unknown>): Promise<void> {
    // A command's id is this client's and gets its prefix; a dialog's answer carries pi's own id, which stays.
    const own = typeof record.id === "string" && record.type !== "extension_ui_response";
    const id = own ? { id: `${this.prefix}${record.id}` } : {};
    this.stream.send({ ...record, ...id, type: String(record.type) });
    return Promise.resolve();
  }

  /** Asks the runner to stop pi and waits a while for its exit; a PC out of reach gets the stop after its reconnect. */
  async close(graceMs: number): Promise<ExitInfo> {
    if (this.done) return this.exited;
    // The stop goes out now or after a reconnect; this side gives up waiting for pi's exit after a while.
    void this.options.stop().then((known) => known || this.finish({ code: null, signal: null }), () => undefined);
    const timer = setTimeout(() => this.finish({ code: null, signal: "SIGTERM" }), Math.max(graceMs, EXIT_WAIT_MS));
    try {
      return await this.exited;
    } finally {
      clearTimeout(timer);
    }
  }

  /** Signals go nowhere: pi runs on the other PC. */
  kill(): void {}
}
