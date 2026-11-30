// [agentic-fork] The builder's server side (10-builder.md): its session per workflow, the editor's
// draft, the open proposal, and what the builder tools answer. Proposals and drafts live in
// memory (one per workflow; gone after a restart, the agent proposes again).

import { existsSync, mkdirSync, rmSync } from "fs";
import { homedir } from "os";
import { join } from "path";
import { publishExecutionEvent } from "../engine/events";
import { WorkflowError } from "../errors";
import type { WorkflowService } from "../service";
import { WorkflowStoreError } from "../store";
import type { Issue, Item, WorkflowFile, WorkflowNode } from "../types";
import { hasErrors } from "../validate";
import { applyJsonPatch, type PatchOperation } from "./json-patch";
import { WORKFLOW_BUILDER_META_TYPE, type WorkflowBuilderMetadata } from "./meta";
import { applySelectedChanges, diffIsEmpty, diffWorkflows, normalizeProposal, type WorkflowDiff } from "./proposal";

export const RESULT_MAX_BYTES = 64 * 1024;
const PIN_DATA_MAX_BYTES = 8 * 1024;
const TEST_RUN_TIMEOUT_MS = 10 * 60_000;

export interface Proposal {
  id: string;
  workflowId: string;
  summary: string;
  workflow: WorkflowFile;
  diff: WorkflowDiff;
  issues: Issue[];
  /** versionId of the workflow the proposal was made against. */
  baseVersionId: string;
  createdAt: string;
}

export type ProposalOutcome = "accepted" | "partially_accepted" | "rejected";

interface BuilderState {
  proposals: Map<string, Proposal>;
  drafts: Map<string, WorkflowFile>;
  outcomes: Map<string, ProposalOutcome>;
}

const STATE_KEY = Symbol.for("pi-web.workflowBuilderState");
const SERVICE_KEY = Symbol.for("pi-web.workflowBuilderService");

function state(): BuilderState {
  const scope = globalThis as Record<symbol, BuilderState | undefined>;
  return (scope[STATE_KEY] ??= { proposals: new Map(), drafts: new Map(), outcomes: new Map() });
}

/** The service whose workflows the builder tools see (registered by createWorkflowService). */
export function registerBuilderService(service: WorkflowService | undefined): void {
  (globalThis as Record<symbol, WorkflowService | undefined>)[SERVICE_KEY] = service;
}

export async function builderService(): Promise<WorkflowService> {
  const registered = (globalThis as Record<symbol, WorkflowService | undefined>)[SERVICE_KEY];
  if (registered) return registered;
  const { getWorkflowService } = await import("../service");
  return getWorkflowService();
}

function requireWorkflow(service: WorkflowService, workflowId: string): WorkflowFile {
  const workflow = service.store.get(workflowId);
  if (!workflow) throw new WorkflowError("not_found", `Workflow "${workflowId}" does not exist`);
  return workflow;
}

// ---- draft and proposal -------------------------------------------------------------------

export function setDraft(workflowId: string, workflow: WorkflowFile): void {
  state().drafts.set(workflowId, structuredClone({ ...workflow, id: workflowId }));
}

/** The editor's state: its unsaved draft, else the saved workflow. */
export function currentWorkflow(service: WorkflowService, workflowId: string): WorkflowFile {
  const saved = requireWorkflow(service, workflowId);
  const draft = state().drafts.get(workflowId);
  return draft ? { ...draft, versionId: saved.versionId, active: saved.active } : saved;
}

export function getProposal(workflowId: string): Proposal | undefined {
  return state().proposals.get(workflowId);
}

function dropProposal(workflowId: string, outcome?: ProposalOutcome): void {
  const had = state().proposals.delete(workflowId);
  if (outcome) state().outcomes.set(workflowId, outcome);
  if (had) publishExecutionEvent({ type: "builder_proposal", workflowId, proposalId: null });
}

function nodeBox(node: WorkflowNode): { width: number; height: number } {
  if (node.type === "pi.agent") return { width: 400, height: 100 };
  if (node.type.startsWith("pi.") && ["pi.model", "pi.subagent", "pi.skills", "pi.mcp", "pi.tools", "pi.workflowTool", "pi.memory", "pi.outputParser"].includes(node.type)) {
    return { width: 80, height: 80 };
  }
  return { width: 100, height: 100 };
}

export interface ProposeInput {
  summary?: string;
  workflow?: unknown;
  patch?: PatchOperation[];
}

/** 10 §2 `workflow_propose`: apply, normalise, validate, keep as the workflow's one proposal. */
export async function propose(workflowId: string, input: ProposeInput): Promise<Proposal> {
  const service = await builderService();
  const base = currentWorkflow(service, workflowId);
  if (input.workflow === undefined && input.patch === undefined) throw new WorkflowError("invalid_parameter", "Send a workflow or a patch");
  const candidate = input.workflow !== undefined ? input.workflow : applyJsonPatch(base, input.patch ?? []);
  const workflow = normalizeProposal(base, candidate, {
    defaultVersion: (type) => service.registry.get(type)?.definition.defaultVersion,
    boxOf: nodeBox,
  });
  const issues = service.validate(workflow);
  const proposal: Proposal = {
    id: `p${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`,
    workflowId,
    summary: typeof input.summary === "string" ? input.summary.trim().slice(0, 2000) : "",
    workflow,
    diff: diffWorkflows(base, workflow),
    issues,
    baseVersionId: base.versionId,
    createdAt: new Date().toISOString(),
  };
  state().proposals.set(workflowId, proposal);
  state().outcomes.delete(workflowId);
  publishExecutionEvent({ type: "builder_proposal", workflowId, proposalId: proposal.id });
  return proposal;
}

export function rejectProposal(workflowId: string, proposalId: string): void {
  const proposal = getProposal(workflowId);
  if (!proposal || proposal.id !== proposalId) throw new WorkflowError("not_found", "The proposal is no longer open");
  dropProposal(workflowId, "rejected");
}

/**
 * Accept all of the proposal or the chosen nodes (10 §4) and save with source `builder`. The
 * caller's `versionId` must be the saved one: a changed workflow is a conflict.
 */
export async function acceptProposal(workflowId: string, proposalId: string, versionId: string, nodeNames?: readonly string[]): Promise<WorkflowFile> {
  const service = await builderService();
  const proposal = getProposal(workflowId);
  if (!proposal || proposal.id !== proposalId) throw new WorkflowError("not_found", "The proposal is no longer open");
  const saved = requireWorkflow(service, workflowId);
  if (saved.versionId !== versionId) {
    throw new WorkflowStoreError("version_conflict", "The workflow was changed in the meantime", 409, { workflow: saved });
  }
  const base = currentWorkflow(service, workflowId);
  const partial = nodeNames !== undefined;
  const next = partial ? applySelectedChanges(base, proposal.workflow, proposal.diff, nodeNames) : proposal.workflow;
  const result = service.store.save({
    ...next,
    id: workflowId,
    versionId: saved.versionId,
    active: saved.active,
    meta: { ...next.meta, builtWith: "pi", ...(builderSessionRecord(service, workflowId) ? { builderSessionId: builderSessionRecord(service, workflowId)!.sessionId } : {}) },
  }, saved.versionId, "builder");
  state().drafts.delete(workflowId);
  dropProposal(workflowId, partial ? "partially_accepted" : "accepted");
  return result;
}

// ---- what the tools answer ----------------------------------------------------------------

export function truncateResult(value: unknown): string {
  const text = typeof value === "string" ? value : JSON.stringify(value, null, 2);
  if (Buffer.byteLength(text, "utf8") <= RESULT_MAX_BYTES) return text;
  return `${Buffer.from(text, "utf8").subarray(0, RESULT_MAX_BYTES).toString("utf8")}\n… (cut at ${RESULT_MAX_BYTES / 1024} KB)`;
}

/** `workflow_get`: the editor's state without large pin data, and what became of the last proposal. */
export async function workflowForBuilder(workflowId: string): Promise<Record<string, unknown>> {
  const service = await builderService();
  const workflow = currentWorkflow(service, workflowId);
  const pinData: Record<string, unknown> = {};
  for (const [name, items] of Object.entries(workflow.pinData ?? {})) {
    const size = Buffer.byteLength(JSON.stringify(items), "utf8");
    pinData[name] = size <= PIN_DATA_MAX_BYTES ? items : `(${items.length} pinned items, ${Math.round(size / 1024)} KB, left out)`;
  }
  const rest: Partial<WorkflowFile> = { ...workflow };
  delete rest.staticData;
  const outcome = state().outcomes.get(workflowId);
  const open = getProposal(workflowId);
  return {
    workflow: { ...rest, pinData },
    issues: service.validate(workflow),
    ...(outcome ? { lastProposal: outcome } : {}),
    ...(open ? { openProposal: { id: open.id, summary: open.summary } } : {}),
  };
}

export async function nodeTypesList(category?: string): Promise<unknown[]> {
  const service = await builderService();
  return service.registry.describe()
    .filter((type) => !category || type.group.includes(category as never))
    .map((type) => ({
      type: type.type,
      displayName: type.displayName,
      description: type.description,
      group: type.group,
      inputs: type.inputs.map((port) => port.type),
      outputs: type.outputs.map((port) => port.type),
      ...(type.outputNames.length > 1 ? { outputNames: type.outputNames } : {}),
      ...(type.sideEffects ? { sideEffects: true } : {}),
    }));
}

export async function nodeTypeGet(type: string): Promise<unknown> {
  const service = await builderService();
  const found = service.registry.describe().find((entry) => entry.type === type || entry.aliases.includes(type));
  if (!found) throw new WorkflowError("unknown_node_type", `Unknown node type "${type}"; see node_types_list`);
  return found;
}

export async function agentProfilesList(cwd?: string): Promise<unknown[]> {
  const { listSubagentProfiles } = await import("../../subagents");
  return listSubagentProfiles(cwd || homedir()).filter((profile) => profile.enabled).map((profile) => ({
    name: profile.name,
    displayName: profile.displayName,
    description: profile.description,
    scope: profile.scope,
    ...(profile.model ? { model: profile.model } : {}),
    ...(profile.thinking ? { thinking: profile.thinking } : {}),
    ...(profile.skills ? { skills: profile.skills } : {}),
    mcp: profile.mcp === "on",
    tools: profile.tools,
  }));
}

export async function modelsList(): Promise<unknown[]> {
  const { getModelRuntimeWithExtensions } = await import("../../model-runtime");
  const runtime = await getModelRuntimeWithExtensions();
  const models = await runtime.getAvailable();
  return models.map((model) => ({
    model: `${model.provider}/${model.id}`,
    name: model.name,
    reasoning: Boolean(model.reasoning),
    ...(model.cost ? { costPerMillionTokens: { input: model.cost.input, output: model.cost.output } } : {}),
    ...(model.contextWindow ? { contextWindow: model.contextWindow } : {}),
  }));
}

export async function skillsList(cwd?: string): Promise<unknown[]> {
  const { loadSkillsWithInstallInfo } = await import("../../skills-service");
  const skills = await loadSkillsWithInstallInfo(cwd || homedir()).then((result) => result.skills).catch(() => []);
  return skills.map((skill) => ({ name: skill.name, ...(skill.description ? { description: skill.description } : {}) }));
}

export async function mcpServersList(cwd?: string): Promise<unknown[]> {
  const { readMcpServerNames } = await import("../editor-helpers");
  return readMcpServerNames(cwd).map((name) => ({ name }));
}

export async function projectsList(): Promise<unknown[]> {
  const { projectOptions } = await import("../editor-helpers");
  return (await projectOptions()).map((option) => ({ name: option.name, path: option.value }));
}

export async function workflowsList(): Promise<unknown[]> {
  const service = await builderService();
  return service.store.list().map((row) => ({
    id: row.id,
    name: row.name,
    active: row.active,
    triggers: row.triggerTypes,
    callable: row.triggerTypes.includes("pi.executeWorkflowTrigger"),
  }));
}

/** Names and types only: the builder never sees a credential's values (10 §2). */
export async function credentialsList(): Promise<unknown[]> {
  const service = await builderService();
  return service.credentials.list().map((credential) => ({ id: credential.id, name: credential.name, type: credential.type }));
}

export async function validateForBuilder(workflowId: string, candidate: unknown): Promise<Issue[]> {
  const service = await builderService();
  const base = currentWorkflow(service, workflowId);
  const workflow = normalizeProposal(base, candidate, { defaultVersion: (type) => service.registry.get(type)?.definition.defaultVersion, boxOf: nodeBox });
  return service.validate(workflow);
}

export function proposalReply(proposal: Proposal): Record<string, unknown> {
  return {
    proposalId: proposal.id,
    issues: proposal.issues,
    ...(hasErrors(proposal.issues) ? { note: "The proposal has errors; it is shown to the person in red. Fix them with a new proposal." } : {}),
    changes: {
      added: proposal.diff.added,
      changed: proposal.diff.changed.map((change) => `${change.name}: ${change.fields.join(", ")}`),
      removed: proposal.diff.removed,
      ...(proposal.diff.workflowFields.length ? { workflow: proposal.diff.workflowFields } : {}),
    },
    ...(diffIsEmpty(proposal.diff) ? { note: "The proposal changes nothing." } : {}),
  };
}

function compactItems(items: Item[] | null | undefined): unknown {
  return (items ?? []).slice(0, 3).map((item) => {
    const text = JSON.stringify(item.json);
    return text.length > 1000 ? `${text.slice(0, 1000)}…` : item.json;
  });
}

export interface TestRunInput {
  proposalId: string;
  startItems?: unknown[];
  /** Agents and side effects run for real; the tool asks the person first. */
  realRun: boolean;
}

/** 10 §2 `workflow_test_run`: runs the proposal in mode builder_test and compacts its run data. */
export async function testRunProposal(workflowId: string, input: TestRunInput, signal?: AbortSignal): Promise<Record<string, unknown>> {
  const service = await builderService();
  const proposal = getProposal(workflowId);
  if (!proposal || proposal.id !== input.proposalId) throw new WorkflowError("not_found", "The proposal is no longer open; propose again");
  const workflow = structuredClone(proposal.workflow);
  const triggers = workflow.nodes.filter((node) => !node.disabled && service.registry.get(node.type)?.definition.group.includes("trigger"));
  const trigger = triggers.find((node) => node.type === "pi.manualTrigger") ?? triggers[0];
  if (!trigger) throw new WorkflowError("no_trigger", "The proposal has no trigger to start from");
  const triggerItems: Item[] = Array.isArray(input.startItems) && input.startItems.length
    ? input.startItems.map((value) => ({ json: (value && typeof value === "object" && !Array.isArray(value) ? value : { value }) as Item["json"] }))
    : [{ json: sampleTriggerItem(trigger) }];
  const run = service.run({
    workflow,
    mode: "builder_test",
    triggerNode: trigger.name,
    triggerItems,
    pinData: workflow.pinData,
    ...(input.realRun ? {} : { dryRun: true }),
  });
  const timer = setTimeout(() => service.manager.stop(run.executionId), TEST_RUN_TIMEOUT_MS);
  const onAbort = () => service.manager.stop(run.executionId);
  signal?.addEventListener("abort", onAbort, { once: true });
  try {
    const [summary, result] = await Promise.all([run.done, run.result]);
    const nodes: Record<string, unknown> = {};
    for (const [name, runs] of Object.entries(result?.runData ?? {})) {
      const last = runs[runs.length - 1];
      if (!last) continue;
      const outputs = last.data?.main ?? [];
      nodes[name] = {
        status: last.executionStatus,
        ...(runs.length > 1 ? { runs: runs.length } : {}),
        items: outputs.map((items) => items?.length ?? 0),
        ...(outputs.length ? { firstItems: compactItems(outputs.find((items) => items && items.length) ?? []) } : {}),
        ...(last.error ? { error: last.error.message } : {}),
      };
    }
    return {
      executionId: run.executionId,
      status: summary.status,
      dryRun: !input.realRun,
      ...(summary.errorMessage ? { error: summary.errorMessage } : {}),
      ...(summary.costUsd ? { costUsd: summary.costUsd } : {}),
      nodes,
    };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
  }
}

/** Example items of a trigger type (10 §2 "simulated triggers"). */
function sampleTriggerItem(trigger: WorkflowNode): Record<string, unknown> {
  const now = new Date().toISOString();
  switch (trigger.type) {
    case "pi.webhook":
      return { headers: { "content-type": "application/json" }, params: {}, query: {}, body: { example: true } };
    case "pi.scheduleTrigger":
      return { timestamp: now, "Readable date": now };
    case "pi.errorTrigger":
      return { execution: { id: "example", error: { message: "Example error" }, lastNodeExecuted: "Example", mode: "trigger" }, workflow: { id: "example", name: "Example" } };
    case "pi.fileTrigger":
      return { event: "change", path: "/example/file.txt" };
    case "pi.gitTrigger":
      return { event: "commit", branch: "main", sha: "0000000" };
    case "pi.sessionTrigger":
      return { event: "run_finished", sessionId: "example", cwd: homedir() };
    default:
      return {};
  }
}

// ---- the builder session ------------------------------------------------------------------

interface BuilderSessionRecord {
  sessionId: string;
  sessionPath: string;
}

export function builderSessionRecord(service: WorkflowService, workflowId: string): BuilderSessionRecord | undefined {
  const row = service.db.prepare(`SELECT session_id, session_path FROM builder_sessions WHERE workflow_id = ?`).get(workflowId) as { session_id: string; session_path: string } | undefined;
  if (!row || !existsSync(row.session_path)) return undefined;
  return { sessionId: row.session_id, sessionPath: row.session_path };
}

function setBuilderSessionRecord(service: WorkflowService, workflowId: string, record: BuilderSessionRecord): void {
  service.db.prepare(`INSERT INTO builder_sessions (workflow_id, session_id, session_path, updated_at) VALUES (?, ?, ?, ?)
    ON CONFLICT (workflow_id) DO UPDATE SET session_id = excluded.session_id, session_path = excluded.session_path, updated_at = excluded.updated_at`)
    .run(workflowId, record.sessionId, record.sessionPath, new Date().toISOString());
}

/** A global workflow's builder works in ~/pi-cwd (10 §1); a project workflow in its project. */
function builderCwd(workflow: WorkflowFile, service?: WorkflowService): string {
  const location = service?.store.scopeOf(workflow.id);
  const project = location?.scope === "project" ? location.projectCwd : workflow.meta.projectCwd;
  if (project && existsSync(project)) return project;
  const folder = join(homedir(), "pi-cwd");
  mkdirSync(folder, { recursive: true });
  return folder;
}

export interface BuilderMessageInput {
  message: string;
  provider?: string;
  modelId?: string;
  thinkingLevel?: string;
}

/** Opens (or creates) the workflow's builder session and sends the message (08 §7). */
export async function sendBuilderMessage(workflowId: string, input: BuilderMessageInput): Promise<{ sessionId: string; created: boolean }> {
  const service = await builderService();
  const workflow = requireWorkflow(service, workflowId);
  const message = input.message.trim();
  if (!message) throw new WorkflowError("invalid_parameter", "The message is empty");
  const rpc = await import("../../rpc-manager");
  const initial = {
    ...(input.provider && input.modelId ? { initialModel: { provider: input.provider, modelId: input.modelId } } : {}),
    ...(input.thinkingLevel ? { thinkingLevel: input.thinkingLevel as never } : {}),
  };
  const existing = builderSessionRecord(service, workflowId);
  let created = false;
  let session: { sessionId: string; send(command: Record<string, unknown>): Promise<unknown>; isRunning(): boolean };
  if (existing) {
    const live = rpc.getRpcSession(existing.sessionId);
    session = live?.isAlive() ? live : (await rpc.startRpcSession(existing.sessionId, existing.sessionPath, undefined, initial)).session;
  } else {
    const [{ SessionManager }, reader, { persistNewSession }] = await Promise.all([
      import("@earendil-works/pi-coding-agent"),
      import("../../session-reader"),
      import("../agent/session"),
    ]);
    const sessionManager = SessionManager.create(builderCwd(workflow, service), undefined);
    const meta: WorkflowBuilderMetadata = { version: 1, workflowId, createdAt: new Date().toISOString() };
    sessionManager.appendCustomEntry(WORKFLOW_BUILDER_META_TYPE, meta);
    sessionManager.appendSessionInfo(`Builder · ${workflow.name}`);
    const sessionFile = persistNewSession(sessionManager as never);
    const sessionId = sessionManager.getSessionId();
    reader.cacheSessionPath(sessionId, sessionFile);
    reader.invalidateSessionListCache();
    try {
      session = (await rpc.startRpcSession(sessionId, sessionFile, undefined, initial)).session;
    } catch (error) {
      rmSync(sessionFile, { force: true });
      reader.invalidateSessionPathCache(sessionId);
      reader.invalidateSessionListCache();
      throw error;
    }
    setBuilderSessionRecord(service, workflowId, { sessionId, sessionPath: sessionFile });
    created = true;
  }
  await session.send({ type: "prompt", message, ...(session.isRunning() ? { streamingBehavior: "followUp" } : {}) });
  return { sessionId: session.sessionId, created };
}

export function builderSessionId(service: WorkflowService, workflowId: string): string | undefined {
  return builderSessionRecord(service, workflowId)?.sessionId;
}

/** For tests: forget proposals, drafts and outcomes. */
export function resetBuilderStateForTests(): void {
  const current = state();
  current.proposals.clear();
  current.drafts.clear();
  current.outcomes.clear();
}

export { hasErrors };
