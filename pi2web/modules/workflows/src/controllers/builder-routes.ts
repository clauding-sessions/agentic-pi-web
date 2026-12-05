// "Build with pi" (10-builder.md, 08-api.md §7):
//   GET  /api/workflows/:id/builder                          { sessionId? }
//   POST /api/workflows/:id/builder                          { message, provider?, modelId?, thinkingLevel? } open or create the session, send
//   GET  /api/workflows/:id/builder/proposal                 { proposal? }
//   POST /api/workflows/:id/builder/proposal/:proposalId     { action: accept|reject, versionId, nodeNames? }
//   PUT  /api/workflows/:id/builder/draft                    { workflow } the editor's unsaved state
import { readJson, type App } from "@pi2web/server";
import { BuilderMessageBody, DraftBody, ProposalActionBody } from "../models/schemas.ts";
import type { BuilderSessions } from "../services/builder-sessions.ts";
import type { WorkflowActions } from "../services/workflow-actions.ts";
import { handled, idParam, requestHost, type Ctx } from "./http.ts";

const NO_STORE = { "Cache-Control": "no-store" };

export function builderRoutes(app: App, builder: BuilderSessions, actions: WorkflowActions): void {
  const workflowId = (c: Ctx) => idParam(c, "id", "Workflow not found");

  app.get(
    "/api/workflows/:id/builder",
    handled(async (c) => {
      const sessionId = await builder.sessionOf(workflowId(c));
      return c.json(sessionId ? { sessionId } : {}, 200, NO_STORE);
    }),
  );

  app.post(
    "/api/workflows/:id/builder",
    handled(async (c) => {
      const id = workflowId(c);
      const { sessionId, created } = await builder.send(id, await readJson(c, BuilderMessageBody));
      return c.json({ sessionId, created }, created ? 201 : 200, NO_STORE);
    }),
  );

  app.get(
    "/api/workflows/:id/builder/proposal",
    handled((c) => {
      const proposal = builder.proposal(workflowId(c));
      return c.json(proposal ? { proposal } : {}, 200, NO_STORE);
    }),
  );

  app.post(
    "/api/workflows/:id/builder/proposal/:proposalId",
    handled(async (c) => {
      const id = workflowId(c);
      const proposalId = idParam(c, "proposalId", "The proposal is no longer open");
      const body = await readJson(c, ProposalActionBody);
      if (body.action === "reject") {
        builder.reject(id, proposalId);
        return c.body(null, 204);
      }
      const workflow = await builder.accept(id, proposalId, body.versionId, body.nodeNames);
      return c.json(actions.answer(workflow, requestHost(c)));
    }),
  );

  app.put(
    "/api/workflows/:id/builder/draft",
    handled(async (c) => {
      const id = workflowId(c);
      builder.setDraft(id, (await readJson(c, DraftBody)).workflow);
      return c.body(null, 204);
    }),
  );
}
