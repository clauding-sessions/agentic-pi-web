// /api/workflows on the workflow engine (@pi2web/workflows). The service
// lives in Pi2Web's state folder (workflows.db, workflows/, the credential
// key); it starts with the server (`start`), or with the first request where
// nothing called `start` (tests), and stops in `close`: event streams first,
// then no new trigger, then the runs get a grace time.
// Agent profiles and the skill list come from other modules, handed over in
// src/modules.ts: modules do not import each other.
import { mkdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { TO_SERVER } from "@pi2web/bridge";
import { localFileScope } from "@pi2web/files";
import { publicListenerUrl, type DebugWorkflows, type P2wModule, type ServerContext } from "@pi2web/server";
import { SessionCatalog } from "@pi2web/session-files";
import { createWorkflowService, workflowHealthStatus, type WorkflowHost, type WorkflowService } from "@pi2web/workflows";
import { setAgentSessionDriver } from "@pi2web/workflows/agent/session";
import { WorkflowBuilder } from "@pi2web/workflows/builder/host";
import { MigrationError } from "@pi2web/workflows/db/index";
import { closeAllWorkflowEventStreams } from "@pi2web/workflows/engine/events";
import { z } from "zod";
import { adminRoutes } from "./controllers/admin-routes.ts";
import { builderRoutes } from "./controllers/builder-routes.ts";
import { credentialRoutes } from "./controllers/credential-routes.ts";
import { editorRoutes } from "./controllers/editor-routes.ts";
import { evaluationRoutes } from "./controllers/evaluation-routes.ts";
import { executionRoutes } from "./controllers/execution-routes.ts";
import { OAUTH2_PATHS, oauth2Routes } from "./controllers/oauth2-routes.ts";
import { projectRoutes } from "./controllers/project-routes.ts";
import { publicWorkflowRoutes } from "./controllers/public-routes.ts";
import { workflowRoutes } from "./controllers/workflow-routes.ts";
import { availableModels, createRpcAgentDriver } from "./services/agent-driver.ts";
import { ApiError } from "./services/api-error.ts";
import { BuilderSessions } from "./services/builder-sessions.ts";
import { CredentialActions } from "./services/credential-actions.ts";
import { editorOptions } from "./services/editor-options.ts";
import { EditorSupport } from "./services/editor-support.ts";
import { Evaluations } from "./services/evaluations.ts";
import { ExecutionActions } from "./services/execution-actions.ts";
import { createHost, remoteAgentHost, type AgentProfiles, type SkillList } from "./services/host.ts";
import { OAuth2SignIn } from "./services/oauth2-sign-in.ts";
import { discoverPlugins } from "./services/plugin-discovery.ts";
import { ProjectFolders } from "./services/project-folders.ts";
import { relayedDelete, sessionActions, type SessionHandover } from "./services/session-actions.ts";
import { WorkflowToolCalls } from "./services/tool-calls.ts";
import { WorkflowActions } from "./services/workflow-actions.ts";
import { WorkflowAdmin } from "./services/workflow-admin.ts";

export { ProfileRefusal, type AgentProfileDraft, type AgentProfileEntry, type AgentProfiles, type SkillList } from "./services/host.ts";

export interface WorkflowsModuleDeps {
  agentProfiles?(ctx: ServerContext): AgentProfiles;
  skills?(ctx: ServerContext): SkillList;
  /** The sessions module's handover: the Pi Session node, pruning, the CLI session trigger (T9.5). */
  sessions?(ctx: ServerContext): SessionHandover;
  /** Web push to the subscribed browsers (T10.1); resolves the devices reached. Without it a workflow notification reaches none. */
  notify?(ctx: ServerContext): NonNullable<WorkflowHost["notify"]>;
  /** Global plugin packages of Settings › Plugins: their installed folders (T9.5). */
  packages?(ctx: ServerContext): Promise<{ dir: string; source?: string }[]>;
  /** Registers `listener` for a change in Settings › Plugins: the plugins load again (T9.5/4). */
  onPackagesChanged?(ctx: ServerContext, listener: () => void): void;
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
  let restoreDriver: (() => void) | undefined;

  return {
    name: "workflows",
    publicApiPaths: ["/api/workflows/health"],
    // The provider's redirect back to the OAuth2 callback is a top-level navigation (no Origin).
    navigationPaths: OAUTH2_PATHS,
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
      const handover = deps.sessions?.(ctx);
      const notify = deps.notify?.(ctx);
      const host = {
        ...createHost({ scope, piAgentDir: ctx.config.piAgentDir, profiles }),
        publicBaseUrl: () => (ctx.publicAddress ? publicListenerUrl(ctx.publicAddress) : undefined),
        adminBaseUrl: () => publicListenerUrl({ host: ctx.config.host, port: ctx.config.port }),
        remote: remoteAgentHost(ctx),
        ...(notify ? { notify } : {}),
        discoverPlugins: async () => discoverPlugins(await deps.packages?.(ctx).catch((error: unknown) => {
          ctx.log.warn(`Workflows: plugin packages not listed: ${error instanceof Error ? error.message : String(error)}`);
          return [];
        }) ?? []),
        ...(handover
          ? {
            sessions: sessionActions(handover),
            deleteSessions: relayedDelete(handover),
            sessionFiles: { sessionsDir: handover.sessionsDir, isServerSession: (sessionId: string) => handover.isServerSession(sessionId) },
          }
          : {}),
      };
      const models = availableModels(ctx.processes);
      const options = editorOptions(ctx, scope);
      const skills = deps.skills?.(ctx);
      // One builder state per service (proposals and drafts in memory).
      const builders = new WeakMap<WorkflowService, WorkflowBuilder>();
      const builderOf = (current: WorkflowService) => {
        let builder = builders.get(current);
        if (!builder) builders.set(current, (builder = new WorkflowBuilder(current)));
        return builder;
      };
      // Agent nodes run as sessions of the server's own pi processes (T9.3).
      restoreDriver = setAgentSessionDriver(
        createRpcAgentDriver({
          ctx,
          models,
          service: () => service,
          ...(profiles?.planProfiles ? { profiles: profiles.planProfiles } : {}),
          isProjectTrusted: (cwd) => host.isProjectTrusted?.(cwd) === true,
          subagentsEnabled: () => host.subagentsEnabled?.() === true,
        }),
      );
      open = () => {
        if (service || failure || closing) return service;
        try {
          mkdirSync(ctx.config.stateDir, { recursive: true, mode: 0o700 });
          service = createWorkflowService({ agentDir: ctx.config.stateDir, host, loadPlugins: true });
          if (service.status !== "ready") ctx.log.warn(`Workflows: service status ${service.status}`);
        } catch (error) {
          failure = error instanceof MigrationError ? "migration_failed" : "error";
          ctx.log.error("Workflows could not start", error);
        }
        return service;
      };
      /** The workflow service; refused while it is unavailable. */
      const workflows = () => {
        const current = open?.();
        if (!current) throw new ApiError("manager_unavailable", "Workflows are not available");
        return current;
      };
      /** The health status: the service's, or why it could not start. */
      const status = () => {
        const current = open?.();
        return current ? workflowHealthStatus(current) : (failure ?? "error");
      };
      // The tools of workflow agents and builder sessions, over the bridge (T9.3).
      const toolCalls = new WorkflowToolCalls({ service: workflows, builder: builderOf, lists: { options, profiles, skills, models } });
      ctx.processes.onStart((proc) => {
        proc.bridge?.handle(TO_SERVER.workflowTools, () => toolCalls.config(proc));
        proc.bridge?.handle(TO_SERVER.workflowCall, (params) => toolCalls.call(proc, params));
        proc.bridge?.handle(TO_SERVER.workflowConfirm, (params) => toolCalls.confirm(proc, params));
        proc.bridge?.handle(TO_SERVER.workflowCancel, (params) => toolCalls.cancel(proc, params));
      });
      // A package installed, removed or switched in Settings › Plugins: an open service loads its plugins again.
      deps.onPackagesChanged?.(ctx, () => {
        service?.syncPlugins().catch((error: unknown) => ctx.log.warn(`Workflows: plugins not reloaded: ${error instanceof Error ? error.message : String(error)}`));
      });
      // The Debug panel's workflow line; it never starts the service.
      ctx.debug.add({ workflows: () => (service ? workflowDebug(service) : null) });
      const actions = new WorkflowActions(workflows, ctx);
      // Fixed paths first; the routes of one workflow (`/api/workflows/:id`) last.
      executionRoutes(app, new ExecutionActions(workflows));
      credentialRoutes(app, new CredentialActions(workflows));
      editorRoutes(app, new EditorSupport({ service: workflows, ctx, scope, options, profiles, skills }));
      builderRoutes(app, new BuilderSessions(workflows, builderOf, ctx), actions);
      adminRoutes(app, new WorkflowAdmin(workflows, status, scope));
      projectRoutes(app, new ProjectFolders(workflows, ctx));
      evaluationRoutes(app, new Evaluations(workflows));
      oauth2Routes(app, new OAuth2SignIn(workflows));
      workflowRoutes(app, actions);
    },
    // Webhooks, forms, chats and resumes: on the public listener only (W1, T9.4).
    publicRoutes(app, ctx) {
      publicWorkflowRoutes(app, () => open, (message, error) => ctx.log.error(message, error));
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
      })().finally(() => restoreDriver?.());
      return closing;
    },
  };
}

/** The workflow manager as the Debug panel shows it (Pi Web's workflowDebug). */
function workflowDebug(service: WorkflowService): DebugWorkflows {
  let dbSizeBytes: number;
  try {
    dbSizeBytes = statSync(join(service.agentDir, "workflows.db")).size;
  } catch {
    dbSizeBytes = 0;
  }
  const { triggers } = service;
  return {
    status: workflowHealthStatus(service),
    ...(triggers.lockOwnerPid !== undefined ? { lockOwnerPid: triggers.lockOwnerPid } : {}),
    running: service.manager.runningCount,
    queued: service.manager.queuedCount,
    waiting: service.executions.countByStatus().waiting,
    activeWorkflows: triggers.activeCount(),
    webhookRoutes: triggers.routeCount(),
    nextDue: triggers.nextDue(20).map(({ workflowId, nextDueAt }) => ({ workflowId, nextDueAt })),
    dbSizeBytes,
  };
}
