// Executions (Pi Web's app/api/workflows/executions/**): the list, one with
// its run data, stop, retry, resume, an item's binary data and the live
// events. Stacks stay in the log, never in the editor's payload (01 §4.1).
import { createReadStream } from "node:fs";
import { Readable } from "node:stream";
import { publicNodeError, type ExecutionEvent, type ExecutionMode, type ExecutionStatus, type RunData, type WorkflowService } from "@pi2web/workflows";
import { BinaryStore } from "@pi2web/workflows/engine/binary";
import { retryState } from "@pi2web/workflows/engine/continue";
import { subscribeExecutionEvents, workflowStreamClosers } from "@pi2web/workflows/engine/events";
import { workflowDataDir } from "@pi2web/workflows/paths";
import { ApiError } from "./api-error.ts";

export const EXECUTION_STATUSES: readonly ExecutionStatus[] = ["new", "running", "waiting", "success", "error", "canceled", "crashed"];
export const EXECUTION_MODES: readonly ExecutionMode[] = ["manual", "trigger", "webhook", "retry", "integrated", "error", "builder_test", "evaluation"];

/** Shown inline only when a browser cannot run it as a page of this origin. */
const INLINE_SAFE = /^(image\/(png|jpeg|gif|webp)|application\/pdf|text\/plain|application\/json)$/;
const NOT_FOUND = "Execution not found";

export interface ExecutionFilter {
  workflowId?: string;
  status?: ExecutionStatus[];
  mode?: ExecutionMode[];
  from?: string;
  to?: string;
  customData?: { key: string; value: string };
  cursor?: string;
  limit: number;
}

export class ExecutionActions {
  readonly #service: () => WorkflowService;

  /** `service` throws while the workflow service is unavailable. */
  constructor(service: () => WorkflowService) {
    this.#service = service;
  }

  /** A page of executions, and how many run and wait in the queue. */
  list(filter: ExecutionFilter) {
    const service = this.#service();
    return { ...service.executions.list(filter), running: service.manager.runningCount, queued: service.manager.queuedCount };
  }

  /** Deletes the executions that are not running; how many went. */
  deleteMany(ids: string[]): number {
    return this.#service().executions.delete(ids).length;
  }

  /**
   * The execution events the editor follows: those of one execution, of one workflow, or all.
   * Checked before the stream opens (the service may be unavailable); the follower calls `send`
   * with each event, `close` when the server shuts down, and returns the unsubscribe.
   */
  follower(scope: { executionId?: string | undefined; workflowId?: string | undefined }) {
    this.#service();
    return (send: (event: ExecutionEvent | { type: "connected" }) => void, close: () => void) => this.#follow(scope, send, close);
  }

  #follow(scope: { executionId?: string | undefined; workflowId?: string | undefined }, send: (event: ExecutionEvent | { type: "connected" }) => void, close: () => void): () => void {
    const { executionId, workflowId } = scope;
    const matches = (event: ExecutionEvent) => {
      if (event.type === "queue_changed") return !executionId;
      if (event.type === "builder_proposal") return !executionId && (!workflowId || event.workflowId === workflowId);
      if (executionId) return event.executionId === executionId;
      if (workflowId) return event.workflowId === workflowId;
      return true;
    };
    const unsubscribe = subscribeExecutionEvents((event) => {
      // Token deltas are for hosted chats; the editor gets whole messages.
      if (event.type === "node_progress" && event.progress.kind === "agent_delta") return;
      if (matches(event)) send(event);
    });
    // Shutdown closes every stream before the runs stop (lifecycle in index.ts).
    workflowStreamClosers().add(close);
    send({ type: "connected" });
    return () => {
      unsubscribe();
      workflowStreamClosers().delete(close);
    };
  }

  /** The execution, its agent runs and, asked for, the workflow it ran and its run data. */
  get(id: string, includeData: boolean) {
    const service = this.#service();
    const execution = service.executions.get(id);
    if (!execution) throw new ApiError("not_found", NOT_FOUND);
    const data = includeData ? service.executions.getData(id) : undefined;
    return {
      execution,
      ...(data ? { workflow: data.workflow, runData: withoutStacks(data.runData) } : {}),
      agentRuns: service.executions.agentRuns(id),
    };
  }

  delete(id: string): void {
    const service = this.#service();
    if (!service.executions.get(id)) throw new ApiError("not_found", NOT_FOUND);
    if (service.executions.delete([id]).length === 0) throw new ApiError("execution_not_running", "A running execution cannot be deleted");
  }

  /** Stops a running execution (or cancels its wait); its status afterwards. */
  stop(id: string): ExecutionStatus {
    const service = this.#service();
    const execution = service.executions.get(id);
    if (!execution) throw new ApiError("not_found", NOT_FOUND);
    if (!service.manager.stop(id)) throw new ApiError("execution_not_running", "The execution is not running");
    service.executions.audit("execution_stopped", { workflowId: execution.workflowId, executionId: id });
    return service.executions.get(id)?.status ?? execution.status;
  }

  /** Runs a failed execution again: from the failed node with the earlier run data, else from the trigger with its payload. */
  retry(id: string, useCurrentWorkflow: boolean): string {
    const service = this.#service();
    const summary = service.executions.get(id);
    if (!summary) throw new ApiError("not_found", NOT_FOUND);
    if (summary.status !== "error" && summary.status !== "crashed" && summary.status !== "canceled") {
      throw new ApiError("not_retryable", "Only failed, crashed or canceled executions can be retried");
    }
    const data = service.executions.getData(id);
    if (!data) throw new ApiError("no_execution_data", "The execution kept no data to retry from (Workflow settings › Save failed executions)");
    const current = useCurrentWorkflow ? service.store.get(summary.workflowId) : undefined;
    if (useCurrentWorkflow && !current) throw new ApiError("not_found", "The workflow no longer exists");
    const workflow = structuredClone(current ?? data.workflow);
    const state = retryState(data.runData, summary.errorNode, workflow);
    const { executionId } = service.run({
      workflow,
      mode: "retry",
      retryOf: id,
      ...(summary.triggerNode ? { triggerNode: summary.triggerNode } : {}),
      ...(state ? { resume: state } : data.triggerPayload ? { triggerItems: data.triggerPayload } : {}),
      ...(summary.customData ? { customData: summary.customData } : {}),
    });
    service.executions.audit("execution_retried", { workflowId: summary.workflowId, executionId, data: { retryOf: id, fromNode: state?.stack[0]?.node ?? null } });
    return executionId;
  }

  /** Continues a waiting execution: a webhook wait gets `data` as its item, a time wait continues at once. */
  resume(id: string, data: unknown): void {
    const service = this.#service();
    const state = service.manager.waitingState(id);
    if (!state) throw new ApiError("execution_not_waiting", "The execution is not waiting");
    const started = service.manager.resume(id, state.request.webhook ? { items: [{ json: { headers: {}, params: {}, query: {}, body: data ?? {} } }] } : {});
    if (!started) throw new ApiError("execution_not_waiting", "The execution is not waiting");
    service.executions.audit("execution_resumed", { executionId: id, data: { by: "ui" } });
  }

  /** One binary item of the execution; a binary id is `<executionId>.<random>`, so only this execution's files. */
  binary(id: string, binaryId: string) {
    const file = binaryId.startsWith(`${id}.`) ? new BinaryStore(workflowDataDir(this.#service().agentDir)).file(binaryId) : undefined;
    if (!file) throw new ApiError("not_found", "Binary data not found");
    return {
      body: Readable.toWeb(createReadStream(file.path)) as ReadableStream,
      size: file.size,
      mimeType: file.meta.mimeType,
      name: file.meta.fileName ?? binaryId,
      inlineSafe: INLINE_SAFE.test(file.meta.mimeType),
    };
  }
}

function withoutStacks(runData: RunData): RunData {
  return Object.fromEntries(Object.entries(runData).map(([name, runs]) => [name, runs.map((run) => (run.error ? { ...run, error: publicNodeError(run.error) } : run))]));
}
