// Project folders whose .pi/workflows the list reads (01 §1, 12 §4): added
// (and trusted, if the user says so) or forgotten; the files stay.
import { realpath } from "node:fs/promises";
import { resolve } from "node:path";
import { isWithin } from "@pi2web/files";
import { TrustStore, TrustUnreadableError, canonical } from "@pi2web/pi-config";
import type { ServerContext } from "@pi2web/server";
import type { WorkflowService } from "@pi2web/workflows";
import { ApiError } from "./api-error.ts";
import { allowedProject } from "./host.ts";

export class ProjectFolders {
  readonly #service: () => WorkflowService;
  readonly #ctx: ServerContext;
  readonly #trust: TrustStore;

  /** `service` throws while the workflow service is unavailable. */
  constructor(service: () => WorkflowService, ctx: ServerContext) {
    this.#service = service;
    this.#ctx = ctx;
    this.#trust = new TrustStore(ctx.config.piAgentDir);
  }

  /** The project folders, each with its trust and how many workflows it holds. */
  list() {
    const service = this.#service();
    service.store.syncIndex();
    const counts = new Map<string, number>();
    for (const row of service.store.list({ scope: "project" })) if (row.projectCwd) counts.set(row.projectCwd, (counts.get(row.projectCwd) ?? 0) + 1);
    return service.store.projects().map((project) => ({ ...project, workflows: counts.get(project.cwd) ?? 0 }));
  }

  async add(cwd: string, trust: boolean) {
    const service = this.#service();
    if (trust) await this.#trustFolder(cwd);
    service.store.addProject(await allowedProject(service, cwd));
    service.triggers.watchFiles();
    return this.list();
  }

  /** The list stops reading the folder; its active workflows must be switched off first. */
  forget(cwd: string) {
    const service = this.#service();
    const active = service.store.list({ scope: "project", projectCwd: cwd, active: true });
    if (active.length) throw new ApiError("invalid_request", `Deactivate the project's active workflows first (${active.map((row) => row.name).join(", ")})`);
    service.store.removeProject(cwd);
    service.triggers.watchFiles();
    return this.list();
  }

  /**
   * The user trusts the folder from the Workflows page. A project workflow
   * needs an explicit decision, also in a folder pi would not ask about, so it
   * goes to pi's own trust.json. A folder whose resources need trust restarts
   * its pi processes, never in the middle of a run (as /api/project-trust).
   */
  async #trustFolder(cwd: string): Promise<void> {
    const path = resolve(cwd.trim());
    await this.#service().assertCwdAllowed(path);
    const { processes, config } = this.#ctx;
    try {
      const status = await this.#trust.status(path, config.home);
      if (status.decision === true) return;
      if (!status.requiresTrust) {
        await this.#trust.trust(path);
        return;
      }
      const folder = canonical(path);
      const affected = [];
      for (const proc of processes.sessions()) {
        if (isWithin(await realpath(proc.cwd).catch(() => proc.cwd), folder)) affected.push(proc);
      }
      if (affected.some((proc) => proc.busy)) throw new ApiError("folder_busy", "Wait for the active session in this folder to finish before trusting it");
      await this.#trust.trust(path);
      await Promise.all(affected.map((proc) => processes.close(proc.sessionId)));
    } catch (error) {
      if (error instanceof TrustUnreadableError) throw new ApiError("trust_unreadable", "pi's trust file cannot be read");
      throw error;
    }
  }
}
