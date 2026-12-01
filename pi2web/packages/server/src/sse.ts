// Server-sent events with a heartbeat, so proxies keep the connection open
// and a dead client is noticed. The subscription ends when the client leaves,
// and a client that stops reading (a phone with its screen off) is dropped
// instead of buffering forever: past `highWaterBytes` it loses the events a
// later one repairs, past `maxQueuedBytes` the stream, and it reconnects.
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
  /** Bytes waiting for a slow client before it is disconnected. */
  maxQueuedBytes?: number;
  /** Bytes waiting beyond which droppable events are skipped. */
  highWaterBytes?: number;
  /** Events a later one supersedes (streaming deltas, partial output). */
  isDroppable?: (data: unknown) => boolean;
}

export const SSE_MAX_QUEUED_BYTES = 16 * 1024 * 1024;
export const SSE_HIGH_WATER_BYTES = 512 * 1024;

export function sse(
  c: Context,
  /** Returns the unsubscribe function, if any. */
  subscribe: (sink: SseSink) => (() => void) | undefined,
  options: SseOptions = {},
): Response {
  const maxQueued = options.maxQueued ?? 10_000;
  const maxQueuedBytes = options.maxQueuedBytes ?? SSE_MAX_QUEUED_BYTES;
  const highWaterBytes = options.highWaterBytes ?? SSE_HIGH_WATER_BYTES;
  const response = streamSSE(c, async (stream) => {
    let closed = false;
    let queued = 0;
    let queuedBytes = 0;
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
    const enqueue = (write: () => Promise<unknown>, bytes: number) => {
      if (closed) return;
      queuedBytes += bytes;
      if (++queued > maxQueued || queuedBytes > maxQueuedBytes) return close();
      chain = chain
        .then(write)
        .then(() => {
          queued--;
          queuedBytes -= bytes;
        })
        .catch(close);
    };
    const sink: SseSink = {
      send(data, event) {
        if (closed) return;
        if (queuedBytes > highWaterBytes && options.isDroppable?.(data)) return;
        const payload = JSON.stringify(data);
        enqueue(() => stream.writeSSE(event === undefined ? { data: payload } : { data: payload, event }), payload.length);
      },
      close,
    };
    stream.onAbort(close);
    // A client gone without reading to the end: the server aborts its request.
    c.req.raw.signal.addEventListener("abort", close, { once: true });
    const heartbeat = setInterval(() => enqueue(() => stream.write(": ping\n\n"), 8), options.heartbeatMs ?? 15_000);
    const unsubscribe = subscribe(sink);
    try {
      await done;
      if (queued <= maxQueued && queuedBytes <= maxQueuedBytes) await chain;
    } finally {
      clearInterval(heartbeat);
      unsubscribe?.();
    }
  });
  response.headers.set("Cache-Control", "no-store");
  response.headers.set("X-Accel-Buffering", "no");
  return response;
}
