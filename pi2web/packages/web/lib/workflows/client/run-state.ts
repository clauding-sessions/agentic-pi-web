// [agentic-fork] What the canvas shows about a run (09-ui.md §3.2 "Zustände am Node"): the status,
// item counts and error per node, folded from live execution events or from stored run data.

import type { ExecutionEvent, ExecutionStatus, NodeError, NodeRunStatus, RunData } from "../types";

export interface NodeRunView {
  status: NodeRunStatus;
  /** Items per main output of the latest run. */
  itemCounts: number[];
  runs: number;
  executionTime?: number;
  error?: NodeError;
  pinned?: boolean;
  /** Agent sessions of the running node, by item (live transcript, 06 §13). */
  sessions?: string[];
}

export interface RunView {
  executionId?: string;
  status?: ExecutionStatus;
  nodes: Record<string, NodeRunView>;
  error?: NodeError;
  costUsd?: number;
}

/** A node's live sessions, kept when its run view is replaced. */
const sessionsOf = (node: NodeRunView | undefined): Pick<NodeRunView, "sessions"> => (node?.sessions ? { sessions: node.sessions } : {});

export const EMPTY_RUN_VIEW: RunView = Object.freeze({ nodes: {} }) as RunView;

export function runViewFromRunData(runData: RunData | undefined, status?: ExecutionStatus, executionId?: string): RunView {
  const nodes: Record<string, NodeRunView> = {};
  for (const [name, runs] of Object.entries(runData ?? {})) {
    const last = runs[runs.length - 1];
    if (!last) continue;
    nodes[name] = {
      status: last.executionStatus,
      itemCounts: (last.data?.main ?? []).map((items) => items?.length ?? 0),
      runs: runs.length,
      executionTime: last.executionTime,
      ...(last.error ? { error: last.error } : {}),
      ...(last.metadata?.pinned ? { pinned: true } : {}),
    };
  }
  return { nodes, ...(status ? { status } : {}), ...(executionId ? { executionId } : {}) };
}

/** Folds one live event into the view (events of other executions are ignored). */
export function reduceRunEvent(view: RunView, event: ExecutionEvent): RunView {
  if (event.type === "queue_changed" || event.type === "builder_proposal") return view;
  if (view.executionId && event.executionId !== view.executionId) return view;
  switch (event.type) {
    case "execution_started":
      return { executionId: event.executionId, status: "running", nodes: {} };
    case "node_started": {
      const previous = view.nodes[event.node];
      return {
        ...view,
        executionId: event.executionId,
        status: view.status ?? "running",
        nodes: { ...view.nodes, [event.node]: { status: "running", itemCounts: previous?.itemCounts ?? [], runs: event.runIndex + 1 } },
      };
    }
    case "node_progress": {
      if (event.progress.kind !== "agent_session") return view;
      const previous = view.nodes[event.node] ?? { status: "running" as const, itemCounts: [], runs: event.runIndex + 1 };
      const sessions = [...(previous.sessions ?? [])];
      sessions[event.progress.itemIndex] = event.progress.sessionId;
      return { ...view, nodes: { ...view.nodes, [event.node]: { ...previous, sessions } } };
    }
    case "node_finished":
      return {
        ...view,
        executionId: event.executionId,
        nodes: {
          ...view.nodes,
          [event.node]: {
            ...sessionsOf(view.nodes[event.node]),
            status: event.status,
            itemCounts: event.itemCounts,
            runs: event.runIndex + 1,
            executionTime: event.executionTime,
            ...(event.error ? { error: event.error } : {}),
          },
        },
      };
    case "execution_waiting":
      return { ...view, executionId: event.executionId, status: "waiting" };
    case "execution_finished": {
      // A node still "running" when the execution ends was stopped with it.
      const nodes = Object.fromEntries(Object.entries(view.nodes).map(([name, node]) => [
        name,
        node.status === "running" ? { ...node, status: "canceled" as const } : node,
      ]));
      return { ...view, executionId: event.executionId, status: event.status, nodes, costUsd: event.costUsd, ...(event.error ? { error: event.error } : {}) };
    }
    default:
      return view;
  }
}

export function isFinished(status: ExecutionStatus | undefined): boolean {
  return status === "success" || status === "error" || status === "canceled" || status === "crashed";
}

/** Items that crossed an edge: the source's latest run, that output. */
export function edgeItemCount(view: RunView, source: string, outputIndex: number): number | undefined {
  const node = view.nodes[source];
  if (!node || node.status === "running") return undefined;
  return node.itemCounts[outputIndex];
}

/** The editor's run follows a rename, so the renamed node keeps its status and data (as in n8n). */
export function renameInRun<T extends { view: RunView; detail?: { runData?: RunData } }>(run: T, oldName: string, newName: string): T {
  if (oldName === newName) return run;
  const renameKey = <V>(record: Record<string, V> | undefined) => (record && oldName in record
    ? Object.fromEntries(Object.entries(record).map(([key, value]) => [key === oldName ? newName : key, value]))
    : record);
  const runData = renameKey(run.detail?.runData);
  return {
    ...run,
    view: { ...run.view, nodes: renameKey(run.view.nodes) ?? {} },
    ...(run.detail ? { detail: { ...run.detail, ...(runData ? { runData } : {}) } } : {}),
  };
}

/** Renames between two node lists (by node id), also swaps: what an undo or redo of a rename does. */
export function renamesBetween(before: readonly { id: string; name: string }[], after: readonly { id: string; name: string }[]): [string, string][] {
  const previous = new Map(before.map((node) => [node.id, node.name]));
  const changes: [string, string][] = [];
  for (const node of after) {
    const old = previous.get(node.id);
    if (old !== undefined && old !== node.name) changes.push([old, node.name]);
  }
  return changes;
}

/** Applies several renames at once (through temporary names, so a swap works). */
export function renameAllInRun<T extends { view: RunView; detail?: { runData?: RunData } }>(run: T, changes: readonly [string, string][]): T {
  let next = run;
  changes.forEach(([oldName], index) => {
    next = renameInRun(next, oldName, `\u0000rename-${index}`);
  });
  changes.forEach(([, newName], index) => {
    next = renameInRun(next, `\u0000rename-${index}`, newName);
  });
  return next;
}
