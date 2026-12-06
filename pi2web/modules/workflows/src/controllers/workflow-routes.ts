// The workflow itself (Pi Web's app/api/workflows/route.ts and [id]/**):
//   GET    /api/workflows                      ?q=&tag=&active=&sort=&scope=&project= the list
//   POST   /api/workflows                      { name?, workflow?, scope?, projectCwd? } create
//   POST   /api/workflows/import               { workflow } a Pi Web or n8n file → 201 { workflow, warnings }
//   GET    /api/workflows/templates            the bundled templates
//   POST   /api/workflows/templates/:id        { name? } → 201 an inactive workflow
//   GET    /api/workflows/:id                  | PUT { workflow, versionId, source? } | PATCH { name?, tags?, settings?, versionId } | DELETE ?keepExecutions=1
//   POST   /api/workflows/:id/duplicate        { name? } an inactive copy
//   POST   /api/workflows/:id/activate         { active, cancelRunning? } → { activation }
//   POST   /api/workflows/:id/test-webhook     { nodeName, workflow? } listen 120 s | GET | DELETE
//   POST   /api/workflows/:id/run              a manual run → 202 { executionId }
//   GET    /api/workflows/:id/versions         ?limit= | versions/:versionId
//   POST   /api/workflows/:id/versions/:versionId/restore { versionId } (the current one) → the restored workflow
//   GET    /api/workflows/:id/export           ?format=n8n|pi the workflow as a JSON file
// The work is WorkflowActions'.
import { contentDisposition, readJson, readQuery, type App } from "@pi2web/server";
import type { WorkflowFile } from "@pi2web/workflows";
import {
  ActivateBody,
  CreateBody,
  DeleteQuery,
  DuplicateBody,
  ExportQuery,
  ImportBody,
  LimitQuery,
  ListQuery,
  PatchBody,
  RestoreBody,
  RunBody,
  SaveBody,
  TemplateBody,
  TestWebhookBody,
} from "../models/schemas.ts";
import type { WorkflowActions } from "../services/workflow-actions.ts";
import { handled, idParam, requestHost, type Ctx } from "./http.ts";

/**
 * Registered after every other route file: Hono runs handlers in the order
 * they were added, and `/api/workflows/:id` would also match
 * `/api/workflows/settings` and the other fixed paths.
 */
export function workflowRoutes(app: App, actions: WorkflowActions): void {
  const workflowId = (c: Ctx) => idParam(c, "id", "Workflow not found");
  const answer = (c: Ctx, workflow: WorkflowFile, status: 200 | 201 = 200, extra: Record<string, unknown> = {}) =>
    c.json({ ...actions.answer(workflow, requestHost(c)), ...extra }, status);

  app.get(
    "/api/workflows",
    handled((c) => c.json({ items: actions.list(readQuery(c, ListQuery)), nextCursor: null })),
  );

  app.post(
    "/api/workflows",
    handled(async (c) => answer(c, await actions.create(await readJson(c, CreateBody)), 201)),
  );

  app.post(
    "/api/workflows/import",
    handled(async (c) => {
      const { workflow, warnings } = actions.importFile((await readJson(c, ImportBody)).workflow);
      return answer(c, workflow, 201, { warnings });
    }),
  );

  app.get("/api/workflows/templates", (c) => c.json({ templates: actions.templates() }));

  app.post(
    "/api/workflows/templates/:templateId",
    handled(async (c) => {
      // The body is optional: the client sends the name in the user's language.
      const body = c.req.header("content-type") ? await readJson(c, TemplateBody) : {};
      return answer(c, actions.fromTemplate(c.req.param("templateId") ?? "", body.name), 201);
    }),
  );

  app.get(
    "/api/workflows/:id",
    handled((c) => answer(c, actions.get(workflowId(c)))),
  );

  app.put(
    "/api/workflows/:id",
    handled(async (c) => {
      const id = workflowId(c);
      const body = await readJson(c, SaveBody);
      return answer(c, await actions.save(id, body.workflow, body.versionId, body.source ?? "editor"));
    }),
  );

  app.patch(
    "/api/workflows/:id",
    handled(async (c) => {
      const id = workflowId(c);
      return answer(c, await actions.patch(id, await readJson(c, PatchBody)));
    }),
  );

  app.delete(
    "/api/workflows/:id",
    handled(async (c) => {
      const id = workflowId(c);
      await actions.delete(id, readQuery(c, DeleteQuery).keepExecutions === "1");
      return c.body(null, 204);
    }),
  );

  app.post(
    "/api/workflows/:id/duplicate",
    handled(async (c) => {
      const id = workflowId(c);
      return answer(c, actions.duplicate(id, (await readJson(c, DuplicateBody)).name), 201);
    }),
  );

  app.post(
    "/api/workflows/:id/activate",
    handled(async (c) => {
      const id = workflowId(c);
      const body = await readJson(c, ActivateBody);
      return c.json({ activation: await actions.setActive(id, body.active, body.cancelRunning === true, requestHost(c)) });
    }),
  );

  app.post(
    "/api/workflows/:id/test-webhook",
    handled(async (c) => {
      const id = workflowId(c);
      const body = await readJson(c, TestWebhookBody);
      return c.json(actions.listenTestWebhook(id, body.nodeName, body.workflow, requestHost(c)));
    }),
  );

  app.get(
    "/api/workflows/:id/test-webhook",
    handled((c) => c.json(actions.testWebhook(workflowId(c), requestHost(c)))),
  );

  app.delete(
    "/api/workflows/:id/test-webhook",
    handled((c) => {
      actions.stopTestWebhooks(workflowId(c));
      return c.body(null, 204);
    }),
  );

  app.post(
    "/api/workflows/:id/run",
    handled(async (c) => {
      const id = workflowId(c);
      return c.json({ executionId: actions.run(id, await readJson(c, RunBody)) }, 202);
    }),
  );

  app.get(
    "/api/workflows/:id/versions",
    handled((c) => {
      const id = workflowId(c);
      return c.json({ items: actions.versions(id, readQuery(c, LimitQuery).limit ?? 50) });
    }),
  );

  app.get(
    "/api/workflows/:id/versions/:versionId",
    handled((c) => c.json({ workflow: actions.version(idParam(c, "id", "Version not found"), c.req.param("versionId") ?? "") })),
  );

  app.post(
    "/api/workflows/:id/versions/:versionId/restore",
    handled(async (c) => {
      const id = workflowId(c);
      const { versionId } = await readJson(c, RestoreBody);
      return answer(c, await actions.restore(id, c.req.param("versionId") ?? "", versionId));
    }),
  );

  app.get(
    "/api/workflows/:id/export",
    handled((c) => {
      const id = workflowId(c);
      const file = actions.exportFile(id, readQuery(c, ExportQuery).format);
      c.header("Content-Disposition", contentDisposition("attachment", file.fileName, "workflow.json"));
      if (file.unmapped.length) c.header("X-Pi-Unmapped-Types", file.unmapped.join(","));
      c.header("Content-Type", "application/json; charset=utf-8");
      return c.body(file.text);
    }),
  );
}
