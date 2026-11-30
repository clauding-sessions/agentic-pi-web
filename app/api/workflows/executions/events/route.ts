// [agentic-fork] GET SSE of execution events (02-engine.md §13), filtered by ?executionId= or
// ?workflowId=; a heartbeat every 30 s. Items are never streamed: they are loaded by id.
import { subscribeExecutionEvents, workflowStreamClosers } from "@/lib/workflows/engine/events";
import type { ExecutionEvent } from "@/lib/workflows/types";

export const dynamic = "force-dynamic";

const HEARTBEAT_MS = 30_000;

export async function GET(request: Request) {
  if (request.signal.aborted) return new Response(null, { status: 204 });
  const url = new URL(request.url);
  const executionId = url.searchParams.get("executionId");
  const workflowId = url.searchParams.get("workflowId");
  const matches = (event: ExecutionEvent) => {
    if (event.type === "queue_changed") return !executionId;
    if (event.type === "builder_proposal") return !executionId && (!workflowId || event.workflowId === workflowId);
    if (executionId) return event.executionId === executionId;
    if (workflowId) return event.workflowId === workflowId;
    return true;
  };
  const encoder = new TextEncoder();
  let close: (() => void) | undefined;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let closed = false;
      const send = (payload: unknown) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`));
        } catch {
          close?.();
        }
      };
      const unsubscribe = subscribeExecutionEvents((event) => {
        // Token deltas are for hosted chats in this process; the editor gets whole messages.
        if (event.type === "node_progress" && event.progress.kind === "agent_delta") return;
        if (matches(event)) send(event);
      });
      const heartbeat = setInterval(() => send({ type: "heartbeat" }), HEARTBEAT_MS);
      close = () => {
        if (closed) return;
        closed = true;
        clearInterval(heartbeat);
        unsubscribe();
        workflowStreamClosers().delete(close!);
        try {
          controller.close();
        } catch {
          // already closed
        }
      };
      workflowStreamClosers().add(close);
      request.signal.addEventListener("abort", close, { once: true });
      send({ type: "connected" });
    },
    cancel() {
      close?.();
    },
  });
  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}
