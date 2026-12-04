// "Build with pi" (10-builder.md, 08-api.md §7): the workflow's builder
// session, its open proposal, accept or reject, and the editor's unsaved draft
// the builder reads. The builder session is a session of its own (pi over
// RPC, as any chat): the server writes its file with the workflow-builder
// entry, so every start gives it the builder's tools and nothing else
// (session-relation.ts, builderLaunch).
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { rm } from "node:fs/promises";
import { BRIDGE_COMMAND } from "@pi2web/bridge";
import { readJson, type App, type SessionProcess } from "@pi2web/server";
import { WORKFLOW_BUILDER_META_TYPE } from "@pi2web/shared/workflow-session";
import { WorkflowError, type WorkflowFile, type WorkflowService } from "@pi2web/workflows";
import type { WorkflowBuilder } from "@pi2web/workflows/builder/host";
import { isWorkflowFile } from "@pi2web/workflows/schema";
import { piModelArgs } from "./agent-driver.ts";
import { checkedSessionFile, writeSessionFile } from "./agent-files.ts";
import { ApiError, handled, idParam, workflowBody, type RouteDeps } from "./http.ts";
import { BuilderMessageBody, DraftBody, ProposalActionBody } from "./schemas.ts";

const NO_STORE = { "Cache-Control": "no-store" };

export function builderRoutes(app: App, deps: RouteDeps, builderOf: (service: WorkflowService) => WorkflowBuilder): void {
  const { ctx } = deps;
  const processes = ctx.processes;

  const requireWorkflow = (service: WorkflowService, id: string): WorkflowFile => {
    const workflow = service.store.get(id);
    if (!workflow) throw new ApiError("not_found", "Workflow not found", 404);
    return workflow;
  };

  /** The remembered builder session, if its file is still pi's and still this session's. */
  const rememberedSession = async (builder: WorkflowBuilder, workflowId: string) => {
    const record = builder.sessionRecord(workflowId);
    if (!record) return undefined;
    const checked = await checkedSessionFile(ctx.config, record.sessionId, record.sessionPath);
    return checked ? { sessionId: record.sessionId, ...checked } : undefined;
  };

  /** A global workflow's builder works in ~/pi-cwd (10 §1); a project workflow in its project, while the scope allows it. */
  const builderCwd = async (service: WorkflowService, workflow: WorkflowFile): Promise<string> => {
    const location = service.store.scopeOf(workflow.id);
    const project = location?.scope === "project" ? location.projectCwd : undefined;
    if (project && (await service.assertCwdAllowed(project).then(() => true, () => false))) return project;
    const folder = join(ctx.config.home, "pi-cwd");
    await mkdir(folder, { recursive: true, mode: 0o700 });
    return folder;
  };

  const openBuilder = async (service: WorkflowService, workflow: WorkflowFile, args: string[]): Promise<{ proc: SessionProcess; created: boolean }> => {
    const builder = builderOf(service);
    const existing = await rememberedSession(builder, workflow.id);
    if (existing) {
      const live = processes.get(existing.sessionId);
      if (live && !live.closing) return { proc: live, created: false };
      return { proc: await processes.open({ sessionFile: existing.path, cwd: existing.cwd, sessionId: existing.sessionId, args }), created: false };
    }
    const sessionId = randomUUID();
    const cwd = await builderCwd(service, workflow);
    const sessionFile = await writeSessionFile(ctx.config, {
      sessionId,
      cwd,
      title: `Builder · ${workflow.name}`.slice(0, 200),
      meta: { customType: WORKFLOW_BUILDER_META_TYPE, data: { version: 1, workflowId: workflow.id, createdAt: new Date().toISOString() } },
    });
    let proc: SessionProcess;
    try {
      proc = await processes.open({ sessionFile, cwd, sessionId, args });
    } catch (error) {
      await rm(sessionFile, { force: true }).catch(() => undefined);
      throw error;
    }
    builder.setSessionRecord(workflow.id, { sessionId, sessionPath: sessionFile });
    return { proc, created: true };
  };

  app.get(
    "/api/workflows/:id/builder",
    handled(async (c) => {
      const id = idParam(c, "id", "Workflow not found");
      const service = deps.service();
      requireWorkflow(service, id);
      const session = await rememberedSession(builderOf(service), id);
      return c.json(session ? { sessionId: session.sessionId } : {}, 200, NO_STORE);
    }),
  );

  app.post(
    "/api/workflows/:id/builder",
    handled(async (c) => {
      const id = idParam(c, "id", "Workflow not found");
      const body = await readJson(c, BuilderMessageBody);
      if (body.message === `/${BRIDGE_COMMAND}` || body.message.startsWith(`/${BRIDGE_COMMAND} `)) throw new ApiError("invalid_request", "This command is Pi2Web's own.");
      const service = deps.service();
      const workflow = requireWorkflow(service, id);
      const args = body.provider && body.modelId ? piModelArgs({ provider: body.provider, modelId: body.modelId }, body.thinkingLevel) : [];
      const { proc, created } = await openBuilder(service, workflow, args);
      processes.lease(proc.sessionId);
      try {
        await proc.client.request({ type: "prompt", message: body.message, ...(proc.running ? { streamingBehavior: "followUp" } : {}) }, { timeoutMs: 30_000 });
      } catch {
        throw new ApiError("prompt_rejected", "pi did not take the message", 502);
      }
      return c.json({ sessionId: proc.sessionId, created }, created ? 201 : 200, NO_STORE);
    }),
  );

  app.get(
    "/api/workflows/:id/builder/proposal",
    handled((c) => {
      const id = idParam(c, "id", "Workflow not found");
      const service = deps.service();
      requireWorkflow(service, id);
      const proposal = builderOf(service).getProposal(id);
      return c.json(proposal
        ? { proposal: { id: proposal.id, summary: proposal.summary, workflow: proposal.workflow, diff: proposal.diff, issues: proposal.issues, baseVersionId: proposal.baseVersionId, createdAt: proposal.createdAt } }
        : {}, 200, NO_STORE);
    }),
  );

  app.post(
    "/api/workflows/:id/builder/proposal/:proposalId",
    handled(async (c) => {
      const id = idParam(c, "id", "Workflow not found");
      const proposalId = idParam(c, "proposalId", "The proposal is no longer open");
      const body = await readJson(c, ProposalActionBody);
      const service = deps.service();
      const builder = builderOf(service);
      if (body.action === "reject") {
        builder.rejectProposal(id, proposalId);
        return c.body(null, 204);
      }
      if (body.versionId === undefined) throw new ApiError("invalid_request", "versionId is required");
      const workflow = builder.acceptProposal(id, proposalId, body.versionId, body.nodeNames);
      service.executions.audit("builder_accepted", { workflowId: id, data: { proposalId, versionId: workflow.versionId, ...(body.nodeNames ? { nodes: body.nodeNames.length } : {}) } });
      await service.triggers.onSaved(workflow);
      return c.json(workflowBody(service, workflow, deps.ctx, c.req.raw));
    }),
  );

  app.put(
    "/api/workflows/:id/builder/draft",
    handled(async (c) => {
      const id = idParam(c, "id", "Workflow not found");
      const body = await readJson(c, DraftBody);
      const service = deps.service();
      requireWorkflow(service, id);
      const workflow = { ...body.workflow, id };
      if (!isWorkflowFile(workflow)) throw new WorkflowError("invalid_parameter", "The draft is not a workflow");
      builderOf(service).setDraft(id, workflow);
      return c.body(null, 204);
    }),
  );
}
