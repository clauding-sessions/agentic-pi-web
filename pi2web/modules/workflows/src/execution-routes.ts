// Executions: list, delete, one with its run data, stop, retry, resume, an
// item's binary data and the event stream (Pi Web's app/api/workflows/executions/**).
import { createReadStream } from "node:fs";
import { Readable } from "node:stream";
import { contentDisposition, readJson, readQuery, sse, type App } from "@pi2web/server";
import { publicNodeError, type ExecutionEvent, type ExecutionMode, type ExecutionStatus, type RunData } from "@pi2web/workflows";
import { BinaryStore } from "@pi2web/workflows/engine/binary";
import { retryState } from "@pi2web/workflows/engine/continue";
import { subscribeExecutionEvents, workflowStreamClosers } from "@pi2web/workflows/engine/events";
import { workflowDataDir } from "@pi2web/workflows/paths";
import { ApiError, handled, idParam, parseList, type RouteDeps } from "./http.ts";
import { DownloadQuery, EventsQuery, ExecutionsQuery, IdsBody, IncludeDataQuery, ResumeBody, RetryBody } from "./schemas.ts";

const STATUSES: readonly ExecutionStatus[] = ["new", "running", "waiting", "success", "error", "canceled", "crashed"];
const MODES: readonly ExecutionMode[] = ["manual", "trigger", "webhook", "retry", "integrated", "error", "builder_test", "evaluation"];

/** Shown inline only when a browser cannot run it as a page of this origin. */
const INLINE_SAFE = /^(image\/(png|jpeg|gif|webp)|application\/pdf|text\/plain|application\/json)$/;

/** Stacks stay in the log, not in the editor's payload (01 §4.1). */
function withoutStacks(runData: RunData): RunData {
  return Object.fromEntries(Object.entries(runData).map(([name, runs]) => [name, runs.map((run) => (run.error ? { ...run, error: publicNodeError(run.error) } : run))]));
}

const NOT_FOUND = "Execution not found";

export function executionRoutes(app: App, deps: RouteDeps): void {
  app.get(
    "/api/workflows/executions",
    handled((c) => {
      const query = readQuery(c, ExecutionsQuery);
      const service = deps.service();
      const status = parseList(query.status, STATUSES);
      const mode = parseList(query.mode, MODES);
      const page = service.executions.list({
        ...(query.workflowId ? { workflowId: query.workflowId } : {}),
        ...(status ? { status } : {}),
        ...(mode ? { mode } : {}),
        ...(query.from ? { from: query.from } : {}),
        ...(query.to ? { to: query.to } : {}),
        ...(query.customKey ? { customData: { key: query.customKey, value: query.customValue ?? "" } } : {}),
        ...(query.cursor ? { cursor: query.cursor } : {}),
        limit: query.limit ?? 50,
      });
      return c.json({ ...page, running: service.manager.runningCount, queued: service.manager.queuedCount });
    }),
  );

  app.delete(
    "/api/workflows/executions",
    handled(async (c) => {
      const { ids } = await readJson(c, IdsBody);
      return c.json({ deleted: deps.service().executions.delete(ids).length });
    }),
  );

  // Before /executions/:id, which would take "events" for an id.
  app.get(
    "/api/workflows/executions/events",
    handled((c) => {
      const { executionId, workflowId } = readQuery(c, EventsQuery);
      deps.service();
      const matches = (event: ExecutionEvent) => {
        if (event.type === "queue_changed") return !executionId;
        if (event.type === "builder_proposal") return !executionId && (!workflowId || event.workflowId === workflowId);
        if (executionId) return event.executionId === executionId;
        if (workflowId) return event.workflowId === workflowId;
        return true;
      };
      return sse(c, (sink) => {
        const unsubscribe = subscribeExecutionEvents((event) => {
          // Token deltas are for hosted chats; the editor gets whole messages.
          if (event.type === "node_progress" && event.progress.kind === "agent_delta") return;
          if (matches(event)) sink.send(event);
        });
        // Shutdown closes every stream before the runs stop (lifecycle in index.ts).
        const close = () => sink.close();
        workflowStreamClosers().add(close);
        sink.send({ type: "connected" });
        return () => {
          unsubscribe();
          workflowStreamClosers().delete(close);
        };
      });
    }),
  );

  app.get(
    "/api/workflows/executions/:id",
    handled((c) => {
      const id = idParam(c, "id", NOT_FOUND);
      const { includeData } = readQuery(c, IncludeDataQuery);
      const service = deps.service();
      const execution = service.executions.get(id);
      if (!execution) throw new ApiError("not_found", NOT_FOUND, 404);
      const data = includeData === "1" ? service.executions.getData(id) : undefined;
      return c.json({
        execution,
        ...(data ? { workflow: data.workflow, runData: withoutStacks(data.runData) } : {}),
        agentRuns: service.executions.agentRuns(id),
      });
    }),
  );

  app.delete(
    "/api/workflows/executions/:id",
    handled((c) => {
      const id = idParam(c, "id", NOT_FOUND);
      const service = deps.service();
      if (!service.executions.get(id)) throw new ApiError("not_found", NOT_FOUND, 404);
      if (service.executions.delete([id]).length === 0) throw new ApiError("execution_not_running", "A running execution cannot be deleted", 409);
      return c.body(null, 204);
    }),
  );

  app.post(
    "/api/workflows/executions/:id/stop",
    handled((c) => {
      const id = idParam(c, "id", NOT_FOUND);
      const service = deps.service();
      const execution = service.executions.get(id);
      if (!execution) throw new ApiError("not_found", NOT_FOUND, 404);
      if (!service.manager.stop(id)) throw new ApiError("execution_not_running", "The execution is not running", 409);
      service.executions.audit("execution_stopped", { workflowId: execution.workflowId, executionId: id });
      return c.json({ status: service.executions.get(id)?.status ?? execution.status });
    }),
  );

  app.post(
    "/api/workflows/executions/:id/retry",
    handled(async (c) => {
      const id = idParam(c, "id", NOT_FOUND);
      const body = await readJson(c, RetryBody);
      const service = deps.service();
      const summary = service.executions.get(id);
      if (!summary) throw new ApiError("not_found", NOT_FOUND, 404);
      if (summary.status !== "error" && summary.status !== "crashed" && summary.status !== "canceled") {
        throw new ApiError("not_retryable", "Only failed, crashed or canceled executions can be retried", 409);
      }
      const data = service.executions.getData(id);
      if (!data) throw new ApiError("no_execution_data", "The execution kept no data to retry from (Workflow settings › Save failed executions)", 409);
      const current = body.useCurrentWorkflow === true ? service.store.get(summary.workflowId) : undefined;
      if (body.useCurrentWorkflow === true && !current) throw new ApiError("not_found", "The workflow no longer exists", 404);
      const workflow = structuredClone(current ?? data.workflow);
      // From the failed node with the earlier run data, else from the trigger with its payload.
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
      return c.json({ executionId }, 202);
    }),
  );

  app.post(
    "/api/workflows/executions/:id/resume",
    handled(async (c) => {
      const id = idParam(c, "id", NOT_FOUND);
      const body = await readJson(c, ResumeBody);
      const service = deps.service();
      const state = service.manager.waitingState(id);
      if (!state) throw new ApiError("execution_not_waiting", "The execution is not waiting", 409);
      // A webhook wait gets `data` as its item, a time wait continues at once.
      const started = service.manager.resume(id, state.request.webhook ? { items: [{ json: { headers: {}, params: {}, query: {}, body: body.data ?? {} } }] } : {});
      if (!started) throw new ApiError("execution_not_waiting", "The execution is not waiting", 409);
      service.executions.audit("execution_resumed", { executionId: id, data: { by: "ui" } });
      return c.json({ status: "running" });
    }),
  );

  app.get(
    "/api/workflows/executions/:id/binary/:binaryId",
    handled((c) => {
      const id = idParam(c, "id", "Binary data not found");
      const binaryId = c.req.param("binaryId") ?? "";
      const { download } = readQuery(c, DownloadQuery);
      const service = deps.service();
      // A binary id is `<executionId>.<random>`: only this execution's files.
      const file = binaryId.startsWith(`${id}.`) ? new BinaryStore(workflowDataDir(service.agentDir)).file(binaryId) : undefined;
      if (!file) throw new ApiError("not_found", "Binary data not found", 404);
      const inlineSafe = INLINE_SAFE.test(file.meta.mimeType);
      const name = file.meta.fileName ?? binaryId;
      c.header("Content-Type", inlineSafe ? file.meta.mimeType : "application/octet-stream");
      c.header("Content-Length", String(file.size));
      c.header("Content-Disposition", contentDisposition(download === "1" || !inlineSafe ? "attachment" : "inline", name, "download"));
      c.header("X-Content-Type-Options", "nosniff");
      c.header("Cache-Control", "private, no-store");
      return c.body(Readable.toWeb(createReadStream(file.path)) as ReadableStream);
    }),
  );
}
