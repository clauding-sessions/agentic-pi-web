// [agentic-fork] Boot and shutdown of the workflow service (07-triggers.md §1.1, 02-engine.md §8).

import { closeAllWorkflowEventStreams } from "./engine/events";

const DEFAULT_GRACE_MS = 30_000;

export function workflowShutdownGraceMs(environment: NodeJS.ProcessEnv = process.env): number {
  const value = Number(environment.PI_WEB_WORKFLOW_SHUTDOWN_GRACE_MS);
  return Number.isFinite(value) && value >= 0 ? value : DEFAULT_GRACE_MS;
}

export function startWorkflowsInBackground(): void {
  if (process.env.PI_WEB_DISABLE_WORKFLOWS === "1" || process.env.PI_WEB_WORKFLOWS === "0") return;
  void import("./service")
    .then(({ getWorkflowService }) => {
      const service = getWorkflowService();
      if (service.status !== "ready") console.warn(`[workflow] service status: ${service.status}`);
    })
    .catch((error: unknown) => {
      console.error("[workflow] could not start:", error instanceof Error ? error.message : error);
    });
}

let shuttingDown: Promise<void> | undefined;

/** Lets running executions finish within the grace time, then cancels them. */
export function shutdownWorkflows(): Promise<void> {
  shuttingDown ??= (async () => {
    closeAllWorkflowEventStreams();
    const scope = globalThis as { __piWebWorkflowService?: { service: { manager: { shutdown(ms: number): Promise<void> }; triggers: { drain(): void; close(): Promise<void> } } } };
    const service = scope.__piWebWorkflowService?.service;
    if (!service) return;
    try {
      // No new trigger starts; webhooks answer 503 meanwhile (12 §8.4).
      service.triggers.drain();
      await service.manager.shutdown(workflowShutdownGraceMs());
      await service.triggers.close();
    } catch (error) {
      console.error("[workflow] shutdown failed:", error instanceof Error ? error.message : error);
    }
  })();
  return shuttingDown;
}
