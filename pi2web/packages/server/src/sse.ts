// Server-sent events with a heartbeat, so proxies keep the connection open
// and a dead client is noticed. The subscription ends when the client leaves,
// and a client that stops reading is dropped instead of buffering forever.
import type { Context } from "hono";
import { streamSSE } from "hono/streaming";

export interface SseSink {
  send(data: unknown, event?: string): void;
  close(): void;
}

export interface SseOptions {
  heartbeatMs?: number;
  /** Writes allowed to wait for a slow client before it is disconnected. */
  maxQueued?: number;
}

export function sse(
  c: Context,
  /** Returns the unsubscribe function, if any. */
  subscribe: (sink: SseSink) => (() => void) | undefined,
  options: SseOptions = {},
): Response {
  const maxQueued = options.maxQueued ?? 10_000;
  const response = streamSSE(c, async (stream) => {
    let closed = false;
    let queued = 0;
    let wake: () => void = () => {};
    const done = new Promise<void>((resolve) => {
      wake = resolve;
    });
    const close = () => {
      closed = true;
      wake();
    };
    // Writes are serialized; a slow client only delays its own stream.
    let chain = Promise.resolve();
    const enqueue = (write: () => Promise<unknown>) => {
      if (closed) return;
      if (++queued > maxQueued) return close();
      chain = chain
        .then(write)
        .then(() => void queued--)
        .catch(close);
    };
    const sink: SseSink = {
      send(data, event) {
        const payload = JSON.stringify(data);
        enqueue(() => stream.writeSSE(event === undefined ? { data: payload } : { data: payload, event }));
      },
      close,
    };
    stream.onAbort(close);
    const heartbeat = setInterval(() => enqueue(() => stream.write(": ping\n\n")), options.heartbeatMs ?? 15_000);
    const unsubscribe = subscribe(sink);
    try {
      await done;
      if (queued <= maxQueued) await chain;
    } finally {
      clearInterval(heartbeat);
      unsubscribe?.();
    }
  });
  response.headers.set("Cache-Control", "no-store");
  response.headers.set("X-Accel-Buffering", "no");
  return response;
}
