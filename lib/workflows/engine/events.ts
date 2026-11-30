// [agentic-fork] In-process bus for execution events (02-engine.md §13). The SSE route subscribes.

import type { ExecutionEvent } from "../types";

type Listener = (event: ExecutionEvent) => void;

interface EventBus {
  listeners: Set<Listener>;
}

const BUS_KEY = "__piWebWorkflowEventBus";

function bus(): EventBus {
  const scope = globalThis as typeof globalThis & { [BUS_KEY]?: EventBus };
  scope[BUS_KEY] ??= { listeners: new Set() };
  return scope[BUS_KEY];
}

export function publishExecutionEvent(event: ExecutionEvent): void {
  for (const listener of [...bus().listeners]) {
    try {
      listener(event);
    } catch (error) {
      console.error("[workflow] event listener failed:", error instanceof Error ? error.message : error);
    }
  }
}

export function subscribeExecutionEvents(listener: Listener): () => void {
  bus().listeners.add(listener);
  return () => bus().listeners.delete(listener);
}

const CLOSERS_KEY = Symbol.for("pi-web.workflowEventStreamClosers");

/** Open SSE streams of execution events; closed on shutdown signals (instrumentation-node.ts). */
export function workflowStreamClosers(): Set<() => void> {
  const scope = globalThis as Record<symbol, Set<() => void> | undefined>;
  return (scope[CLOSERS_KEY] ??= new Set());
}

export function closeAllWorkflowEventStreams(): void {
  for (const close of [...workflowStreamClosers()]) {
    try {
      close();
    } catch {
      // already closed
    }
  }
}
