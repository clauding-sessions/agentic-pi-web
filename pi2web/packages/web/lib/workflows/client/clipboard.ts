// [agentic-fork] Copy and paste of workflow fragments (09-ui.md §3.3, D5). The clipboard holds the
// n8n-shaped JSON fragment `{ nodes, connections, pinData? }`, so it pastes between n8n and Pi Web.

import { renameNodeReferences } from "../graph";
import { newId } from "../ids";
import type { ConnectionType, Connections, Item, ParameterValue, Params, WorkflowFile, WorkflowNode } from "../types";
import { snap, uniqueNodeName } from "./editor-ops";

export interface WorkflowFragment {
  nodes: WorkflowNode[];
  connections: Connections;
  pinData?: Record<string, Item[]>;
}

/** The selected nodes and the connections between them. */
export function copyFragment(workflow: WorkflowFile, names: readonly string[]): WorkflowFragment {
  const selected = new Set(names);
  const nodes = workflow.nodes.filter((node) => selected.has(node.name)).map((node) => structuredClone(node));
  const connections: Connections = {};
  for (const [source, byType] of Object.entries(workflow.connections ?? {})) {
    if (!selected.has(source)) continue;
    const kept: Connections[string] = {};
    for (const [type, outputs] of Object.entries(byType ?? {})) {
      const list = (outputs ?? []).map((targets) => (targets ?? []).filter((target) => selected.has(target.node)));
      if (list.some((targets) => targets.length)) kept[type as ConnectionType] = list;
    }
    if (Object.keys(kept).length) connections[source] = kept;
  }
  const pinData = Object.fromEntries(Object.entries(workflow.pinData ?? {}).filter(([name]) => selected.has(name)));
  return { nodes, connections, ...(Object.keys(pinData).length ? { pinData: structuredClone(pinData) } : {}) };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

/** Reads clipboard text as a fragment; anything else is null. A whole workflow pastes too. */
export function parseFragment(text: string): WorkflowFragment | null {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isRecord(value) || !Array.isArray(value.nodes)) return null;
  const nodes: WorkflowNode[] = [];
  for (const entry of value.nodes) {
    if (!isRecord(entry) || typeof entry.name !== "string" || typeof entry.type !== "string") return null;
    const position = Array.isArray(entry.position) && entry.position.length === 2 && entry.position.every((n) => typeof n === "number")
      ? entry.position as [number, number]
      : [0, 0] as [number, number];
    nodes.push({
      ...(entry as unknown as WorkflowNode),
      id: typeof entry.id === "string" ? entry.id : newId(),
      typeVersion: typeof entry.typeVersion === "number" ? entry.typeVersion : 1,
      position,
      parameters: isRecord(entry.parameters) ? entry.parameters as Params : {},
    });
  }
  const connections = isRecord(value.connections) ? value.connections as Connections : {};
  const pinData = isRecord(value.pinData) ? value.pinData as Record<string, Item[]> : undefined;
  return { nodes, connections, ...(pinData ? { pinData } : {}) };
}

function rewrite(value: ParameterValue, renames: Map<string, string>): ParameterValue {
  if (typeof value === "string") {
    if (!value.startsWith("=")) return value;
    let text = value;
    for (const [from, to] of renames) text = renameNodeReferences(text, from, to);
    return text;
  }
  if (Array.isArray(value)) return value.map((entry) => rewrite(entry, renames));
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, rewrite(entry, renames)]));
  return value;
}

export interface PasteResult {
  workflow: WorkflowFile;
  names: string[];
  /** Nodes that lost their credentials because none exist here (P2 adds credentials). */
  droppedCredentials: string[];
}

/**
 * Pastes a fragment: new ids, unique names (`Name1`), expressions and connections follow the
 * renames, the group's top-left corner lands on `at` (or 40 px below-right of where it was).
 */
export function pasteFragment(workflow: WorkflowFile, fragment: WorkflowFragment, at?: [number, number], knownCredentialIds: ReadonlySet<string> = new Set()): PasteResult {
  const taken = new Set(workflow.nodes.map((node) => node.name));
  const named = fragment.nodes.map((node) => {
    const name = uniqueNodeName(node.name, taken);
    taken.add(name);
    return { node, name };
  });
  const renames = new Map(named.map(({ node, name }) => [node.name, name]));
  const minX = Math.min(...fragment.nodes.map((node) => node.position[0]));
  const minY = Math.min(...fragment.nodes.map((node) => node.position[1]));
  const dx = at ? at[0] - minX : 40;
  const dy = at ? at[1] - minY : 40;
  const droppedCredentials: string[] = [];
  const nodes = named.map(({ node, name }) => {
    const next: WorkflowNode = {
      ...structuredClone(node),
      id: newId(),
      name,
      position: [snap(node.position[0] + dx), snap(node.position[1] + dy)],
      parameters: rewrite(structuredClone(node.parameters ?? {}), renames) as Params,
    };
    delete next.webhookId;
    if (next.credentials) {
      const kept = Object.fromEntries(Object.entries(next.credentials).filter(([, ref]) => knownCredentialIds.has(ref.id)));
      if (Object.keys(kept).length !== Object.keys(next.credentials).length) droppedCredentials.push(name);
      if (Object.keys(kept).length) next.credentials = kept;
      else delete next.credentials;
    }
    return next;
  });
  const connections = structuredClone(workflow.connections ?? {});
  for (const [source, byType] of Object.entries(fragment.connections ?? {})) {
    const newSource = renames.get(source);
    if (!newSource) continue;
    const target: Connections[string] = connections[newSource] ?? {};
    for (const [type, outputs] of Object.entries(byType ?? {})) {
      const list = target[type as ConnectionType] ?? [];
      (outputs ?? []).forEach((targets, outputIndex) => {
        while (list.length <= outputIndex) list.push([]);
        for (const connection of targets ?? []) {
          const node = renames.get(connection.node);
          if (node) list[outputIndex] = [...(list[outputIndex] ?? []), { ...connection, node }];
        }
      });
      target[type as ConnectionType] = list;
    }
    connections[newSource] = target;
  }
  const pinData = { ...(workflow.pinData ?? {}) };
  for (const [name, items] of Object.entries(fragment.pinData ?? {})) {
    const renamed = renames.get(name);
    if (renamed) pinData[renamed] = structuredClone(items);
  }
  return {
    workflow: { ...workflow, nodes: [...workflow.nodes, ...nodes], connections, pinData },
    names: nodes.map((node) => node.name),
    droppedCredentials,
  };
}

// The last copied fragment, for a paste where the system clipboard is not readable.
let lastCopied: string | null = null;

/** Keeps a copied fragment's text for `lastCopiedFragment()`. */
export function rememberCopiedFragment(text: string): void {
  lastCopied = text;
}

export function lastCopiedFragment(): string | null {
  return lastCopied;
}
