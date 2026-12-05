// [agentic-fork] Builder proposals (10-builder.md §2, §4): normalising what the agent proposed, the
// diff against the editor's state (nodes matched by their stable id), and applying all of it or
// only the nodes the person ticked. Client-safe: the editor renders the same diff.

import { entryOf } from "@pi2web/shared/map-entry";
import { tidyUpPositions } from "../client/layout";
import { uniqueNodeName } from "../client/editor-ops";
import { newId } from "../ids";
import type { Connection, ConnectionType, Connections, WorkflowFile, WorkflowNode } from "../types";

export const MAX_PROPOSAL_NODES = 200;

export interface ProposalEdge {
  source: string;
  type: ConnectionType;
  sourceIndex: number;
  target: string;
  targetIndex: number;
}

export interface NodeChange {
  /** Name in the proposal. */
  name: string;
  /** Name before, when the proposal renamed the node. */
  previousName?: string;
  /** Top-level node fields that differ ("parameters", "position", "connections", …). */
  fields: string[];
}

export interface WorkflowDiff {
  /** Names in the proposal. */
  added: string[];
  changed: NodeChange[];
  /** Names before. */
  removed: string[];
  addedEdges: ProposalEdge[];
  removedEdges: ProposalEdge[];
  /** Name, settings, tags or pin data differ (taken only when the whole proposal is accepted). */
  workflowFields: string[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (isRecord(value)) return `{${Object.keys(value).sort().filter((key) => value[key] !== undefined).map((key) => `${JSON.stringify(key)}:${stable(value[key])}`).join(",")}}`;
  return JSON.stringify(value) ?? "null";
}

function sameValue(left: unknown, right: unknown): boolean {
  return stable(left) === stable(right);
}

export interface NormalizeOptions {
  /** A type's default version, or undefined when the type is unknown (kept; validation reports it). */
  defaultVersion?(type: string): number | undefined;
  /** Box of a node for the layout of nodes without a position. */
  boxOf?(node: WorkflowNode): { width: number; height: number };
}

const DEFAULT_BOX = { width: 100, height: 100 };
const OWN_NODE_KEYS = new Set(["id", "name", "position", "typeVersion", "type", "parameters"]);

/**
 * The agent's workflow as one the editor can show: the base's identity (id, versionId, active,
 * createdAt), node ids kept for nodes it matches by id or else by name, unique names, a type
 * version where missing, and positions for new nodes from a tidy-up layout relative to a placed
 * neighbour.
 */
export function normalizeProposal(base: WorkflowFile, candidate: unknown, options: NormalizeOptions = {}): WorkflowFile {
  if (!isRecord(candidate)) throw new Error("The proposal must be a workflow object");
  const rawNodes = Array.isArray(candidate.nodes) ? candidate.nodes : [];
  if (rawNodes.length > MAX_PROPOSAL_NODES) throw new Error(`A proposal may hold at most ${MAX_PROPOSAL_NODES} nodes`);
  const baseById = new Map(base.nodes.map((node) => [node.id, node]));
  const baseByName = new Map(base.nodes.map((node) => [node.name, node]));
  const usedIds = new Set<string>();
  const usedNames = new Set<string>();
  const unplaced = new Set<string>();
  const nodes: WorkflowNode[] = [];
  for (const raw of rawNodes) {
    if (!isRecord(raw)) continue;
    const type = typeof raw.type === "string" ? raw.type : "";
    const requestedName = typeof raw.name === "string" && raw.name.trim() ? raw.name.trim().slice(0, 128) : type.split(".").pop() || "Node";
    const byId = typeof raw.id === "string" ? baseById.get(raw.id) : undefined;
    const byName = !byId ? baseByName.get(requestedName) : undefined;
    const matched = byId ?? (byName && byName.type === type ? byName : undefined);
    let id = matched?.id ?? (typeof raw.id === "string" && raw.id && !baseById.has(raw.id) ? raw.id : newId());
    if (usedIds.has(id)) id = newId();
    usedIds.add(id);
    const name = uniqueNodeName(requestedName, usedNames);
    usedNames.add(name);
    const hasPosition = Array.isArray(raw.position) && raw.position.length === 2 && raw.position.every((value) => typeof value === "number" && Number.isFinite(value));
    const position: [number, number] = hasPosition
      ? (raw.position as number[]).slice(0, 2) as [number, number]
      : matched ? [...matched.position] : [0, 0];
    if (!hasPosition && !matched) unplaced.add(name);
    const typeVersion = typeof raw.typeVersion === "number" ? raw.typeVersion : matched?.type === type ? matched.typeVersion : options.defaultVersion?.(type) ?? 1;
    const rest = Object.fromEntries(Object.entries(raw).filter(([key]) => !OWN_NODE_KEYS.has(key)));
    nodes.push({
      ...(rest as Partial<WorkflowNode>),
      id,
      name,
      type,
      typeVersion,
      position,
      parameters: isRecord(raw.parameters) ? raw.parameters as WorkflowNode["parameters"] : {},
    } as WorkflowNode);
  }
  const names = new Set(nodes.map((node) => node.name));
  const connections: Connections = {};
  if (isRecord(candidate.connections)) {
    for (const [source, byType] of Object.entries(candidate.connections)) {
      if (!names.has(source) || !isRecord(byType)) continue;
      for (const [type, outputs] of Object.entries(byType)) {
        if (!Array.isArray(outputs)) continue;
        const list = outputs.map((targets) => (Array.isArray(targets) ? targets : [])
          .filter((target): target is Connection => isRecord(target) && typeof target.node === "string" && names.has(target.node))
          .map((target) => ({ node: target.node, type: (typeof target.type === "string" ? target.type : type) as ConnectionType, index: typeof target.index === "number" ? target.index : 0 })));
        if (list.some((targets) => targets.length)) (connections[source] ??= {})[type as ConnectionType] = list;
      }
    }
  }
  let workflow: WorkflowFile = {
    ...base,
    name: typeof candidate.name === "string" && candidate.name.trim() ? candidate.name.trim().slice(0, 128) : base.name,
    nodes,
    connections,
    settings: isRecord(candidate.settings) ? candidate.settings as WorkflowFile["settings"] : base.settings,
    tags: Array.isArray(candidate.tags) ? candidate.tags.filter((tag): tag is string => typeof tag === "string") : base.tags,
    pinData: Object.fromEntries(Object.entries(isRecord(candidate.pinData) ? candidate.pinData : base.pinData ?? {}).filter(([name]) => names.has(name))) as WorkflowFile["pinData"],
    meta: { ...base.meta, builtWith: "pi" },
  };
  if (unplaced.size) workflow = placeNewNodes(workflow, unplaced, options.boxOf ?? (() => DEFAULT_BOX));
  return workflow;
}

/** New nodes take their place in a tidy-up layout, moved by the offset of a placed neighbour. */
function placeNewNodes(workflow: WorkflowFile, unplaced: Set<string>, boxOf: (node: WorkflowNode) => { width: number; height: number }): WorkflowFile {
  const byName = new Map(workflow.nodes.map((node) => [node.name, node]));
  const layout = tidyUpPositions(workflow, (name) => {
    const node = byName.get(name);
    return node ? boxOf(node) : DEFAULT_BOX;
  });
  const placed = workflow.nodes.filter((node) => !unplaced.has(node.name));
  const neighbours = new Map<string, string[]>();
  for (const edge of edgesOf(workflow)) {
    entryOf(neighbours, edge.target, () => []).push(edge.source);
    entryOf(neighbours, edge.source, () => []).push(edge.target);
  }
  // With nothing placed, the layout is used as it is; otherwise relative to a placed node.
  const anchorOf = (name: string): WorkflowNode | undefined => {
    const seen = new Set([name]);
    const queue = [...(neighbours.get(name) ?? [])];
    // for…of also visits what the loop pushes.
    for (const next of queue) {
      if (seen.has(next)) continue;
      seen.add(next);
      const node = byName.get(next);
      if (node && !unplaced.has(next)) return node;
      queue.push(...(neighbours.get(next) ?? []));
    }
    return placed[0];
  };
  const maxX = placed.length ? Math.max(...placed.map((node) => node.position[0])) : 0;
  return {
    ...workflow,
    nodes: workflow.nodes.map((node) => {
      if (!unplaced.has(node.name)) return node;
      const own = layout[node.name] ?? [0, 0];
      const anchor = anchorOf(node.name);
      if (!anchor) return { ...node, position: own };
      const anchorLayout = layout[anchor.name];
      const position: [number, number] = anchorLayout
        ? [anchor.position[0] + own[0] - anchorLayout[0], anchor.position[1] + own[1] - anchorLayout[1]]
        : [maxX + 260, anchor.position[1]];
      return { ...node, position };
    }),
  };
}

export function edgesOf(workflow: Pick<WorkflowFile, "connections">): ProposalEdge[] {
  const edges: ProposalEdge[] = [];
  for (const [source, byType] of Object.entries(workflow.connections ?? {})) {
    for (const [type, outputs] of Object.entries(byType ?? {})) {
      (outputs ?? []).forEach((targets, sourceIndex) => {
        for (const target of targets ?? []) {
          edges.push({ source, type: type as ConnectionType, sourceIndex, target: target.node, targetIndex: target.index ?? 0 });
        }
      });
    }
  }
  return edges;
}

function edgeKey(edge: ProposalEdge): string {
  return `${edge.source}\u0000${edge.type}\u0000${edge.sourceIndex}\u0000${edge.target}\u0000${edge.targetIndex}`;
}

const NODE_FIELDS = ["type", "typeVersion", "parameters", "position", "disabled", "notes", "credentials", "onError", "retryOnFail", "maxTries", "waitBetweenTries", "alwaysOutputData", "executeOnce", "webhookId", "notesInFlow"] as const;

/** Nodes matched by id; edges compared by the ids of their endpoints. */
export function diffWorkflows(before: WorkflowFile, after: WorkflowFile): WorkflowDiff {
  const beforeById = new Map(before.nodes.map((node) => [node.id, node]));
  const afterById = new Map(after.nodes.map((node) => [node.id, node]));
  const beforeId = new Map(before.nodes.map((node) => [node.name, node.id]));
  const afterId = new Map(after.nodes.map((node) => [node.name, node.id]));
  const idEdge = (edge: ProposalEdge, ids: Map<string, string>) => ({ ...edge, source: ids.get(edge.source) ?? edge.source, target: ids.get(edge.target) ?? edge.target });
  const beforeEdges = new Map(edgesOf(before).map((edge) => [edgeKey(idEdge(edge, beforeId)), edge]));
  const afterEdges = new Map(edgesOf(after).map((edge) => [edgeKey(idEdge(edge, afterId)), edge]));
  const addedEdges = [...afterEdges].filter(([key]) => !beforeEdges.has(key)).map(([, edge]) => edge);
  const removedEdges = [...beforeEdges].filter(([key]) => !afterEdges.has(key)).map(([, edge]) => edge);
  const added = after.nodes.filter((node) => !beforeById.has(node.id)).map((node) => node.name);
  const removed = before.nodes.filter((node) => !afterById.has(node.id)).map((node) => node.name);
  const changed: NodeChange[] = [];
  for (const node of after.nodes) {
    const previous = beforeById.get(node.id);
    if (!previous) continue;
    const fields: string[] = NODE_FIELDS.filter((field) => !sameValue(previous[field as keyof WorkflowNode], node[field as keyof WorkflowNode]));
    if (previous.name !== node.name) fields.unshift("name");
    // Outgoing edges belong to their source node.
    if (addedEdges.some((edge) => edge.source === node.name) || removedEdges.some((edge) => edge.source === previous.name)) fields.push("connections");
    if (fields.length) changed.push({ name: node.name, ...(previous.name !== node.name ? { previousName: previous.name } : {}), fields });
  }
  const workflowFields = (["name", "settings", "tags", "pinData"] as const).filter((field) => !sameValue(before[field] ?? {}, after[field] ?? {}));
  return { added, changed, removed, addedEdges, removedEdges, workflowFields };
}

export function diffIsEmpty(diff: WorkflowDiff): boolean {
  return !diff.added.length && !diff.changed.length && !diff.removed.length && !diff.workflowFields.length;
}

/**
 * The base with only the chosen nodes of the proposal: `names` are proposal names for added and
 * changed nodes and base names for removed ones. A chosen node brings its outgoing edges along;
 * edges whose target is not in the result are dropped. Workflow fields stay as in the base.
 */
export function applySelectedChanges(base: WorkflowFile, proposal: WorkflowFile, diff: WorkflowDiff, names: readonly string[]): WorkflowFile {
  const chosen = new Set(names);
  const proposalById = new Map(proposal.nodes.map((node) => [node.id, node]));
  const chosenIds = new Set<string>();
  for (const node of proposal.nodes) if (chosen.has(node.name) && (diff.added.includes(node.name) || diff.changed.some((change) => change.name === node.name))) chosenIds.add(node.id);
  const removedIds = new Set(base.nodes.filter((node) => chosen.has(node.name) && diff.removed.includes(node.name)).map((node) => node.id));
  const nodes: WorkflowNode[] = [];
  for (const node of base.nodes) {
    if (removedIds.has(node.id)) continue;
    const proposed = chosenIds.has(node.id) ? proposalById.get(node.id) : undefined;
    nodes.push(proposed ? structuredClone(proposed) : node);
  }
  for (const node of proposal.nodes) if (chosenIds.has(node.id) && !base.nodes.some((entry) => entry.id === node.id)) nodes.push(structuredClone(node));
  // Names must stay unique when an unchosen base node holds a name a chosen node takes.
  const taken = new Set<string>();
  for (const node of nodes) {
    if (taken.has(node.name)) node.name = uniqueNodeName(node.name, taken);
    taken.add(node.name);
  }
  const nameById = new Map(nodes.map((node) => [node.id, node.name]));
  const baseIdByName = new Map(base.nodes.map((node) => [node.name, node.id]));
  const proposalIdByName = new Map(proposal.nodes.map((node) => [node.name, node.id]));
  // An edge between ids, named as the merged nodes are; none when an end is gone.
  const named = (edge: ProposalEdge, sourceId: string | undefined, targetId: string | undefined): ProposalEdge[] => {
    const source = sourceId === undefined ? undefined : nameById.get(sourceId);
    const target = targetId === undefined ? undefined : nameById.get(targetId);
    return source && target ? [{ ...edge, source, target }] : [];
  };
  const result: ProposalEdge[] = [];
  for (const edge of edgesOf(base)) {
    const source = baseIdByName.get(edge.source);
    if (source && !chosenIds.has(source)) result.push(...named(edge, source, baseIdByName.get(edge.target)));
  }
  for (const edge of edgesOf(proposal)) {
    const source = proposalIdByName.get(edge.source);
    if (source && chosenIds.has(source)) result.push(...named(edge, source, proposalIdByName.get(edge.target)));
  }
  const connections: Connections = {};
  const seen = new Set<string>();
  for (const edge of result) {
    const key = edgeKey(edge);
    if (seen.has(key)) continue;
    seen.add(key);
    const outputs = ((connections[edge.source] ??= {})[edge.type] ??= []);
    while (outputs.length < edge.sourceIndex) outputs.push([]);
    (outputs[edge.sourceIndex] ??= []).push({ node: edge.target, type: edge.type, index: edge.targetIndex });
  }
  const pinData = Object.fromEntries(Object.entries(base.pinData ?? {}).flatMap(([name, items]) => {
    const id = baseIdByName.get(name);
    const merged = id === undefined ? undefined : nameById.get(id);
    return merged ? [[merged, items]] : [];
  }));
  return { ...base, nodes, connections, pinData: pinData as WorkflowFile["pinData"] };
}
