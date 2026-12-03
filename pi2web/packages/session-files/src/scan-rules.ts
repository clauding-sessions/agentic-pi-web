// What a session list row counts from a file's entries, one entry at a time
// (so a scan can resume after an append): the name, the message count, the
// first user message, the last activity, and how the session relates to
// another (a subagent's run, a side chat, a workflow's agent node). The
// relation entries are the ones Pi Web wrote (`pi-web:*` custom entries); the
// bridge (T7.3) writes the same, so old and new sessions read alike.
import { SUBAGENT_META_TYPE, SUBAGENT_RESULT_TYPE, SUBAGENT_STATUS_TYPE } from "@pi2web/shared/subagent";

export interface RelationMeta {
  subagent?: { parentSessionId: string; profile: string; description: string; status: SubagentStatus };
  side?: { parentSessionId: string };
  workflowRun?: { workflowId: string; workflowName: string; executionId: string; nodeName: string; builder?: true };
}

export type SubagentStatus = "queued" | "running" | "completed" | "failed" | "aborted" | "interrupted";

export interface ScannedSession {
  path: string;
  id: string;
  cwd: string;
  name?: string;
  created: Date;
  modified: Date;
  messageCount: number;
  firstMessage: string;
  parentSessionPath?: string;
  /** Only header and stat were read for this listing. */
  detailsPending?: boolean;
  meta?: RelationMeta;
}

export interface ScanTotals {
  name?: string | undefined;
  messageCount: number;
  firstMessage: string;
  lastActivityTime?: number | undefined;
  meta?: RelationMeta | undefined;
}

export { SUBAGENT_META_TYPE, SUBAGENT_RESULT_TYPE, SUBAGENT_STATUS_TYPE };
export const SIDE_META_TYPE = "pi-web:side";
export const WORKFLOW_RUN_META_TYPE = "pi-web:workflow-run";
export const WORKFLOW_BUILDER_META_TYPE = "pi-web:workflow-builder";

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const str = (value: unknown, fallback: string) => (typeof value === "string" ? value : fallback);

export const newTotals = (): ScanTotals => ({ messageCount: 0, firstMessage: "" });

function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .filter((b): b is { type: string; text: string } => isRecord(b) && b.type === "text" && typeof b.text === "string")
    .map((b) => b.text)
    .join(" ");
}

function activityTime(entry: Record<string, unknown>): number | undefined {
  const message = entry.message;
  if (!isRecord(message) || !("content" in message) || (message.role !== "user" && message.role !== "assistant")) return undefined;
  if (typeof message.timestamp === "number") return message.timestamp;
  const t = typeof entry.timestamp === "string" ? Date.parse(entry.timestamp) : NaN;
  return Number.isNaN(t) ? undefined : t;
}

function subagentStatus(type: unknown, data: Record<string, unknown>): SubagentStatus {
  if (type === SUBAGENT_RESULT_TYPE && (data.status === "completed" || data.status === "failed" || data.status === "aborted")) return data.status;
  if (type === SUBAGENT_STATUS_TYPE && data.version === 1 && (data.status === "queued" || data.status === "running")) return data.status;
  return "interrupted";
}

/** Adds one entry to the totals (pi's buildSessionInfo rules, as Pi Web counted them). */
export function foldEntry(totals: ScanTotals, entry: Record<string, unknown>): void {
  if (entry.type === "custom" && isRecord(entry.data)) foldRelation(totals, entry.customType, entry.data);
  if (entry.type === "session_info") totals.name = typeof entry.name === "string" && entry.name.trim() ? entry.name.trim() : undefined;
  if (entry.type !== "message") return;
  totals.messageCount++;
  const time = activityTime(entry);
  if (time !== undefined) totals.lastActivityTime = Math.max(totals.lastActivityTime ?? 0, time);
  const message = entry.message;
  if (!totals.firstMessage && isRecord(message) && message.role === "user" && "content" in message) totals.firstMessage = textOf(message.content);
}

function foldRelation(totals: ScanTotals, type: unknown, data: Record<string, unknown>): void {
  const meta = (totals.meta ??= {});
  if (type === SUBAGENT_META_TYPE && !meta.subagent && data.version === 1 && typeof data.parentSessionId === "string" && typeof data.parentSessionPath === "string") {
    meta.subagent = {
      parentSessionId: data.parentSessionId,
      profile: str(data.profile, "general-purpose"),
      description: str(data.description, "Subagent"),
      status: "interrupted",
    };
  } else if ((type === SUBAGENT_RESULT_TYPE || type === SUBAGENT_STATUS_TYPE) && meta.subagent) {
    // The latest lifecycle entry decides; one after the metadata only.
    meta.subagent.status = subagentStatus(type, data);
  } else if (type === SIDE_META_TYPE && !meta.side && data.version === 1 && typeof data.parentSessionId === "string" && typeof data.createdAt === "string") {
    meta.side = { parentSessionId: data.parentSessionId };
  } else if (type === WORKFLOW_RUN_META_TYPE && !meta.workflowRun) {
    const { workflowId, executionId, nodeName } = data;
    if (typeof workflowId === "string" && typeof executionId === "string" && typeof nodeName === "string") {
      meta.workflowRun = { workflowId, workflowName: str(data.workflowName, "Workflow"), executionId, nodeName, ...(data.builder === true ? { builder: true as const } : {}) };
    }
  } else if (type === WORKFLOW_BUILDER_META_TYPE && !meta.workflowRun && typeof data.workflowId === "string") {
    meta.workflowRun = { workflowId: data.workflowId, workflowName: "Workflow", executionId: "", nodeName: "Builder", builder: true };
  }
  if (!meta.subagent && !meta.side && !meta.workflowRun) totals.meta = undefined;
}

/** Relation metadata from the persisted index, checked as untrusted input. */
export function readRelationMeta(value: unknown): RelationMeta | undefined {
  if (!isRecord(value)) return undefined;
  const totals: ScanTotals = newTotals();
  const { subagent, side, workflowRun } = value;
  if (isRecord(subagent) && typeof subagent.parentSessionId === "string") {
    foldRelation(totals, SUBAGENT_META_TYPE, { version: 1, parentSessionId: subagent.parentSessionId, parentSessionPath: "", profile: subagent.profile, description: subagent.description });
    const status = subagent.status;
    if (totals.meta?.subagent && (status === "queued" || status === "running" || status === "completed" || status === "failed" || status === "aborted")) totals.meta.subagent.status = status;
  }
  if (isRecord(side) && typeof side.parentSessionId === "string") foldRelation(totals, SIDE_META_TYPE, { version: 1, parentSessionId: side.parentSessionId, createdAt: "" });
  if (isRecord(workflowRun)) foldRelation(totals, WORKFLOW_RUN_META_TYPE, workflowRun);
  return totals.meta;
}
