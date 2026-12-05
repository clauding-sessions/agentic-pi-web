// A workflow's evaluations (P6):
//   GET  /api/workflows/:id/evaluations                     runs | POST start → 202 { runId }
//   GET  /api/workflows/:id/evaluations/dataset             | PUT { rows }
//   GET  /api/workflows/:id/evaluations/runs/:runId         | DELETE
//   POST /api/workflows/:id/evaluations/runs/:runId/cancel
import { readJson, type App } from "@pi2web/server";
import { DatasetBody } from "../models/schemas.ts";
import type { Evaluations } from "../services/evaluations.ts";
import { handled, idParam, type Ctx } from "./http.ts";

const NO_RUN = "No such evaluation run";

export function evaluationRoutes(app: App, evaluations: Evaluations): void {
  const workflowId = (c: Ctx) => idParam(c, "id", "Workflow not found");
  const run = (c: Ctx) => [idParam(c, "id", NO_RUN), idParam(c, "runId", NO_RUN)] as const;

  app.get(
    "/api/workflows/:id/evaluations",
    handled((c) => c.json({ runs: evaluations.runs(workflowId(c)) })),
  );

  app.post(
    "/api/workflows/:id/evaluations",
    handled((c) => c.json({ runId: evaluations.start(workflowId(c)) }, 202)),
  );

  app.get(
    "/api/workflows/:id/evaluations/dataset",
    handled((c) => c.json(evaluations.dataset(workflowId(c)))),
  );

  app.put(
    "/api/workflows/:id/evaluations/dataset",
    handled(async (c) => {
      const id = workflowId(c);
      return c.json(evaluations.saveDataset(id, (await readJson(c, DatasetBody)).rows));
    }),
  );

  app.get(
    "/api/workflows/:id/evaluations/runs/:runId",
    handled((c) => c.json({ run: evaluations.run(...run(c)) })),
  );

  app.delete(
    "/api/workflows/:id/evaluations/runs/:runId",
    handled((c) => {
      evaluations.deleteRun(...run(c));
      return c.body(null, 204);
    }),
  );

  app.post(
    "/api/workflows/:id/evaluations/runs/:runId/cancel",
    handled((c) => c.json({ canceled: evaluations.cancel(...run(c)) })),
  );
}
