// "Build with pi" on the engine's side (10-builder.md): per workflow the editor's draft, the open
// proposal and what became of the last one, and the answers of the builder tools that need only
// the workflow service. Proposals and drafts live in memory (one per workflow; gone after a
// restart, the agent proposes again). The builder session itself is the server's (pi, RPC).
// Taken over from Pi Web's lib/workflows/builder/host.ts; one instance per service.

import { publishExecutionEvent } from "../engine/events.ts";
import { WorkflowError } from "../errors.ts";
import type { WorkflowService } from "../service.ts";
import { WorkflowStoreError } from "../store.ts";
import type { Issue, Item, WorkflowFile, WorkflowNode } from "../types.ts";
import { hasErrors } from "../validate.ts";
import { applyJsonPatch, type PatchOperation } from "./json-patch.ts";
import { applySelectedChanges, diffIsEmpty, diffWorkflows, normalizeProposal, type WorkflowDiff } from "./proposal.ts";
import { compactItems, nodeBox, sampleTriggerItem } from "./samples.ts";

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

export interface ProposeInput {
  summary?: string;
  workflow?: unknown;
  patch?: PatchOperation[];
}

export interface TestRunInput {
  proposalId: string;
  startItems?: unknown[];
  /** Agents and side effects run for real; the tool asked the person first. */
  realRun: boolean;
}

export interface BuilderSessionRecord {
  sessionId: string;
  sessionPath: string;
}

export function truncateResult(value: unknown): string {
  const text = typeof value === "string" ? value : JSON.stringify(value, null, 2);
  if (Buffer.byteLength(text, "utf8") <= RESULT_MAX_BYTES) return text;
  return `${Buffer.from(text, "utf8").subarray(0, RESULT_MAX_BYTES).toString("utf8")}\n… (cut at ${RESULT_MAX_BYTES / 1024} KB)`;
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

export class WorkflowBuilder {
  private readonly service: WorkflowService;
  private readonly proposals = new Map<string, Proposal>();
  private readonly drafts = new Map<string, WorkflowFile>();
  private readonly outcomes = new Map<string, ProposalOutcome>();

  constructor(service: WorkflowService) {
    this.service = service;
  }

  private requireWorkflow(workflowId: string): WorkflowFile {
    const workflow = this.service.store.get(workflowId);
    if (!workflow) throw new WorkflowError("not_found", `Workflow "${workflowId}" does not exist`);
    return workflow;
  }

  // ---- draft and proposal

  setDraft(workflowId: string, workflow: WorkflowFile): void {
    this.drafts.set(workflowId, structuredClone({ ...workflow, id: workflowId }));
  }

  /** The editor's state: its unsaved draft, else the saved workflow. */
  current(workflowId: string): WorkflowFile {
    const saved = this.requireWorkflow(workflowId);
    const draft = this.drafts.get(workflowId);
    return draft ? { ...draft, versionId: saved.versionId, active: saved.active } : saved;
  }

  getProposal(workflowId: string): Proposal | undefined {
    return this.proposals.get(workflowId);
  }

  private dropProposal(workflowId: string, outcome?: ProposalOutcome): void {
    const had = this.proposals.delete(workflowId);
    if (outcome) this.outcomes.set(workflowId, outcome);
    if (had) publishExecutionEvent({ type: "builder_proposal", workflowId, proposalId: null });
  }

  private normalize(base: WorkflowFile, candidate: unknown): WorkflowFile {
    return normalizeProposal(base, candidate, { defaultVersion: (type) => this.service.registry.get(type)?.definition.defaultVersion, boxOf: nodeBox });
  }

  /** 10 §2 `workflow_propose`: apply, normalise, validate, keep as the workflow's one proposal. */
  propose(workflowId: string, input: ProposeInput): Proposal {
    const base = this.current(workflowId);
    if (input.workflow === undefined && input.patch === undefined) throw new WorkflowError("invalid_parameter", "Send a workflow or a patch");
    const candidate = input.workflow !== undefined ? input.workflow : applyJsonPatch(base, input.patch ?? []);
    const workflow = this.normalize(base, candidate);
    const proposal: Proposal = {
      id: `p${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`,
      workflowId,
      summary: typeof input.summary === "string" ? input.summary.trim().slice(0, 2000) : "",
      workflow,
      diff: diffWorkflows(base, workflow),
      issues: this.service.validate(workflow),
      baseVersionId: base.versionId,
      createdAt: new Date().toISOString(),
    };
    this.proposals.set(workflowId, proposal);
    this.outcomes.delete(workflowId);
    publishExecutionEvent({ type: "builder_proposal", workflowId, proposalId: proposal.id });
    return proposal;
  }

  rejectProposal(workflowId: string, proposalId: string): void {
    const proposal = this.getProposal(workflowId);
    if (!proposal || proposal.id !== proposalId) throw new WorkflowError("not_found", "The proposal is no longer open");
    this.dropProposal(workflowId, "rejected");
  }

  /**
   * Accept all of the proposal or the chosen nodes (10 §4) and save with source `builder`. The
   * caller's `versionId` must be the saved one: a changed workflow is a conflict.
   */
  acceptProposal(workflowId: string, proposalId: string, versionId: string, nodeNames?: readonly string[]): WorkflowFile {
    const proposal = this.getProposal(workflowId);
    if (!proposal || proposal.id !== proposalId) throw new WorkflowError("not_found", "The proposal is no longer open");
    const saved = this.requireWorkflow(workflowId);
    if (saved.versionId !== versionId) throw new WorkflowStoreError("version_conflict", "The workflow was changed in the meantime", 409, { workflow: saved });
    const base = this.current(workflowId);
    const partial = nodeNames !== undefined;
    const next = partial ? applySelectedChanges(base, proposal.workflow, proposal.diff, nodeNames) : proposal.workflow;
    const session = this.sessionRecord(workflowId);
    const result = this.service.store.save({
      ...next,
      id: workflowId,
      versionId: saved.versionId,
      active: saved.active,
      meta: { ...next.meta, builtWith: "pi", ...(session ? { builderSessionId: session.sessionId } : {}) },
    }, saved.versionId, "builder");
    this.drafts.delete(workflowId);
    this.dropProposal(workflowId, partial ? "partially_accepted" : "accepted");
    return result;
  }

  // ---- what the tools answer

  /** `workflow_get`: the editor's state without large pin data, and what became of the last proposal. */
  workflowForBuilder(workflowId: string): Record<string, unknown> {
    const workflow = this.current(workflowId);
    const pinData: Record<string, unknown> = {};
    for (const [name, items] of Object.entries(workflow.pinData ?? {})) {
      const size = Buffer.byteLength(JSON.stringify(items), "utf8");
      pinData[name] = size <= PIN_DATA_MAX_BYTES ? items : `(${items.length} pinned items, ${Math.round(size / 1024)} KB, left out)`;
    }
    const rest: Partial<WorkflowFile> = { ...workflow };
    delete rest.staticData;
    const outcome = this.outcomes.get(workflowId);
    const open = this.getProposal(workflowId);
    return {
      workflow: { ...rest, pinData },
      issues: this.service.validate(workflow),
      ...(outcome ? { lastProposal: outcome } : {}),
      ...(open ? { openProposal: { id: open.id, summary: open.summary } } : {}),
    };
  }

  nodeTypesList(category?: string): unknown[] {
    return this.service.registry.describe()
      .filter((type) => !category || (type.group as readonly string[]).includes(category))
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

  nodeTypeGet(type: string): unknown {
    const found = this.service.registry.describe().find((entry) => entry.type === type || entry.aliases.includes(type));
    if (!found) throw new WorkflowError("unknown_node_type", `Unknown node type "${type}"; see node_types_list`);
    return found;
  }

  workflowsList(): unknown[] {
    return this.service.store.list().map((row) => ({
      id: row.id,
      name: row.name,
      active: row.active,
      triggers: row.triggerTypes,
      callable: row.triggerTypes.includes("pi.executeWorkflowTrigger"),
    }));
  }

  /** Names and types only: the builder never sees a credential's values (10 §2). */
  credentialsList(): unknown[] {
    return this.service.credentials.list().map((credential) => ({ id: credential.id, name: credential.name, type: credential.type }));
  }

  validate(workflowId: string, candidate: unknown): Issue[] {
    return this.service.validate(this.normalize(this.current(workflowId), candidate));
  }

  /** 10 §2 `workflow_test_run`: runs the proposal in mode builder_test and compacts its run data. */
  async testRun(workflowId: string, input: TestRunInput, signal?: AbortSignal): Promise<Record<string, unknown>> {
    const proposal = this.getProposal(workflowId);
    if (!proposal || proposal.id !== input.proposalId) throw new WorkflowError("not_found", "The proposal is no longer open; propose again");
    const workflow = structuredClone(proposal.workflow);
    const triggers = workflow.nodes.filter((node) => !node.disabled && this.service.registry.get(node.type)?.definition.group.includes("trigger"));
    const trigger: WorkflowNode | undefined = triggers.find((node) => node.type === "pi.manualTrigger") ?? triggers[0];
    if (!trigger) throw new WorkflowError("no_trigger", "The proposal has no trigger to start from");
    const triggerItems: Item[] = Array.isArray(input.startItems) && input.startItems.length
      ? input.startItems.map((value) => ({ json: (value && typeof value === "object" && !Array.isArray(value) ? value : { value }) as Item["json"] }))
      : [{ json: sampleTriggerItem(trigger) as Item["json"] }];
    const run = this.service.run({
      workflow,
      mode: "builder_test",
      triggerNode: trigger.name,
      triggerItems,
      ...(workflow.pinData ? { pinData: workflow.pinData } : {}),
      ...(input.realRun ? {} : { dryRun: true }),
    });
    const stop = () => this.service.manager.stop(run.executionId);
    const timer = setTimeout(stop, TEST_RUN_TIMEOUT_MS);
    signal?.addEventListener("abort", stop, { once: true });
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
      signal?.removeEventListener("abort", stop);
    }
  }

  // ---- the builder session's record (the server starts the session)

  sessionRecord(workflowId: string): BuilderSessionRecord | undefined {
    const row = this.service.db.prepare(`SELECT session_id, session_path FROM builder_sessions WHERE workflow_id = ?`).get(workflowId) as { session_id: string; session_path: string } | undefined;
    return row ? { sessionId: row.session_id, sessionPath: row.session_path } : undefined;
  }

  setSessionRecord(workflowId: string, record: BuilderSessionRecord): void {
    this.service.db.prepare(`INSERT INTO builder_sessions (workflow_id, session_id, session_path, updated_at) VALUES (?, ?, ?, ?)
      ON CONFLICT (workflow_id) DO UPDATE SET session_id = excluded.session_id, session_path = excluded.session_path, updated_at = excluded.updated_at`)
      .run(workflowId, record.sessionId, record.sessionPath, new Date().toISOString());
  }

  /** For tests: forget proposals, drafts and outcomes. */
  reset(): void {
    this.proposals.clear();
    this.drafts.clear();
    this.outcomes.clear();
  }
}
