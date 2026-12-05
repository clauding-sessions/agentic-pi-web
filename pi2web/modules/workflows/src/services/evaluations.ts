// A workflow's evaluations (P6): its dataset, the runs over it, cancel.
import type { WorkflowService } from "@pi2web/workflows";
import { ApiError } from "./api-error.ts";

const NO_RUN = "No such evaluation run";

export class Evaluations {
  readonly #service: () => WorkflowService;

  /** `service` throws while the workflow service is unavailable. */
  constructor(service: () => WorkflowService) {
    this.#service = service;
  }

  runs(workflowId: string) {
    const service = this.#service();
    service.store.require(workflowId);
    return service.evaluations.runs(workflowId);
  }

  /** Starts a run over the dataset; its id. */
  start(workflowId: string): string {
    return this.#service().evaluate(workflowId);
  }

  dataset(workflowId: string) {
    const service = this.#service();
    service.store.require(workflowId);
    return service.evaluations.dataset(workflowId);
  }

  saveDataset(workflowId: string, rows: unknown) {
    const service = this.#service();
    service.store.require(workflowId);
    const saved = service.evaluations.saveDataset(workflowId, rows);
    service.executions.audit("evaluation_dataset_saved", { workflowId, data: { rows: saved.rows.length } });
    return saved;
  }

  /** The run, if it belongs to the workflow. */
  run(workflowId: string, runId: string) {
    const run = this.#service().evaluations.run(runId);
    if (!run || run.workflowId !== workflowId) throw new ApiError("not_found", NO_RUN);
    return run;
  }

  deleteRun(workflowId: string, runId: string): void {
    const run = this.run(workflowId, runId);
    if (run.status === "running") throw new ApiError("evaluation_running", "Stop the run before deleting it");
    this.#service().evaluations.deleteRun(run.id);
  }

  cancel(workflowId: string, runId: string): boolean {
    return this.#service().cancelEvaluation(this.run(workflowId, runId).id);
  }
}
