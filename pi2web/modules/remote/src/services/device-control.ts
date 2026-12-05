// The orchestrator's end of one device's control channel: requests with ids
// that wait while the device is away and go again, with the same id, after a
// reconnect (the runner answers a known id once, threat model R20), and the
// runner's latest status.
import { randomBytes } from "node:crypto";
import { parseResult, type ControlToOrchestrator, type ErrorCode, type Method, type MethodParams, type MethodResult, type RunnerStatus } from "@pi2web/remote-protocol";
import type { Link } from "@pi2web/remote-tls";

export class RemoteRequestError extends Error {
  override name = "RemoteRequestError";
  readonly code: ErrorCode | "protocol" | "timeout" | "closed";
  constructor(code: RemoteRequestError["code"], message: string) {
    super(message);
    this.code = code;
  }
}

interface Pending {
  method: Method;
  request: { type: "request"; id: string; method: string; params: unknown };
  resolve(result: unknown): void;
  reject(error: Error): void;
  timer: NodeJS.Timeout | undefined;
}

/** Requests waiting at most; the oldest is refused when more come. */
const MAX_PENDING = 256;

export class DeviceControl {
  private link: Link<ControlToOrchestrator> | undefined;
  private readonly pending = new Map<string, Pending>();
  private readonly statusListeners = new Set<(status: RunnerStatus) => void>();
  minor = 0;
  status: RunnerStatus | undefined;

  get online(): boolean {
    return this.link?.open === true;
  }

  /** The control link now; requests that wait go out on it. */
  attach(link: Link<ControlToOrchestrator>, minor: number): void {
    this.link = link;
    this.minor = minor;
    for (const pending of this.pending.values()) link.send(pending.request);
  }

  detach(link: Link<ControlToOrchestrator>): void {
    if (this.link === link) this.link = undefined;
  }

  get socket(): Link<ControlToOrchestrator>["socket"] | undefined {
    return this.online ? this.link?.socket : undefined;
  }

  /**
   * Asks the runner. Waits while the device is offline (a delegation waits
   * across disconnects, PLAN §7.9) unless `timeoutMs` is given; `signal`
   * gives up waiting (a request that belongs to one connection).
   */
  request<M extends Method>(method: M, params: MethodParams<M>, timeoutMs = 0, signal?: AbortSignal): Promise<MethodResult<M>> {
    const id = randomBytes(12).toString("base64url");
    return new Promise((resolve, reject) => {
      if (signal?.aborted) return reject(new RemoteRequestError("closed", `${method} was given up.`));
      if (this.pending.size >= MAX_PENDING) {
        const [oldest] = this.pending.keys();
        if (oldest) this.settle(oldest)?.reject(new RemoteRequestError("closed", "Too many requests wait for this device."));
      }
      const pending: Pending = {
        method,
        request: { type: "request", id, method, params },
        resolve: resolve as (result: unknown) => void,
        reject,
        timer: timeoutMs > 0 ? setTimeout(() => this.settle(id)?.reject(new RemoteRequestError("timeout", `The remote PC did not answer ${method} in time.`)), timeoutMs) : undefined,
      };
      this.pending.set(id, pending);
      signal?.addEventListener("abort", () => this.settle(id)?.reject(new RemoteRequestError("closed", `${method} was given up.`)), { once: true });
      if (this.online) this.link?.send(pending.request);
    });
  }

  onStatus(listener: (status: RunnerStatus) => void): () => void {
    this.statusListeners.add(listener);
    return () => this.statusListeners.delete(listener);
  }

  /** A message on the control channel (ping, pong and bye are the link's). */
  receive(message: ControlToOrchestrator): void {
    if (message.type === "status") {
      this.status = message.status;
      for (const listener of [...this.statusListeners]) listener(message.status);
      return;
    }
    if (message.type !== "response") return;
    const pending = this.settle(message.id);
    if (!pending) return;
    if (!message.ok) return pending.reject(new RemoteRequestError(message.error.code, message.error.message));
    const result = parseResult(pending.method, message.result);
    if (result.ok) pending.resolve(result.result);
    else pending.reject(new RemoteRequestError("protocol", result.message));
  }

  /** The device is gone for good (revoked, removed) or the orchestrator stops: every waiting request fails. */
  close(message: string): void {
    for (const id of [...this.pending.keys()]) this.settle(id)?.reject(new RemoteRequestError("closed", message));
  }

  private settle(id: string): Pending | undefined {
    const pending = this.pending.get(id);
    if (!pending) return undefined;
    this.pending.delete(id);
    clearTimeout(pending.timer);
    return pending;
  }
}
