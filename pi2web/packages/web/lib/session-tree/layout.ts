// The sidebar rows on screen: offsets, a group's rows as one block for drag and drop, the visible window of the
// virtualizer, and revealing a session's row.

import { getSessionFamily } from "../sessions/session-family";
import type { ProjectMovePosition } from "@pi2web/shared/ui-state";
import {
  type RecentSection,
  type SessionTreeInput,
  SIDEBAR_ROW_HEIGHTS,
  type SidebarLayout,
  type SidebarProject,
  type SidebarRow,
} from "./types";
import { familyProjectKey, isFamilyArchived, isFamilyPinned } from "./families";
import { recentSectionOf } from "./build";

/** Prefix sums of row heights: length rows.length + 1, offsets[0] = 0. */
export function getRowOffsets(rows: readonly SidebarRow[], layout: SidebarLayout): number[] {
  const heights = SIDEBAR_ROW_HEIGHTS[layout];
  const offsets = new Array<number>(rows.length + 1);
  offsets[0] = 0;
  for (let index = 0; index < rows.length; index++) {
    offsets[index + 1] = offsets[index] + heights[rows[index].kind];
  }
  return offsets;
}

/**
 * One project group as it is laid out: from its header row to the bottom of
 * its last row (its sessions, "show more", the empty note). `gapAbove` and
 * `gapBelow` are the spacer rows that part it from what is next to it: the
 * pinned section above the first, another group, the footer below the last.
 * Two neighbours share the spacer between them.
 */
export interface GroupBlock { key: string; pinned: boolean; top: number; bottom: number; gapAbove: number; gapBelow: number }

/** A row that belongs to the group above it. */
function isGroupMemberRow(row: SidebarRow): boolean {
  return row.kind === "group-more" || row.kind === "group-empty" || (row.kind === "session" && row.context === "group");
}

/** The group blocks of `rows`, top to bottom. */
export function groupBlocks(rows: readonly SidebarRow[], offsets: readonly number[]): GroupBlock[] {
  const blocks: GroupBlock[] = [];
  let index = 0;
  while (index < rows.length) {
    const row = rows[index];
    if (row.kind !== "group") {
      index++;
      continue;
    }
    let above = index;
    while (above > 0 && rows[above - 1].kind === "spacer") above--;
    let end = index + 1;
    while (end < rows.length && isGroupMemberRow(rows[end])) end++;
    let below = end;
    while (below < rows.length && rows[below].kind === "spacer") below++;
    blocks.push({
      key: row.project.key,
      pinned: row.project.pinned,
      top: offsets[index],
      bottom: offsets[end],
      gapAbove: offsets[index] - offsets[above],
      gapBelow: offsets[below] - offsets[end],
    });
    index = end;
  }
  return blocks;
}

/** Where a dragged group would go: next to `anchorKey`, with its drop line at `lineY` (content coordinates). */
export interface GroupDrop { anchorKey: string; position: ProjectMovePosition; lineY: number }

/** The line's 6px dot is centred on it: this low, at the top of the list, it is still whole. */
const DROP_LINE_MIN_Y = 3;

/**
 * The drop target for a group dragged to content position `y`. Only the
 * dragged group's band counts (a drag never crosses from pinned projects to
 * the others), so a pointer above the band (the pinned section) means its
 * top and one below it (the footer) its bottom. The dragged block goes
 * before the first other block whose middle is below `y`. Null when that is
 * where it already is, or the band has no other group. Works from the rows
 * and offsets alone: collapsed groups, "show more" and rows not mounted
 * count as laid out. The line sits in the middle of the spacer it marks
 * (between two groups, after the pinned section or before the footer), and
 * never so high that its dot leaves the list.
 */
export function groupDropAt(blocks: readonly GroupBlock[], draggedKey: string, y: number): GroupDrop | null {
  const dragged = blocks.find((block) => block.key === draggedKey);
  if (!dragged) return null;
  const band = blocks.filter((block) => block.pinned === dragged.pinned);
  const from = band.indexOf(dragged);
  const others = band.filter((block) => block !== dragged);
  if (others.length === 0) return null;
  const to = others.filter((block) => (block.top + block.bottom) / 2 < y).length;
  if (to === from) return null;
  const last = others[others.length - 1];
  const lineY = Math.max(DROP_LINE_MIN_Y, to < others.length ? others[to].top - others[to].gapAbove / 2 : last.bottom + last.gapBelow / 2);
  return to > 0
    ? { anchorKey: others[to - 1].key, position: "after", lineY }
    : { anchorKey: others[0].key, position: "before", lineY };
}

/**
 * Move up / Move down in a group's menu: the move that swaps `key` with its
 * neighbour in its band (`projects` in group order). Null at the band's edge.
 */
export function adjacentProjectMove(
  projects: readonly SidebarProject[],
  key: string,
  direction: "up" | "down",
): { anchorKey: string; position: ProjectMovePosition } | null {
  const project = projects.find((item) => item.key === key);
  if (!project) return null;
  const band = projects.filter((item) => item.pinned === project.pinned);
  const index = band.indexOf(project);
  const neighbour = band[direction === "up" ? index - 1 : index + 1];
  if (!neighbour) return null;
  return { anchorKey: neighbour.key, position: direction === "up" ? "before" : "after" };
}

const UNMEASURED_VIEWPORT_HEIGHT = 600;

/**
 * Indices to render: rows intersecting [scrollTop - overscanPx,
 * scrollTop + viewportHeight + overscanPx] (an unmeasured viewport of 0 counts
 * as 600px), plus every valid index in `keepMounted`. Sorted and unique.
 */
export function getVisibleRowIndices(
  offsets: readonly number[],
  scrollTop: number,
  viewportHeight: number,
  overscanPx: number,
  keepMounted: readonly number[] = [],
): number[] {
  const count = Math.max(0, offsets.length - 1);
  const top = Number.isFinite(scrollTop) ? Math.max(0, scrollTop) : 0;
  const height = Number.isFinite(viewportHeight) && viewportHeight > 0 ? viewportHeight : UNMEASURED_VIEWPORT_HEIGHT;
  const overscan = Number.isFinite(overscanPx) && overscanPx > 0 ? overscanPx : 0;
  const windowStart = top - overscan;
  const windowEnd = top + height + overscan;

  // First row whose bottom edge is below windowStart.
  let low = 0;
  let high = count;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (offsets[mid + 1] > windowStart) high = mid;
    else low = mid + 1;
  }
  const first = low;

  // First row whose top edge is at or past windowEnd; the range ends before it.
  low = first;
  high = count;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (offsets[mid] >= windowEnd) high = mid;
    else low = mid + 1;
  }
  const end = low;

  const indices: number[] = [];
  for (let index = first; index < end; index++) indices.push(index);
  if (keepMounted.length === 0) return indices;

  const extra = keepMounted.filter((index) => Number.isInteger(index) && index >= 0 && index < count && (index < first || index >= end));
  if (extra.length === 0) return indices;
  return [...new Set([...indices, ...extra])].sort((a, b) => a - b);
}

/**
 * The scrollTop that brings row `index` into a viewport of `viewportHeight`
 * now scrolled to `scrollTop`: centred when it is partly or wholly out of
 * view, null when it is already in view (or there is no such row). With
 * `block` "start" the row goes to the top unless it is there already (the
 * browser clamps a list too short to put it there). With "nearest" a row
 * partly in view moves only as far as it takes to show it whole (its top
 * first when it is taller than the viewport): a click on a row cut by an
 * edge never moves it from under the pointer by half the list.
 */
export function revealScrollTop(
  offsets: readonly number[],
  index: number,
  scrollTop: number,
  viewportHeight: number,
  block?: "start" | "nearest",
): number | null {
  if (!Number.isInteger(index) || index < 0 || index >= offsets.length - 1) return null;
  const top = offsets[index];
  const bottom = offsets[index + 1];
  if (block === "start") return top === scrollTop ? null : top;
  if (top >= scrollTop && bottom <= scrollTop + viewportHeight) return null;
  if (block === "nearest" && bottom > scrollTop && top < scrollTop + viewportHeight) {
    return top < scrollTop || bottom - top > viewportHeight ? top : bottom - viewportHeight;
  }
  return Math.max(0, top - Math.max(0, (viewportHeight - (bottom - top)) / 2));
}

/** Where the main tree shows a session's row (locateSessionRow()). */
export interface SessionRowLocation {
  rowKey: string;
  projectKey: string;
  /** The pinned section is folded over the row. */
  unfoldPinned: boolean;
  /** The row's group is folded by an explicit choice. */
  unfoldGroup: boolean;
  /** The recent list's date section folded over the row, else null. */
  unfoldRecent: RecentSection | null;
}

/**
 * Where the main tree shows a session's row: its family's row in the pinned
 * section or in its project's group, keyed as `buildSessionTree()` keys it
 * (a subagent or a side chat is its root's row), and what hides it now: the
 * pinned section folded, or the group folded on purpose. A group closed
 * only because its project is not the current one needs nothing: opening
 * a session makes its project current. In the recent list it is the row
 * under its date section, which may be folded. Null when the main tree has
 * no row for it: not in the list (a fresh session not saved yet) or archived.
 */
export function locateSessionRow(
  input: Pick<SessionTreeInput, "sessions" | "uiState" | "runningIds" | "groupExpansion" | "pinnedCollapsed" | "listMode" | "recent">,
  sessionId: string,
): SessionRowLocation | null {
  const family = getSessionFamily(input.sessions, sessionId);
  if (!family || isFamilyArchived(family, input.uiState, input.runningIds)) return null;
  const projectKey = familyProjectKey(family);
  if (isFamilyPinned(family, input.uiState, input.runningIds)) {
    return { rowKey: `session:pinned:${family.root.id}`, projectKey, unfoldPinned: input.pinnedCollapsed, unfoldGroup: false, unfoldRecent: null };
  }
  const recent = input.listMode === "recent" ? input.recent : undefined;
  if (recent) {
    const section = recentSectionOf(family, input.runningIds, recent.today);
    return { rowKey: `session:recent:${family.root.id}`, projectKey, unfoldPinned: false, unfoldGroup: false, unfoldRecent: recent.collapsed.has(section) ? section : null };
  }
  const unfoldGroup = Object.hasOwn(input.groupExpansion, projectKey) && input.groupExpansion[projectKey] === false;
  return { rowKey: `session:group:${family.root.id}`, projectKey, unfoldPinned: false, unfoldGroup, unfoldRecent: null };
}

/** A reveal request is dropped once its row has missed this many rows updates, or this long after it was made. */
export const REVEAL_MAX_MISSES = 3;

export const REVEAL_EXPIRY_MS = 3000;

/** How many rows updates have missed one reveal request's row so far. */
export interface RevealMisses { id: number; misses: number }

/**
 * One look at the rows for a reveal request (SessionTreeReveal in
 * components/SessionTree.tsx): "reveal" when its row is there, "wait" for the
 * next rows update, "drop" when it is older than REVEAL_EXPIRY_MS (found or
 * not: a row that turns up later, for another reason, is not scrolled to) or
 * its row has now missed REVEAL_MAX_MISSES updates. `misses` is the count
 * so far, kept for this id only; the next one comes back with the verdict.
 */
export function revealStep(
  misses: RevealMisses | null,
  request: { id: number; at: number },
  found: boolean,
  now: number,
): { misses: RevealMisses; action: "reveal" | "wait" | "drop" } {
  const current = misses?.id === request.id ? misses : { id: request.id, misses: 0 };
  // Written so an unreadable time counts as too old.
  if (!(now - request.at <= REVEAL_EXPIRY_MS)) return { misses: current, action: "drop" };
  if (found) return { misses: current, action: "reveal" };
  const next = { id: request.id, misses: current.misses + 1 };
  return { misses: next, action: next.misses >= REVEAL_MAX_MISSES ? "drop" : "wait" };
}
