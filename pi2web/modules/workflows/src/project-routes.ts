// Project folders whose .pi/workflows the list reads (01 §1, 12 §4) and a
// workflow's evaluations: dataset, runs, cancel (P6).
import { realpath } from "node:fs/promises";
import { resolve } from "node:path";
import { isWithin } from "@pi2web/files";
import { TrustStore, TrustUnreadableError, canonical } from "@pi2web/pi-config";
import { readJson, type App } from "@pi2web/server";
import { allowedProject } from "./host.ts";
import { ApiError, handled, idParam, type RouteDeps } from "./http.ts";
import { DatasetBody, ForgetProjectBody, ProjectBody } from "./schemas.ts";

function projectList(deps: RouteDeps) {
  const service = deps.service();
  service.store.syncIndex();
  const counts = new Map<string, number>();
  for (const row of service.store.list({ scope: "project" })) if (row.projectCwd) counts.set(row.projectCwd, (counts.get(row.projectCwd) ?? 0) + 1);
  return service.store.projects().map((project) => ({ ...project, workflows: counts.get(project.cwd) ?? 0 }));
}

/**
 * The user trusts the folder from the Workflows page. A project workflow
 * needs an explicit decision, also in a folder pi would not ask about, so it
 * goes to pi's own trust.json. A folder whose resources need trust restarts
 * its pi processes, never in the middle of a run (as /api/project-trust).
 */
async function trustFolder(deps: RouteDeps, trust: TrustStore, cwd: string): Promise<void> {
  const path = resolve(cwd.trim());
  await deps.service().assertCwdAllowed(path);
  const { ctx } = deps;
  try {
    const status = await trust.status(path, ctx.config.home);
    if (status.decision === true) return;
    if (!status.requiresTrust) {
      await trust.trust(path);
      return;
    }
    const folder = canonical(path);
    const affected = [];
    for (const proc of ctx.processes.sessions()) {
      if (isWithin(await realpath(proc.cwd).catch(() => proc.cwd), folder)) affected.push(proc);
    }
    if (affected.some((proc) => proc.busy)) throw new ApiError("invalid_request", "Wait for the active session in this folder to finish before trusting it", 409);
    await trust.trust(path);
    await Promise.all(affected.map((proc) => ctx.processes.close(proc.sessionId)));
  } catch (error) {
    if (error instanceof TrustUnreadableError) throw new ApiError("trust_unreadable", "pi's trust file cannot be read", 409);
    throw error;
  }
}

export function projectRoutes(app: App, deps: RouteDeps): void {
  const trust = new TrustStore(deps.ctx.config.piAgentDir);

  app.get(
    "/api/workflows/projects",
    handled((c) => c.json({ projects: projectList(deps) })),
  );

  app.post(
    "/api/workflows/projects",
    handled(async (c) => {
      const body = await readJson(c, ProjectBody);
      const service = deps.service();
      if (body.trust === true) await trustFolder(deps, trust, body.cwd);
      service.store.addProject(await allowedProject(service, body.cwd));
      service.triggers.watchFiles();
      return c.json({ projects: projectList(deps) });
    }),
  );

  app.delete(
    "/api/workflows/projects",
    handled(async (c) => {
      const { cwd } = await readJson(c, ForgetProjectBody);
      const service = deps.service();
      const active = service.store.list({ scope: "project", projectCwd: cwd, active: true });
      if (active.length) throw new ApiError("invalid_request", `Deactivate the project's active workflows first (${active.map((row) => row.name).join(", ")})`);
      // The files stay; the list only stops reading the folder.
      service.store.removeProject(cwd);
      service.triggers.watchFiles();
      return c.json({ projects: projectList(deps) });
    }),
  );
}

export function evaluationRoutes(app: App, deps: RouteDeps): void {
  const NO_RUN = "No such evaluation run";

  /** The run, if it belongs to the workflow in the path. */
  const runOf = (workflowId: string, runId: string) => {
    const run = deps.service().evaluations.run(runId);
    if (!run || run.workflowId !== workflowId) throw new ApiError("not_found", NO_RUN, 404);
    return run;
  };

  app.get(
    "/api/workflows/:id/evaluations",
    handled((c) => {
      const id = idParam(c, "id", "Workflow not found");
      const service = deps.service();
      service.store.require(id);
      return c.json({ runs: service.evaluations.runs(id) });
    }),
  );

  app.post(
    "/api/workflows/:id/evaluations",
    handled((c) => c.json({ runId: deps.service().evaluate(idParam(c, "id", "Workflow not found")) }, 202)),
  );

  app.get(
    "/api/workflows/:id/evaluations/dataset",
    handled((c) => {
      const id = idParam(c, "id", "Workflow not found");
      const service = deps.service();
      service.store.require(id);
      return c.json(service.evaluations.dataset(id));
    }),
  );

  app.put(
    "/api/workflows/:id/evaluations/dataset",
    handled(async (c) => {
      const id = idParam(c, "id", "Workflow not found");
      const body = await readJson(c, DatasetBody);
      const service = deps.service();
      service.store.require(id);
      const saved = service.evaluations.saveDataset(id, body.rows);
      service.executions.audit("evaluation_dataset_saved", { workflowId: id, data: { rows: saved.rows.length } });
      return c.json(saved);
    }),
  );

  app.get(
    "/api/workflows/:id/evaluations/runs/:runId",
    handled((c) => c.json({ run: runOf(idParam(c, "id", NO_RUN), idParam(c, "runId", NO_RUN)) })),
  );

  app.delete(
    "/api/workflows/:id/evaluations/runs/:runId",
    handled((c) => {
      const run = runOf(idParam(c, "id", NO_RUN), idParam(c, "runId", NO_RUN));
      if (run.status === "running") throw new ApiError("invalid_request", "Stop the run before deleting it", 409);
      deps.service().evaluations.deleteRun(run.id);
      return c.body(null, 204);
    }),
  );

  app.post(
    "/api/workflows/:id/evaluations/runs/:runId/cancel",
    handled((c) => {
      const run = runOf(idParam(c, "id", NO_RUN), idParam(c, "runId", NO_RUN));
      return c.json({ canceled: deps.service().cancelEvaluation(run.id) });
    }),
  );
}
