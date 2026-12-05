// Executions (Pi Web's app/api/workflows/executions/**):
//   GET    /api/workflows/executions                 ?workflowId=&status=&mode=&from=&to=&customKey=&customValue=&cursor=&limit=
//   DELETE /api/workflows/executions                 { ids }
//   GET    /api/workflows/executions/events          SSE ?executionId= | ?workflowId=
//   GET    /api/workflows/executions/:id             ?includeData=1 | DELETE
//   POST   /api/workflows/executions/:id/stop | retry { useCurrentWorkflow? } | resume { data? }
//   GET    /api/workflows/executions/:id/binary/:binaryId  ?download=1
import { contentDisposition, readJson, readQuery, sse, type App } from "@pi2web/server";
import { DownloadQuery, EventsQuery, ExecutionsQuery, IdsBody, IncludeDataQuery, ResumeBody, RetryBody } from "../models/schemas.ts";
import { EXECUTION_MODES, EXECUTION_STATUSES, type ExecutionActions } from "../services/execution-actions.ts";
import { handled, idParam, parseList, type Ctx } from "./http.ts";

export function executionRoutes(app: App, executions: ExecutionActions): void {
  const executionId = (c: Ctx) => idParam(c, "id", "Execution not found");

  app.get(
    "/api/workflows/executions",
    handled((c) => {
      const query = readQuery(c, ExecutionsQuery);
      const status = parseList(query.status, EXECUTION_STATUSES);
      const mode = parseList(query.mode, EXECUTION_MODES);
      return c.json(
        executions.list({
          ...(query.workflowId ? { workflowId: query.workflowId } : {}),
          ...(status ? { status } : {}),
          ...(mode ? { mode } : {}),
          ...(query.from ? { from: query.from } : {}),
          ...(query.to ? { to: query.to } : {}),
          ...(query.customKey ? { customData: { key: query.customKey, value: query.customValue ?? "" } } : {}),
          ...(query.cursor ? { cursor: query.cursor } : {}),
          limit: query.limit ?? 50,
        }),
      );
    }),
  );

  app.delete(
    "/api/workflows/executions",
    handled(async (c) => c.json({ deleted: executions.deleteMany((await readJson(c, IdsBody)).ids) })),
  );

  // Before /executions/:id, which would take "events" for an id.
  app.get(
    "/api/workflows/executions/events",
    handled((c) => {
      const follow = executions.follower(readQuery(c, EventsQuery));
      return sse(c, (sink) => follow((event) => sink.send(event), () => sink.close()));
    }),
  );

  app.get(
    "/api/workflows/executions/:id",
    handled((c) => {
      const id = executionId(c);
      return c.json(executions.get(id, readQuery(c, IncludeDataQuery).includeData === "1"));
    }),
  );

  app.delete(
    "/api/workflows/executions/:id",
    handled((c) => {
      executions.delete(executionId(c));
      return c.body(null, 204);
    }),
  );

  app.post(
    "/api/workflows/executions/:id/stop",
    handled((c) => c.json({ status: executions.stop(executionId(c)) })),
  );

  app.post(
    "/api/workflows/executions/:id/retry",
    handled(async (c) => {
      const id = executionId(c);
      const body = await readJson(c, RetryBody);
      return c.json({ executionId: executions.retry(id, body.useCurrentWorkflow === true) }, 202);
    }),
  );

  app.post(
    "/api/workflows/executions/:id/resume",
    handled(async (c) => {
      const id = executionId(c);
      executions.resume(id, (await readJson(c, ResumeBody)).data);
      return c.json({ status: "running" });
    }),
  );

  app.get(
    "/api/workflows/executions/:id/binary/:binaryId",
    handled((c) => {
      const id = idParam(c, "id", "Binary data not found");
      const { download } = readQuery(c, DownloadQuery);
      const file = executions.binary(id, c.req.param("binaryId") ?? "");
      c.header("Content-Type", file.inlineSafe ? file.mimeType : "application/octet-stream");
      c.header("Content-Length", String(file.size));
      c.header("Content-Disposition", contentDisposition(download === "1" || !file.inlineSafe ? "attachment" : "inline", file.name, "download"));
      c.header("X-Content-Type-Options", "nosniff");
      c.header("Cache-Control", "private, no-store");
      return c.body(file.body);
    }),
  );
}
