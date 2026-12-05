// "Build with pi" (10-builder.md, 08-api.md §7): the workflow's builder
// session, its open proposal, accept or reject, and the editor's unsaved draft
// the builder reads. The builder session is a session of its own (pi over
// RPC, as any chat): the server writes its file with the workflow-builder
// entry, so every start gives it the builder's tools and nothing else
// (session-relation.ts, builderLaunch).
import { randomUUID } from "node:crypto";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { BRIDGE_COMMAND } from "@pi2web/bridge";
import type { ServerContext, SessionProcess } from "@pi2web/server";
import { WORKFLOW_BUILDER_META_TYPE } from "@pi2web/shared/workflow-session";
import { WorkflowError, type WorkflowFile, type WorkflowService } from "@pi2web/workflows";
import type { WorkflowBuilder } from "@pi2web/workflows/builder/host";
import { isWorkflowFile } from "@pi2web/workflows/schema";
import type { z } from "zod";
import type { BuilderMessageBody } from "../models/schemas.ts";
import { piModelArgs } from "./agent-driver.ts";
import { checkedSessionFile, writeSessionFile } from "./agent-files.ts";
import { ApiError } from "./api-error.ts";

export class BuilderSessions {
  readonly #service: () => WorkflowService;
  readonly #builderOf: (service: WorkflowService) => WorkflowBuilder;
  readonly #ctx: ServerContext;

  constructor(service: () => WorkflowService, builderOf: (service: WorkflowService) => WorkflowBuilder, ctx: ServerContext) {
    this.#service = service;
    this.#builderOf = builderOf;
    this.#ctx = ctx;
  }

  /** The builder session the workflow has, if its file is still there. */
  async sessionOf(workflowId: string): Promise<string | undefined> {
    const service = this.#service();
    this.#requireWorkflow(service, workflowId);
    return (await this.#rememberedSession(this.#builderOf(service), workflowId))?.sessionId;
  }

  /** Sends the message to the builder session, opening or creating it; a running turn takes it as a follow-up. */
  async send(workflowId: string, body: z.infer<typeof BuilderMessageBody>): Promise<{ sessionId: string; created: boolean }> {
    if (body.message === `/${BRIDGE_COMMAND}` || body.message.startsWith(`/${BRIDGE_COMMAND} `)) throw new ApiError("invalid_request", "This command is Pi2Web's own.");
    const service = this.#service();
    const workflow = this.#requireWorkflow(service, workflowId);
    const args = body.provider && body.modelId ? piModelArgs({ provider: body.provider, modelId: body.modelId }, body.thinkingLevel) : [];
    const { proc, created } = await this.#open(service, workflow, args);
    this.#ctx.processes.lease(proc.sessionId);
    try {
      await proc.client.request({ type: "prompt", message: body.message, ...(proc.running ? { streamingBehavior: "followUp" } : {}) }, { timeoutMs: 30_000 });
    } catch {
      throw new ApiError("prompt_rejected", "pi did not take the message");
    }
    return { sessionId: proc.sessionId, created };
  }

  /** The open proposal, without the builder's own bookkeeping. */
  proposal(workflowId: string) {
    const service = this.#service();
    this.#requireWorkflow(service, workflowId);
    const proposal = this.#builderOf(service).getProposal(workflowId);
    if (!proposal) return undefined;
    return { id: proposal.id, summary: proposal.summary, workflow: proposal.workflow, diff: proposal.diff, issues: proposal.issues, baseVersionId: proposal.baseVersionId, createdAt: proposal.createdAt };
  }

  reject(workflowId: string, proposalId: string): void {
    this.#builderOf(this.#service()).rejectProposal(workflowId, proposalId);
  }

  /** Saves the proposal (or only the named nodes of it) if `versionId` is still the saved one. */
  async accept(workflowId: string, proposalId: string, versionId: string | undefined, nodeNames: string[] | undefined): Promise<WorkflowFile> {
    if (versionId === undefined) throw new ApiError("invalid_request", "versionId is required");
    const service = this.#service();
    const workflow = this.#builderOf(service).acceptProposal(workflowId, proposalId, versionId, nodeNames);
    service.executions.audit("builder_accepted", { workflowId, data: { proposalId, versionId: workflow.versionId, ...(nodeNames ? { nodes: nodeNames.length } : {}) } });
    await service.triggers.onSaved(workflow);
    return workflow;
  }

  /** The editor's unsaved state, which the builder reads in place of the saved workflow. */
  setDraft(workflowId: string, draft: Record<string, unknown>): void {
    const service = this.#service();
    this.#requireWorkflow(service, workflowId);
    const workflow = { ...draft, id: workflowId };
    if (!isWorkflowFile(workflow)) throw new WorkflowError("invalid_parameter", "The draft is not a workflow");
    this.#builderOf(service).setDraft(workflowId, workflow);
  }

  #requireWorkflow(service: WorkflowService, id: string): WorkflowFile {
    const workflow = service.store.get(id);
    if (!workflow) throw new ApiError("not_found", "Workflow not found");
    return workflow;
  }

  /** The remembered builder session, if its file is still pi's and still this session's. */
  async #rememberedSession(builder: WorkflowBuilder, workflowId: string) {
    const record = builder.sessionRecord(workflowId);
    if (!record) return undefined;
    const checked = await checkedSessionFile(this.#ctx.config, record.sessionId, record.sessionPath);
    return checked ? { sessionId: record.sessionId, ...checked } : undefined;
  }

  /** A global workflow's builder works in ~/pi-cwd (10 §1); a project workflow in its project, while the scope allows it. */
  async #builderCwd(service: WorkflowService, workflow: WorkflowFile): Promise<string> {
    const location = service.store.scopeOf(workflow.id);
    const project = location?.scope === "project" ? location.projectCwd : undefined;
    if (project && (await service.assertCwdAllowed(project).then(() => true, () => false))) return project;
    const folder = join(this.#ctx.config.home, "pi-cwd");
    await mkdir(folder, { recursive: true, mode: 0o700 });
    return folder;
  }

  async #open(service: WorkflowService, workflow: WorkflowFile, args: string[]): Promise<{ proc: SessionProcess; created: boolean }> {
    const builder = this.#builderOf(service);
    const existing = await this.#rememberedSession(builder, workflow.id);
    if (existing) {
      const live = this.#ctx.processes.get(existing.sessionId);
      if (live && !live.closing) return { proc: live, created: false };
      return { proc: await this.#ctx.processes.open({ sessionFile: existing.path, cwd: existing.cwd, sessionId: existing.sessionId, args }), created: false };
    }
    const sessionId = randomUUID();
    const cwd = await this.#builderCwd(service, workflow);
    const sessionFile = await writeSessionFile(this.#ctx.config, {
      sessionId,
      cwd,
      title: `Builder · ${workflow.name}`.slice(0, 200),
      meta: { customType: WORKFLOW_BUILDER_META_TYPE, data: { version: 1, workflowId: workflow.id, createdAt: new Date().toISOString() } },
    });
    let proc: SessionProcess;
    try {
      proc = await this.#ctx.processes.open({ sessionFile, cwd, sessionId, args });
    } catch (error) {
      await rm(sessionFile, { force: true }).catch(() => undefined);
      throw error;
    }
    builder.setSessionRecord(workflow.id, { sessionId, sessionPath: sessionFile });
    return { proc, created: true };
  }
}
