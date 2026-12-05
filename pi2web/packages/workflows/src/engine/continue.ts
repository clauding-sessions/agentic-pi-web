// Starting a run from a state instead of the trigger: the retry of a failed execution
// (08 §3, n8n: from the failed node with the earlier run data) and the partial run of the editor's
// "Execute step" (02 §12: clean ancestors keep their run data, the first dirty nodes start).

import { buildGraph, compareByPosition } from "../graph.ts";
import type { Item, NodeRun, NodeRunSource, RunData, WorkflowFile, WorkflowNode } from "../types.ts";
import type { StackEntry } from "./run-types.ts";

export interface ContinueState {
  runData: RunData;
  stack: StackEntry[];
  waiting: [];
}

/** The inputs a run received, rebuilt from its sources in the run data. */
function inputsOf(run: NodeRun, runData: RunData): (Item[] | null)[] | null {
  const inputs: (Item[] | null)[] = [];
  for (const [index, source] of run.source.entries()) {
    if (!source) {
      inputs[index] = null;
      continue;
    }
    const parent = runData[source.previousNode]?.[source.previousNodeRun ?? 0];
    const items = parent?.data?.main?.[source.previousNodeOutput ?? 0];
    if (!items) return null;
    inputs[index] = items;
  }
  return inputs.length ? inputs : null;
}

/**
 * The retry of a failed execution: everything before the failed node stays, the failed node runs
 * again with the input it had. Null when the run data cannot rebuild that input (start over).
 */
export function retryState(runData: RunData, errorNode: string | undefined, workflow: WorkflowFile): ContinueState | null {
  if (!errorNode || !workflow.nodes.some((node) => node.name === errorNode)) return null;
  const copy = structuredClone(runData);
  const runs = copy[errorNode];
  const failed = runs?.[runs.length - 1];
  if (!failed || (failed.executionStatus !== "error" && failed.executionStatus !== "canceled")) return null;
  runs.pop();
  if (runs.length === 0) Reflect.deleteProperty(copy, errorNode);
  const inputs = inputsOf(failed, copy);
  if (!inputs) return null;
  return { runData: copy, stack: [{ node: errorNode, data: { main: inputs }, source: failed.source }], waiting: [] };
}

/** What a run of a node depends on: a change here makes its earlier run data stale. */
export function nodeFingerprint(node: WorkflowNode | undefined): string {
  if (!node) return "";
  const { type, typeVersion, parameters, credentials, disabled, onError, retryOnFail, maxTries, waitBetweenTries, alwaysOutputData, executeOnce } = node;
  return JSON.stringify([type, typeVersion, parameters, credentials ?? null, disabled ?? false, onError ?? null, retryOnFail ?? false, maxTries ?? null, waitBetweenTries ?? null, alwaysOutputData ?? false, executeOnce ?? false]);
}

/**
 * Execute step (02 §12): the destination and its main ancestors; an ancestor is clean when it
 * ran successfully in `previous`, did not change since, and its ancestors are clean (pinned nodes
 * are always clean). The first dirty nodes start with their clean parents' output; null when no
 * clean path exists (run from the trigger).
 */
export function partialRunState(workflow: WorkflowFile, destination: string, previous: { workflow: WorkflowFile; runData: RunData } | undefined): ContinueState | null {
  if (!previous) return null;
  const graph = buildGraph(workflow);
  const target = graph.nodes.get(destination);
  if (!target) return null;
  const previousNodes = new Map(previous.workflow.nodes.map((node) => [node.name, node]));
  const pinned = new Set(Object.keys(workflow.pinData ?? {}));
  const ancestors = new Set<string>();
  const visit = (name: string) => {
    for (const edge of graph.parents.get(name) ?? []) {
      if (ancestors.has(edge.node)) continue;
      ancestors.add(edge.node);
      visit(edge.node);
    }
  };
  visit(destination);
  const clean = new Map<string, boolean>();
  const isClean = (name: string, seen = new Set<string>()): boolean => {
    const known = clean.get(name);
    if (known !== undefined) return known;
    if (seen.has(name)) return false;
    seen.add(name);
    const node = graph.nodes.get(name);
    const runs = previous.runData[name];
    const last = runs?.[runs.length - 1];
    // The destination always runs: that is what "Execute step" asks for.
    const result = name !== destination && Boolean(node) && (pinned.has(name) || (
      last?.executionStatus === "success"
      && nodeFingerprint(node) === nodeFingerprint(previousNodes.get(name))
      && (graph.parents.get(name) ?? []).every((edge) => isClean(edge.node, seen))
    ));
    clean.set(name, result);
    return result;
  };
  // Nodes to run: the destination and dirty ancestors whose parents are all clean.
  const starts = [destination, ...ancestors].filter((name) => !isClean(name) && (graph.parents.get(name) ?? []).length > 0
    && (graph.parents.get(name) ?? []).every((edge) => isClean(edge.node)));
  if (!starts.length || [...ancestors].some((name) => !isClean(name) && (graph.parents.get(name) ?? []).length === 0)) return null;
  const runData: RunData = {};
  for (const name of ancestors) {
    if (!isClean(name)) continue;
    const pin = workflow.pinData?.[name];
    if (pin) runData[name] = [{ startTime: 0, executionTime: 0, executionStatus: "success", source: [], data: { main: [pin] }, metadata: { pinned: true } }];
    else {
      const last = previous.runData[name]?.at(-1);
      if (last) runData[name] = [last];
    }
  }
  const stack: StackEntry[] = [];
  for (const name of starts.sort((left, right) => compareByPosition(graph.nodes.get(left), graph.nodes.get(right)))) {
    const parents = graph.parents.get(name) ?? [];
    const inputCount = Math.max(1, ...parents.map((edge) => edge.inputIndex + 1));
    const main: (Item[] | null)[] = Array(inputCount).fill(null);
    const source: (NodeRunSource | null)[] = Array(inputCount).fill(null);
    for (const edge of parents) {
      const items = runData[edge.node]?.[0]?.data?.main?.[edge.outputIndex];
      if (!items?.length) continue;
      main[edge.inputIndex] = items;
      source[edge.inputIndex] = { previousNode: edge.node, previousNodeOutput: edge.outputIndex, previousNodeRun: 0 };
    }
    if (main.every((items) => items === null)) continue;
    stack.push({ node: name, data: { main }, source });
  }
  return stack.length ? { runData, stack, waiting: [] } : null;
}
