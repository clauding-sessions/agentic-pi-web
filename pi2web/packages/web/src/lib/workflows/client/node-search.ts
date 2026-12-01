// [agentic-fork] Node Creator search and categories (09-ui.md §4). Fuzzy ranking: an exact or
// prefix match on the name first, then a word start, then letters in order (subsequence).

import type { NodeGroup, NodeTypeDescription } from "../node-types";

export type CreatorCategory = "trigger" | "agent" | "flow" | "transform" | "action" | "human" | "core";

export const CREATOR_CATEGORIES: readonly CreatorCategory[] = ["agent", "flow", "transform", "action", "human", "core"];

export function categoryOf(description: NodeTypeDescription): CreatorCategory | null {
  const groups = description.group as NodeGroup[];
  if (description.isTrigger || groups.includes("trigger")) return "trigger";
  if (groups.includes("subnode")) return null;
  for (const group of ["agent", "human", "flow", "transform", "action", "core"] as const) {
    if (groups.includes(group)) return group;
  }
  return "core";
}

function subsequenceScore(needle: string, haystack: string): number {
  let position = 0;
  let gaps = 0;
  for (const char of needle) {
    const found = haystack.indexOf(char, position);
    if (found === -1) return 0;
    gaps += found - position;
    position = found + 1;
  }
  return Math.max(1, 20 - gaps);
}

function scoreText(query: string, text: string): number {
  const lower = text.toLowerCase();
  if (lower === query) return 100;
  if (lower.startsWith(query)) return 80;
  if (lower.split(/[^a-z0-9]+/).some((word) => word.startsWith(query))) return 60;
  if (lower.includes(query)) return 40;
  return subsequenceScore(query, lower);
}

export function scoreNodeType(query: string, description: NodeTypeDescription): number {
  const needle = query.trim().toLowerCase();
  if (!needle) return 1;
  const name = scoreText(needle, description.displayName);
  const aliases = Math.max(0, ...description.aliases.map((alias) => scoreText(needle, alias) - 5));
  const text = description.description.toLowerCase().includes(needle) ? 30 : 0;
  return Math.max(name, aliases, text);
}

export function searchNodeTypes(query: string, types: readonly NodeTypeDescription[], filter?: (type: NodeTypeDescription) => boolean): NodeTypeDescription[] {
  return types
    .filter((type) => (filter ? filter(type) : categoryOf(type) !== null))
    .map((type) => ({ type, score: scoreNodeType(query, type) }))
    .filter((entry) => entry.score > 0)
    .sort((left, right) => right.score - left.score || left.type.displayName.localeCompare(right.type.displayName))
    .map((entry) => entry.type);
}

/** Default node name for a new node: the display name without a trailing qualifier ("Edit Fields (Set)" → "Edit Fields"). */
export function defaultNodeName(description: NodeTypeDescription): string {
  return description.displayName.replace(/\s*\([^)]*\)\s*$/, "").replace(/,.*$/, "").trim() || description.displayName;
}
