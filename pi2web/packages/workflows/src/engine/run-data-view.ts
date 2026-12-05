// The run's data as expressions read it (02-engine.md §5, §6): another node's
// output, the item paired with the current one (followed back through
// pairedItem links), a node's context, `$customData`, and the nearest agent
// upstream. Reads the runner's state through `sources`, which a resumed run
// replaces.
import { WorkflowError } from "../errors.ts";
import type { ExpressionDataSource } from "../expressions/sandbox.ts";
import type { WorkflowGraph } from "../graph.ts";
import { withDefaults } from "../parameters.ts";
import type { NodeTypeRegistry } from "../registry.ts";
import type { CustomData, Item, NodeRun, NodeRunSource, PairedItem, RunData, WorkflowNode } from "../types.ts";
import type { StackEntry } from "./run-types.ts";

const MAX_CUSTOM_DATA_KEYS = 10;

function normalizePaired(paired: Item["pairedItem"]): PairedItem[] {
  if (paired === undefined) return [];
  return Array.isArray(paired) ? paired : [paired];
}

export interface RunDataSources {
  graph: WorkflowGraph;
  registry: NodeTypeRegistry;
  customData: CustomData;
  runData(): RunData;
  nodeContexts(): Record<string, Record<string, unknown>>;
}

export class RunDataView {
  private readonly sources: RunDataSources;

  constructor(sources: RunDataSources) {
    this.sources = sources;
  }

  // ---------------------------------------------------------------- expression data

  nodeOutputItems(name: string, branch = 0, runIndex?: number): Item[] | undefined {
    const runs = this.sources.runData()[name];
    if (!runs?.length) return undefined;
    const run = runs[runIndex ?? runs.length - 1];
    return run?.data?.main?.[branch] ?? undefined;
  }

  /** Follows pairedItem links from an item back to `target` (02 §6). */
  private tracePairedItem(target: string, item: Item, producedBy: NodeRunSource | null, depth = 0): Item {
    if (!producedBy) throw new WorkflowError("paired_item_unavailable", `Cannot find the item of "${target}" that belongs to the current item`);
    if (producedBy.previousNode === target) return item;
    if (depth > 500) throw new WorkflowError("paired_item_unavailable", "Paired item chain is too long");
    const runs = this.sources.runData()[producedBy.previousNode];
    const run = runs?.[producedBy.previousNodeRun ?? (runs.length - 1)];
    if (!run) throw new WorkflowError("paired_item_unavailable", `"${producedBy.previousNode}" has no run data`);
    const pairs = normalizePaired(item.pairedItem);
    const candidates = pairs.length ? pairs : this.singleInputPair(run);
    if (!candidates.length) {
      throw new WorkflowError("paired_item_unavailable", `Paired item data for item from node "${producedBy.previousNode}" is unavailable`, {
        description: `Make sure "${producedBy.previousNode}" links its output items to its input items, or use $('${target}').first() / .all()`,
      });
    }
    let lastError: unknown;
    for (const pair of candidates) {
      const inputIndex = pair.input ?? 0;
      const source = run.source[inputIndex] ?? null;
      if (!source) continue;
      const parentItems = this.nodeOutputItems(source.previousNode, source.previousNodeOutput ?? 0, source.previousNodeRun);
      const parentItem = parentItems?.[pair.item];
      if (!parentItem) continue;
      try {
        return this.tracePairedItem(target, parentItem, source, depth + 1);
      } catch (error) {
        lastError = error;
      }
    }
    if (lastError) throw lastError;
    throw new WorkflowError("paired_item_unavailable", `Cannot find the item of "${target}" that belongs to the current item`);
  }

  private singleInputPair(run: NodeRun): PairedItem[] {
    const source = run.source[0];
    if (!source) return [];
    const items = this.nodeOutputItems(source.previousNode, source.previousNodeOutput ?? 0, source.previousNodeRun);
    return items?.length === 1 ? [{ item: 0 }] : [];
  }

  /** What an expression of `node` sees for item `itemIndex`: its inputs, other nodes' output, paired items, `$customData`. */
  forItem(node: WorkflowNode, inputs: (Item[] | null)[], entry: StackEntry, itemIndex: number): ExpressionDataSource {
    const firstInput = Math.max(0, inputs.findIndex((items) => items !== null));
    const current = () => inputs[firstInput]?.[itemIndex];
    const requireNode = (name: string) => {
      if (!this.sources.graph.nodes.has(name)) throw new WorkflowError("node_not_found", `Referenced node "${name}" does not exist`);
    };
    const paired = (name: string, index?: number): Item | undefined => {
      requireNode(name);
      if (!this.sources.runData()[name]?.length) {
        throw new WorkflowError("paired_item_unavailable", `Referenced node "${name}" has not been executed`, {
          description: `"${name}" must run before "${node.name}"`,
        });
      }
      const start = index === undefined ? current() : inputs[firstInput]?.[index];
      if (!start) return undefined;
      return this.tracePairedItem(name, start, entry.source[firstInput] ?? null);
    };
    return {
      currentItem: current,
      inputItems: (inputIndex) => inputs[inputIndex] ?? [],
      nodeItems: (name, branch, runIndex) => {
        requireNode(name);
        return this.nodeOutputItems(name, branch ?? 0, runIndex);
      },
      pairedItem: paired,
      isExecuted: (name) => Boolean(this.sources.runData()[name]?.length),
      params: (name) => {
        const target = name ? this.sources.graph.nodes.get(name) : node;
        if (!target) throw new WorkflowError("node_not_found", `Referenced node "${name}" does not exist`);
        const type = this.sources.registry.get(target.type);
        return type ? withDefaults(type.definition.properties, target.parameters) : target.parameters;
      },
      nodeContext: (name) => {
        requireNode(name);
        // A node's own keys start with "_"; the rest is public (n8n's `$('Loop').context`).
        const out: Record<string, unknown> = {};
        for (const [key, value] of Object.entries(this.sources.nodeContexts()[name] ?? {})) {
          if (!key.startsWith("_")) out[key] = value;
        }
        return out;
      },
      prevNode: () => {
        const source = entry.source[firstInput];
        return source ? { name: source.previousNode, outputIndex: source.previousNodeOutput ?? 0, runIndex: source.previousNodeRun ?? 0 } : undefined;
      },
      agent: () => {
        const agentNode = this.nearestUpstream(node.name, "pi.agent");
        if (!agentNode) return undefined;
        try {
          return paired(agentNode)?.json;
        } catch {
          return this.nodeOutputItems(agentNode)?.[0]?.json;
        }
      },
      customDataGet: (key) => (key === undefined ? { ...this.sources.customData } : this.sources.customData[key]),
      customDataSet: (key, value) => {
        if (!(key in this.sources.customData) && Object.keys(this.sources.customData).length >= MAX_CUSTOM_DATA_KEYS) {
          throw new WorkflowError("invalid_parameter", `customData holds at most ${MAX_CUSTOM_DATA_KEYS} keys`);
        }
        this.sources.customData[key] = value.slice(0, 255);
      },
    };
  }

  private nearestUpstream(start: string, type: string): string | undefined {
    const seen = new Set<string>([start]);
    let frontier = [start];
    while (frontier.length) {
      const next: string[] = [];
      for (const name of frontier) {
        for (const edge of this.sources.graph.parents.get(name) ?? []) {
          if (seen.has(edge.node)) continue;
          seen.add(edge.node);
          const candidate = this.sources.graph.nodes.get(edge.node);
          if (candidate?.type === type && this.sources.runData()[candidate.name]?.length) return candidate.name;
          next.push(edge.node);
        }
      }
      frontier = next;
    }
    return undefined;
  }
}
