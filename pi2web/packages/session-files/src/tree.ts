// A session's tree for the branch navigator: pi's getTree() over the entries
// (labels resolved, children oldest first), then made shallow for the
// response: single-child chains are contracted into the next node that is a
// root, a branch point or a leaf, with a short preview of where the branch
// goes. `summary` drops every body. Iterative throughout: a linear session is
// one chain thousands of entries deep. Ported from Pi Web's lib/project-tree.ts.
import { withoutMessageSignatures } from "@pi2web/shared/message-signatures";
import type { SessionEntry } from "./files.ts";

/** The navigator still walks the tree recursively: deeper nodes are flattened. */
export const MAX_PROJECTED_TREE_DEPTH = 200;
const MAX_PREVIEW = 40;

export interface BranchPreview {
  role?: "user" | "assistant";
  text: string;
}

export interface TreeNode {
  entry: SessionEntry;
  children: TreeNode[];
  label?: string;
  labelTimestamp?: string;
  compressedEntryIds?: string[];
  branchPreview?: BranchPreview;
}

export interface SummaryTreeNode {
  entry: { id: string; parentId: string | null; type: string; timestamp: string };
  children: SummaryTreeNode[];
  compressedEntryIds?: string[];
  branchPreview?: BranchPreview;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const time = (entry: SessionEntry) => (typeof entry.timestamp === "string" ? Date.parse(entry.timestamp) : NaN) || 0;

/** pi's SessionManager.getTree(): an orphan is a root; the latest label of an entry wins, an empty one clears it. */
export function buildTree(entries: SessionEntry[]): TreeNode[] {
  const labels = new Map<string, { label: string; timestamp?: string }>();
  for (const entry of entries) {
    if (entry.type !== "label" || typeof entry.targetId !== "string") continue;
    if (typeof entry.label === "string" && entry.label) labels.set(entry.targetId, { label: entry.label, ...(entry.timestamp ? { timestamp: entry.timestamp } : {}) });
    else labels.delete(entry.targetId);
  }
  const nodes = new Map<string, TreeNode>();
  for (const entry of entries) {
    const label = labels.get(entry.id);
    nodes.set(entry.id, { entry, children: [], ...(label ? { label: label.label, ...(label.timestamp ? { labelTimestamp: label.timestamp } : {}) } : {}) });
  }
  const roots: TreeNode[] = [];
  for (const entry of entries) {
    const node = nodes.get(entry.id);
    if (!node) continue;
    const parent = entry.parentId && entry.parentId !== entry.id ? nodes.get(entry.parentId) : undefined;
    if (parent) parent.children.push(node);
    else roots.push(node);
  }
  const stack = [...roots];
  for (let node = stack.pop(); node; node = stack.pop()) {
    node.children.sort((a, b) => time(a.entry) - time(b.entry));
    stack.push(...node.children);
  }
  return roots;
}

function appendPreview(current: string, value: unknown): string {
  if (typeof value !== "string" || current.length > MAX_PREVIEW) return current;
  const normalized = value.replace(/\s+/g, " ").trim();
  if (!normalized) return current;
  const prefix = current + (current ? " " : "");
  if (prefix.length >= MAX_PREVIEW + 1) return prefix.slice(0, MAX_PREVIEW + 1);
  return prefix + normalized.slice(0, MAX_PREVIEW + 1 - prefix.length);
}

function previewOf(entry: SessionEntry): BranchPreview | undefined {
  const message = entry.message;
  if (entry.type !== "message" || !isRecord(message) || typeof message.role !== "string" || message.role === "system") return undefined;
  let text = "";
  let hasImage = false;
  if (typeof message.content === "string") text = appendPreview(text, message.content);
  else if (Array.isArray(message.content)) {
    for (const block of message.content as unknown[]) {
      if (!isRecord(block)) continue;
      if (block.type === "image") hasImage = true;
      if (block.type === "text") text = appendPreview(text, block.text);
      if (text.length > MAX_PREVIEW) break;
    }
  }
  if (text.length > MAX_PREVIEW) {
    const last = text.charCodeAt(MAX_PREVIEW - 1);
    text = `${text.slice(0, last >= 0xd800 && last <= 0xdbff ? MAX_PREVIEW - 1 : MAX_PREVIEW)}…`;
  } else if (!text) text = hasImage ? "[image]" : message.role === "assistant" ? "[assistant]" : "message";
  return { ...(message.role === "user" || message.role === "assistant" ? { role: message.role } : {}), text };
}

/** The shallow tree for the response; see the file comment. */
export function projectTree(nodes: TreeNode[]): TreeNode[] {
  const keep = new Set<TreeNode>();
  const roots = new Set(nodes);
  const seen = new Set<TreeNode>();
  const walk = [...nodes];
  for (let node = walk.pop(); node; node = walk.pop()) {
    if (seen.has(node)) continue;
    seen.add(node);
    if (roots.has(node) || node.children.length !== 1) keep.add(node);
    walk.push(...node.children);
  }
  const clone = (node: TreeNode, compressedEntryIds?: string[], branchPreview?: BranchPreview): TreeNode => {
    const message = node.entry.type === "message" ? withoutMessageSignatures(node.entry.message) : node.entry.message;
    return {
      ...node,
      entry: message === node.entry.message ? node.entry : { ...node.entry, message },
      children: [],
      ...(compressedEntryIds?.length ? { compressedEntryIds } : {}),
      ...(branchPreview ? { branchPreview } : {}),
    };
  };
  const projectedRoots = nodes.map((node) => clone(node, undefined, previewOf(node.entry)));
  const tasks = nodes.flatMap((source, i) => {
    const projected = projectedRoots[i];
    return projected ? [{ source, projected, depth: 1 }] : [];
  });

  /** Past the depth cap, the kept descendants hang flat under one node. */
  const flatten = (source: TreeNode, parent: TreeNode) => {
    const pending: { node: TreeNode; compressed: string[]; preview?: BranchPreview | undefined }[] = [{ node: source, compressed: [] }];
    const done = new Set<TreeNode>();
    for (let item = pending.pop(); item; item = pending.pop()) {
      const { node, compressed, preview } = item;
      if (done.has(node)) continue;
      done.add(node);
      const nextPreview = preview ?? previewOf(node.entry);
      if (keep.has(node)) parent.children.push(clone(node, compressed, nextPreview));
      for (let i = node.children.length - 1; i >= 0; i--) {
        const child = node.children[i];
        if (child) pending.push(keep.has(node) ? { node: child, compressed: [] } : { node: child, compressed: [...compressed, node.entry.id], preview: nextPreview });
      }
    }
  };

  for (let task = tasks.pop(); task; task = tasks.pop()) {
    const { source, projected, depth } = task;
    for (const sourceChild of source.children) {
      if (depth >= MAX_PROJECTED_TREE_DEPTH) {
        flatten(sourceChild, projected);
        continue;
      }
      let child = sourceChild;
      const compressed: string[] = [];
      let preview = previewOf(child.entry);
      for (let only = child.children[0]; !keep.has(child) && child.children.length === 1 && only; only = child.children[0]) {
        compressed.push(child.entry.id);
        child = only;
        preview ??= previewOf(child.entry);
      }
      if (!keep.has(child)) continue;
      const projectedChild = clone(child, compressed, preview);
      projected.children.push(projectedChild);
      tasks.push({ source: child, projected: projectedChild, depth: depth + 1 });
    }
  }
  return projectedRoots;
}

/** The navigation fields only: no message, image, tool output or thinking leaves through it. */
export function toSummaryTree(nodes: readonly TreeNode[]): SummaryTreeNode[] {
  const roots: SummaryTreeNode[] = [];
  const stack: { input: TreeNode; into: SummaryTreeNode[] }[] = [...nodes].reverse().map((input) => ({ input, into: roots }));
  for (let frame = stack.pop(); frame; frame = stack.pop()) {
    const { input, into } = frame;
    const summary: SummaryTreeNode = {
      entry: { id: input.entry.id, parentId: input.entry.parentId ?? null, type: input.entry.type, timestamp: input.entry.timestamp ?? "" },
      children: [],
      ...(input.compressedEntryIds?.length ? { compressedEntryIds: input.compressedEntryIds } : {}),
      ...(input.branchPreview ? { branchPreview: input.branchPreview } : {}),
    };
    into.push(summary);
    for (let i = input.children.length - 1; i >= 0; i--) {
      const child = input.children[i];
      if (child) stack.push({ input: child, into: summary.children });
    }
  }
  return roots;
}
