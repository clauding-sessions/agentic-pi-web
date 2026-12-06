/**
 * Flat row model of the sidebar's session tree (lib/session-tree/): its types and sizes here; families.ts (pin,
 * archive, projects, expansion), show-more.ts, build.ts (the rows), archive.ts, layout.ts (offsets, drops, the
 * visible window, reveal).
 *
 * Every project is a collapsible group of session families; pinned families
 * move to one global section above the groups, archived families leave the
 * tree for the archive view. The component renders `rows` with a virtualizer
 * over per-kind heights (`getRowOffsets` + `getVisibleRowIndices`), so every
 * decision about what is shown lives here, pure and testable.
 *
 * Pin and archive flags are keyed by the family ROOT session id. An archived
 * family returns on its own when the root session gets a newer message
 * (`root.modified`, not `latestModified`: subagent activity alone does not
 * bring it back) or while any member is running.
 *
 * Groups keep the stored project order (`projectOrder`): activity never moves
 * a project that has a place in it. Pinned projects come first, then the
 * rest; in each band the projects without a place come first.
 *
 * The recent list (`listMode: "recent"`) shows the same pinned section, then
 * every project's other families in one list, newest first, under date
 * sections, the running families on top (recentSectionOf(), pushRecentRows()).
 */

import type { SessionFamily } from "../sessions/session-family";
import type { SessionUiState } from "@pi2web/shared/ui-state";
import type { SessionInfo } from "../types";

export type SidebarLayout = "desktop" | "mobile";

/** Families grouped by project (the default), or one list across projects, newest first. */
export type SidebarListMode = "projects" | "recent";

/** The recent list's date sections, top to bottom. */
export type RecentSection = "today" | "yesterday" | "week" | "earlier";

export const RECENT_SECTIONS: readonly RecentSection[] = ["today", "yesterday", "week", "earlier"];

export type SidebarRowKind =
  | "pinned-header" | "session" | "pinned-more" | "group" | "group-more" | "group-empty"
  | "recent-header" | "spacer" | "footer-open" | "footer-archived" | "archive-group"
  | "workflow-runs" | "workflow-runs-all" | "device";

/**
 * The sidebar's two row sizes, app/globals.css's --row-height and
 * --row-height-compact ("mobile" is the touch layout: a phone or a coarse
 * pointer, the CSS tokens' query).
 */
export const ROW_SIZES: Record<SidebarLayout, { regular: number; compact: number }> = {
  desktop: { regular: 28, compact: 24 },
  mobile: { regular: 44, compact: 44 },
};

function rowHeightsFor({ regular, compact }: { regular: number; compact: number }): Record<SidebarRowKind, number> {
  return { "pinned-header": regular, session: regular, "pinned-more": compact, group: regular, "group-more": compact, "group-empty": regular, "recent-header": regular, spacer: 8, "footer-open": regular, "footer-archived": regular, "archive-group": regular, "workflow-runs": regular, "workflow-runs-all": compact, device: regular };
}

/**
 * Per-kind row heights: one rhythm. Session rows, the section headers (a
 * project's, the pinned section's, a date's, the archive's projects), the empty
 * group's note and the footer are the regular size; "show more" is compact. A
 * spacer opens the list and parts the pinned section from the groups, one
 * group from the next and the groups from the footer.
 */
export const SIDEBAR_ROW_HEIGHTS: Record<SidebarLayout, Record<SidebarRowKind, number>> = {
  desktop: rowHeightsFor(ROW_SIZES.desktop),
  mobile: rowHeightsFor(ROW_SIZES.mobile),
};

export const GROUP_VISIBLE_LIMIT = 6;

export const PINNED_VISIBLE_LIMIT = 8;

/** How many more families each "show more" click reveals. */
export const SHOW_MORE_STEP = 20;

/** `moreShown` entry for the pinned section's "show more". */
export const PINNED_MORE_KEY = "pinned";

/**
 * `name` is what the sidebar shows: the user's display name for the project
 * (`customName`, from its group menu's Rename…), else its folder's name.
 */
/** `device`: the remote PC whose folder this is (T12.4); the group sits under the PC's own header row. */
export interface SidebarProject { key: string; root: string; name: string; customName: string | null; pinned: boolean; current: boolean; device?: SidebarDevice }

/** A remote PC in the sidebar (T12.4/2): its id, name, and whether it is connected. */
export interface SidebarDevice { id: string; name: string; online: boolean }

/** `disconnected`: a remote session whose PC is out of reach; pi works on there. */
export interface SidebarFamilyStatus { running: boolean; awaiting: boolean; unread: boolean; selected: boolean; transient: boolean; disconnected?: boolean }

/** Where a session row is: the pinned section, its project's group, the recent list, the archive view. */
export type SessionRowContext = "pinned" | "group" | "recent" | "archive";

// A folded header's counts follow its rows' right column: a family awaiting
// input counts as awaiting, not running.
export type SidebarRow =
  | { kind: "pinned-header"; key: "pinned-header"; count: number; collapsed: boolean; running: number; awaiting: number; unread: number }
  | { kind: "session"; key: string; family: SessionFamily; context: SessionRowContext; project: SidebarProject; status: SidebarFamilyStatus }
  | { kind: "pinned-more"; key: "pinned-more"; hidden: number; canShowLess: boolean; nextShown: number }
  | { kind: "group"; key: string; project: SidebarProject; expanded: boolean; running: number; awaiting: number; unread: number }
  // A remote PC's header over its folders' groups (T12.4/2); `count` is its folders.
  | { kind: "device"; key: `device:${string}`; device: SidebarDevice; count: number; expanded: boolean; running: number; awaiting: number; unread: number }
  | { kind: "group-more"; key: string; projectKey: string; hidden: number; canShowLess: boolean; nextShown: number }
  | { kind: "group-empty"; key: string; project: SidebarProject }
  | { kind: "recent-header"; key: `recent:${RecentSection}`; section: RecentSection; count: number; collapsed: boolean; running: number; awaiting: number; unread: number }
  | { kind: "spacer"; key: "top-spacer" | "pinned-spacer" | "footer-spacer" | `group-spacer:${string}` | `recent-spacer:${RecentSection}` }
  | { kind: "footer-open"; key: "footer-open" }
  | { kind: "footer-archived"; key: "footer-archived"; count: number }
  | { kind: "archive-group"; key: string; project: SidebarProject; count: number; expanded: boolean }
  // [agentic-fork] A project's workflow sessions (agent runs, builder), folded into one header.
  | { kind: "workflow-runs"; key: `workflow-runs:${string}`; projectKey: string; count: number; expanded: boolean; running: number; awaiting: number; unread: number }
  // [agentic-fork] More workflow sessions than the header shows: a link to Workflows › Executions.
  | { kind: "workflow-runs-all"; key: `workflow-runs-all:${string}`; projectKey: string; hidden: number };

export interface SessionTreeInput {
  /** The full catalog (allSessions), subagents included. */
  sessions: readonly SessionInfo[];
  uiState: SessionUiState;
  runningIds: ReadonlySet<string>;
  /** Members parked on an extension's blocking dialog, a subset of runningIds (/api/agent/running). */
  awaitingIds?: ReadonlySet<string>;
  /** Remote sessions open here whose PC is out of reach (/api/agent/running). */
  disconnectedIds?: ReadonlySet<string>;
  unreadIds: ReadonlySet<string>;
  selectedSessionId: string | null;
  /** projectFor(selectedCwd); shown as a group even without sessions. */
  currentProject: { key: string; root: string } | null;
  /**
   * Explicit user choices (from prefs) over the groups kept open for the
   * page (effectiveGroupExpansion); see isGroupExpanded.
   */
  groupExpansion: Readonly<Record<string, boolean>>;
  /** Families revealed beyond the base limit by "show more", per projectKey or PINNED_MORE_KEY. */
  moreShown: Readonly<Record<string, number>>;
  pinnedCollapsed: boolean;
  /** "projects" when omitted. */
  listMode?: SidebarListMode;
  /** The recent list's inputs: see RecentListInput. */
  recent?: RecentListInput;
  /** [agentic-fork] Projects whose "Workflow runs" header is open (folded by default). */
  workflowRunsExpanded?: ReadonlySet<string>;
  /** Remote PCs (device ids) whose header is folded (open by default). */
  devicesCollapsed?: ReadonlySet<string>;
}

/** [agentic-fork] Shown at most in a project's open "Workflow runs" (06-pi-agent.md §10). */
export const WORKFLOW_RUNS_VISIBLE_LIMIT = 20;

/** [agentic-fork] A family started by a workflow: an agent node's run or the builder. */
export function isWorkflowFamily(family: SessionFamily): boolean {
  return family.root.relation?.kind === "workflow";
}

/**
 * What the recent list needs besides the catalog and the flags. `today` is
 * the start of the viewer's local day (startOfLocalDay()), so the sections
 * follow the viewer's calendar.
 */
export interface RecentListInput {
  today: number;
  /** Sections folded to their header. */
  collapsed: ReadonlySet<RecentSection>;
}

export interface SessionTreeModel {
  rows: SidebarRow[];
  /** Projects in group order. */
  projects: SidebarProject[];
  /** Archived families across all projects. */
  archivedCount: number;
  /**
   * Shown projects without a place in `projectOrder`, per band, top to
   * bottom: a move saves its band's ones first, so it lands where it was seen.
   */
  unorderedKeysByBand: { pinned: string[]; other: string[] };
  /**
   * Of those, the ones the sidebar saves on its own, top to bottom: pinned
   * projects, and projects with a saved (not transient) live family. Not the
   * current project while it has none, nor a project of transient sessions
   * only: either may never get a file.
   */
  projectKeysToRecord: string[];
}

/**
 * A request to bring one row into view, made by the parent after a change
 * that puts it somewhere the user may not be looking (the row of a session
 * just opened, however it was opened; a moved group). Until it is handled
 * the row is kept mounted. It is handled once:
 * scrolled to when its row is in the rows, or dropped (revealStep(): its row
 * missed REVEAL_MAX_MISSES rows updates, or it is older than
 * REVEAL_EXPIRY_MS), so it never fires later, when that row shows up for
 * another reason (its group expanded minutes after). Either way the tree
 * calls onRevealHandled(id), and the parent drops the request: kept, a tree
 * mounted again (search results replace it while a query is typed) would
 * take it for a new one.
 */
export interface SessionTreeReveal {
  /** Unique: a new number for every request. */
  id: number;
  /** When it was made (Date.now()). */
  at: number;
  /** Any row's key: a session row, a group header. */
  rowKey: string;
  /**
   * "start": the row goes to the top (a group header with its rows below it);
   * "nearest": a row partly in view scrolls only as far as it takes to show
   * it whole; else centred when out of view (revealScrollTop()).
   */
  block?: "start" | "nearest";
  /**
   * Also focus the row's first control once it is on the page: when focus has
   * fallen to <body>, or when this says the element that has it may give it
   * up (it is still where the request came from). Omitted: focus stays put.
   */
  takeFocusFrom?: (active: Element) => boolean;
}
