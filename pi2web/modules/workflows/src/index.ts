// /api/workflows on the workflow engine (@pi2web/workflows). The service
// lives in Pi2Web's state folder (workflows.db, workflows/, the credential
// key); it starts with the server (`start`), or with the first request where
// nothing called `start` (tests), and stops in `close`: event streams first,
// then no new trigger, then the runs get a grace time.
// Agent profiles and the skill list come from other modules, handed over in
// src/modules.ts: modules do not import each other.
import { mkdirSync } from "node:fs";
import { localFileScope } from "@pi2web/files";
import type { P2wModule, ServerContext } from "@pi2web/server";
import { SessionCatalog } from "@pi2web/session-files";
import { createWorkflowService, workflowHealthStatus, type WorkflowService } from "@pi2web/workflows";
import { MigrationError } from "@pi2web/workflows/db/index";
import { closeAllWorkflowEventStreams } from "@pi2web/workflows/engine/events";
import { z } from "zod";
import { adminRoutes } from "./admin-routes.ts";
import { credentialRoutes } from "./credential-routes.ts";
import { editorRoutes } from "./editor-routes.ts";
import { executionRoutes } from "./execution-routes.ts";
import { createHost, type AgentProfiles } from "./host.ts";
import { ApiError, type RouteDeps, type SkillList } from "./http.ts";
import { evaluationRoutes, projectRoutes } from "./project-routes.ts";
import { workflowRoutes } from "./workflow-routes.ts";

export { ProfileRefusal, type AgentProfileDraft, type AgentProfileEntry, type AgentProfiles } from "./host.ts";
export type { SkillList } from "./http.ts";

export interface WorkflowsModuleDeps {
  agentProfiles?(ctx: ServerContext): AgentProfiles;
  skills?(ctx: ServerContext): SkillList;
  /** Running executions get this long to finish when the server stops; then they are canceled. */
  shutdownGraceMs?: number;
}

const DEFAULT_GRACE_MS = 30_000;
const MIB = 1024 * 1024;

/** `P2W_WORKFLOW_SHUTDOWN_GRACE_MS`, milliseconds; anything else is the default. */
export function shutdownGraceFromEnv(env: NodeJS.ProcessEnv = process.env): number {
  const parsed = z.coerce.number().int().min(0).max(3_600_000).safeParse(env.P2W_WORKFLOW_SHUTDOWN_GRACE_MS);
  return env.P2W_WORKFLOW_SHUTDOWN_GRACE_MS && parsed.success ? parsed.data : DEFAULT_GRACE_MS;
}

export function createWorkflowsModule(deps: WorkflowsModuleDeps = {}): P2wModule {
  let open: (() => WorkflowService | undefined) | undefined;
  let service: WorkflowService | undefined;
  let failure: "migration_failed" | "error" | undefined;
  let closing: Promise<void> | undefined;

  return {
    name: "workflows",
    publicApiPaths: ["/api/workflows/health"],
    // First match wins: credentials and profiles are small, a dataset is bounded, a workflow can be large.
    bodyLimits: [
      { path: /^\/api\/workflows\/(credentials|agents)(\/|$)/, maxBytes: MIB },
      { path: /^\/api\/workflows\/[^/]+\/evaluations\/dataset$/, maxBytes: 4 * MIB },
      { path: /^\/api\/workflows(\/|$)/, maxBytes: 16 * MIB },
    ],
    routes(app, ctx) {
      const catalog = SessionCatalog.shared(ctx.config);
      const scope = localFileScope({
        stateDir: ctx.config.stateDir,
        sessions: () => catalog.list({ allowStale: true }),
        runningCwds: () => ctx.processes.sessions().map((p) => p.cwd),
      });
      const profiles = deps.agentProfiles?.(ctx);
      open = () => {
        if (service || failure || closing) return service;
        try {
          mkdirSync(ctx.config.stateDir, { recursive: true, mode: 0o700 });
          service = createWorkflowService({ agentDir: ctx.config.stateDir, host: createHost({ scope, piAgentDir: ctx.config.piAgentDir, profiles }), loadPlugins: true });
          if (service.status !== "ready") ctx.log.warn(`Workflows: service status ${service.status}`);
        } catch (error) {
          failure = error instanceof MigrationError ? "migration_failed" : "error";
          ctx.log.error("Workflows could not start", error);
        }
        return service;
      };
      const routeDeps: RouteDeps = {
        service: () => {
          const current = open?.();
          if (!current) throw new ApiError("manager_unavailable", "Workflows are not available", 503);
          return current;
        },
        status: () => {
          const current = open?.();
          return current ? workflowHealthStatus(current) : (failure ?? "error");
        },
        scope,
        ctx,
        profiles,
        skills: deps.skills?.(ctx),
      };
      // Fixed paths first; the routes of one workflow (`/api/workflows/:id`) last.
      executionRoutes(app, routeDeps);
      credentialRoutes(app, routeDeps);
      editorRoutes(app, routeDeps);
      adminRoutes(app, routeDeps);
      projectRoutes(app, routeDeps);
      evaluationRoutes(app, routeDeps);
      workflowRoutes(app, routeDeps);
    },
    start() {
      open?.();
      return Promise.resolve();
    },
    close() {
      closing ??= (async () => {
        closeAllWorkflowEventStreams();
        const current = service;
        if (!current) return;
        // The trigger manager finishes taking the lock first, so it can let go of it.
        await current.started;
        // No new trigger starts; webhooks answer 503 meanwhile (12 §8.4).
        current.triggers.drain();
        await current.manager.shutdown(deps.shutdownGraceMs ?? DEFAULT_GRACE_MS);
        await current.close();
      })();
      return closing;
    },
  };
}
