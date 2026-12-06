// The sessions tab's tree: the pinned section, every project as a group of
// session families (or the recent list's date sections), and the footer
// links, or the archive view's rows. It renders the flat rows of
// lib/session-tree in one virtualized scroll and owns nothing but scroll
// position, viewport size, which row has focus and a group being dragged
// (hooks/useGroupDrag.ts); every decision (what is shown, what is open, what
// is being renamed, where a group goes) comes in through props, so a row
// scrolled out of view loses no state. The rows are in components/session-tree/.
import {
  useCallback,
  useMemo,
  useRef,
  useState,
  type FocusEvent as ReactFocusEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  type RefObject,
} from "react";
import type { SessionFamily } from "@/lib/sessions/session-family";
import type { ProjectMovePosition } from "@pi2web/shared/ui-state";
import { getRowOffsets, getVisibleRowIndices } from "@/lib/session-tree/layout";
import type { RecentSection, SessionTreeReveal, SidebarLayout, SidebarProject, SidebarRow } from "@/lib/session-tree/types";
import { useGroupDrag } from "@/hooks/useGroupDrag";
import { useI18n } from "@/hooks/useI18n";
import { useNow } from "@/hooks/useNow";
import { useScrollbarVisibility } from "@/hooks/useScrollbarVisibility";
import { useRowFocusRequest, useSessionTreeReveal } from "@/hooks/useSessionTreeReveal";
import { useSessionTreeViewport } from "@/hooks/useSessionTreeViewport";
import type { SidebarMenuAnchor } from "@/lib/session-sidebar/sidebar-menu-placement";
import { ChevronIcon, PinIcon } from "./SidebarIcons";
import { ArchiveGroupRowView, GroupRowView } from "./session-tree/GroupRowViews";
import { PlainRowView } from "./session-tree/PlainRowView";
import { SessionRowView } from "./session-tree/SessionRowView";

type SessionRow = Extract<SidebarRow, { kind: "session" }>;

export interface SessionTreeProps {
  rows: SidebarRow[];
  layout: SidebarLayout;
  /** Shown above the footer rows when there are no session/group rows; null = none. */
  emptyLabel: string | null;
  /** Shows t("sidebar.loading") instead of rows. */
  loading: boolean;
  error: string | null;
  renamingRootId: string | null;
  /** The project whose group header is a name field (its menu's Rename…). */
  renamingProjectKey: string | null;
  confirmDeleteRootId: string | null;
  /** Row whose menu is open: kept mounted, its ⋯ shown pressed. A group row's key works too. */
  activeMenuRowKey: string | null;
  onSelectFamily(family: SessionFamily): void;
  /** `all` (Alt+click): every group follows this one. */
  onToggleGroup(projectKey: string, all: boolean): void;
  /** Reveal SHOW_MORE_STEP more families; key is a projectKey or PINNED_MORE_KEY. */
  onShowMore(key: string): void;
  /** Back to the base limit; key is a projectKey or PINNED_MORE_KEY. */
  onShowLess(key: string): void;
  onTogglePinned(): void;
  /** A recent list's date section header. */
  onToggleRecentSection?(section: RecentSection): void;
  /** [agentic-fork] A project's "Workflow runs" header. */
  onToggleWorkflowRuns?(projectKey: string): void;
  /** A remote PC's header (T12.4/2). */
  onToggleDevice?(deviceId: string): void;
  onArchiveFamily(family: SessionFamily): void;
  onRestoreFamily(family: SessionFamily): void;
  onOpenRowMenu(row: SessionRow, anchor: SidebarMenuAnchor, opener: HTMLElement | null): void;
  /** The sidebar dispatches the downstream event first. */
  onRowContextMenu(row: SessionRow, event: ReactMouseEvent): void;
  /** `value` is the raw input text; the caller trims and skips unchanged titles. */
  onRenameCommit(family: SessionFamily, value: string): void;
  onRenameCancel(): void;
  /** `value` is the raw input text; the caller decides what it saves. */
  onRenameProjectCommit(project: SidebarProject, value: string): void;
  onRenameProjectCancel(): void;
  onDeleteConfirm(family: SessionFamily, event: ReactMouseEvent): void;
  onDeleteCancel(): void;
  /** A group's "+": a new session in that project at once. */
  onGroupNew(project: SidebarProject): void;
  onGroupMenu(project: SidebarProject, opener: HTMLElement): void;
  /** An unpinned empty group's "Pin to keep": without sessions, only a pin keeps it listed. */
  onPinEmptyGroup(project: SidebarProject): void;
  /** An archive header's toggle; `all` (Alt+click): every archive group follows this one. */
  onToggleArchiveGroup?(projectKey: string, all: boolean): void;
  /** An archive header's ⋯: Restore all, Delete…. */
  onArchiveGroupMenu?(project: SidebarProject, opener: HTMLElement): void;
  onOpenOtherProject(opener: HTMLElement): void;
  onOpenArchive(): void;
  /** Scroll a row into view (and maybe focus it); see SessionTreeReveal. */
  reveal?: SessionTreeReveal | null;
  /** The reveal request with this id was scrolled to or dropped: the parent lets go of it. */
  onRevealHandled?(id: number): void;
  /** A group dropped next to another of its band. Without it no group can be dragged. */
  onMoveGroup?(projectKey: string, anchorKey: string, position: ProjectMovePosition): void;
}

/** The tree's props as rows read them: at event time, so memoized rows need not re-render for new callbacks. */
export type SessionTreeHandlers = RefObject<SessionTreeProps>;

/** Rows rendered beyond each edge of the viewport. */
const OVERSCAN_PX = 240;
/** How often relative times ("5m") move on while nothing else re-renders. */
const CLOCK_TICK_MS = 60_000;

export function SessionTree(props: SessionTreeProps): ReactNode {
  const {
    rows,
    layout,
    emptyLabel,
    loading,
    error,
    renamingRootId,
    renamingProjectKey,
    confirmDeleteRootId,
    activeMenuRowKey,
    reveal,
  } = props;
  const { t } = useI18n();
  const handlersRef = useRef(props);
  handlersRef.current = props;

  const treeRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const innerRef = useRef<HTMLDivElement>(null);
  const ghostRef = useRef<HTMLDivElement>(null);
  useScrollbarVisibility(scrollRef);
  const { scrollTop, viewportHeight, handleScroll, syncScrollTop } = useSessionTreeViewport(scrollRef);
  const now = useNow(CLOCK_TICK_MS);

  // Focus is tracked by row key, so a focused row stays mounted while it is
  // scrolled away (an inline rename, a keyboard user on ⋯).
  const [focusedRowKey, setFocusedRowKey] = useState<string | null>(null);
  const handleFocus = useCallback((event: ReactFocusEvent<HTMLDivElement>) => {
    const row = event.target instanceof Element ? event.target.closest("[data-row-key]") : null;
    setFocusedRowKey(row?.getAttribute("data-row-key") ?? null);
  }, []);
  const handleBlur = useCallback((event: ReactFocusEvent<HTMLDivElement>) => {
    // Moving within the tree: the next focus event names the new row.
    if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
    setFocusedRowKey(null);
  }, []);

  const offsets = useMemo(() => getRowOffsets(rows, layout), [rows, layout]);
  // A group header can be dragged to another place in its band (pinned
  // projects, or the others) when the band has another group.
  const canMoveGroups = Boolean(props.onMoveGroup);
  const groupsPerBand = useMemo(() => {
    const count = { pinned: 0, other: 0 };
    for (const row of rows) {
      if (row.kind === "group" && !row.project.device) count[row.project.pinned ? "pinned" : "other"]++;
    }
    return count;
  }, [rows]);
  const groupDrag = useGroupDrag({
    rows,
    offsets,
    layout,
    enabled: canMoveGroups && !loading,
    scrollRef,
    innerRef,
    treeRef,
    ghostRef,
    onMove: (projectKey, anchorKey, position) => handlersRef.current.onMoveGroup?.(projectKey, anchorKey, position),
  });
  const dragView = groupDrag.view;
  // The header holding the pointer stays mounted while auto-scroll moves it away.
  const draggedRowKey = dragView ? `group:${dragView.projectKey}` : null;
  const { pendingRevealKey, handleMoreAction, focusRequestRef } = useSessionTreeReveal({
    rows, offsets, scrollRef, syncScrollTop, reveal, actions: handlersRef,
  });

  const keepMounted = useMemo(() => {
    const indices: number[] = [];
    rows.forEach((row, index) => {
      if (row.key === focusedRowKey || row.key === activeMenuRowKey || row.key === pendingRevealKey || row.key === draggedRowKey) indices.push(index);
      else if (row.kind === "session" && (row.family.root.id === renamingRootId || row.family.root.id === confirmDeleteRootId)) indices.push(index);
      else if (row.kind === "group" && row.project.key === renamingProjectKey) indices.push(index);
    });
    return indices;
  }, [rows, focusedRowKey, activeMenuRowKey, pendingRevealKey, draggedRowKey, renamingRootId, renamingProjectKey, confirmDeleteRootId]);
  const visibleIndices = useMemo(
    () => (loading ? [] : getVisibleRowIndices(offsets, scrollTop, viewportHeight, OVERSCAN_PX, keepMounted)),
    [loading, offsets, scrollTop, viewportHeight, keepMounted],
  );
  useRowFocusRequest(focusRequestRef, scrollRef, visibleIndices);

  const hasTreeRows = rows.some((row) => row.kind === "session" || row.kind === "group" || row.kind === "archive-group");
  const showEmpty = !loading && !error && emptyLabel !== null && !hasTreeRows;
  // While dragging: the group's block is dimmed in place (groups never fold
  // up under the pointer), a line marks the drop, and a faded copy of the
  // header follows the pointer as a dragged file row's does (useGroupDrag
  // places it), outside the scroll box, where it cannot make room to scroll
  // into.
  const dragSource = dragView?.source ?? null;
  const dropLineY = dragView?.drop?.lineY ?? null;
  const ghostRow = dragView?.phase === "dragging"
    ? rows.find((row): row is Extract<SidebarRow, { kind: "group" }> => row.kind === "group" && row.project.key === dragView.projectKey) ?? null
    : null;
  const ghostProject = ghostRow?.project ?? null;

  return (
    <div ref={treeRef} className={`session-tree${layout === "mobile" ? " is-mobile" : ""}${ghostProject ? " is-group-dragging" : ""}`}>
      {loading && <div className="session-tree-message">{t("sidebar.loading")}</div>}
      {error && <div className="session-tree-message is-error">{error}</div>}
      {showEmpty && <div className="session-tree-message">{emptyLabel}</div>}
      <div
        ref={scrollRef}
        className="session-tree-scroll scrollbar-subtle"
        onScroll={handleScroll}
        onFocus={handleFocus}
        onBlur={handleBlur}
        onPointerDownCapture={groupDrag.onPointerDownCapture}
        onClickCapture={groupDrag.onClickCapture}
      >
        {!loading && (
          <div ref={innerRef} className="session-tree-inner" style={{ height: offsets[rows.length] }}>
            {visibleIndices.map((index) => {
              const row = rows[index];
              if (row.kind === "spacer") return null;
              const top = offsets[index];
              const height = offsets[index + 1] - top;
              const menuOpen = row.key === activeMenuRowKey;
              if (row.kind === "session") {
                return (
                  <SessionRowView
                    key={row.key}
                    row={row}
                    layout={layout}
                    top={top}
                    height={height}
                    now={now}
                    renaming={row.family.root.id === renamingRootId}
                    confirming={row.family.root.id === confirmDeleteRootId}
                    menuOpen={menuOpen}
                    handlers={handlersRef}
                  />
                );
              }
              if (row.kind === "archive-group") {
                return <ArchiveGroupRowView key={row.key} row={row} top={top} height={height} menuOpen={menuOpen} handlers={handlersRef} />;
              }
              if (row.kind === "group") {
                const renaming = row.project.key === renamingProjectKey;
                return (
                  <GroupRowView
                    key={row.key}
                    row={row}
                    top={top}
                    height={height}
                    menuOpen={menuOpen}
                    renaming={renaming}
                    // A header that is a name field is no handle to drag; a PC's folders stay under the PC.
                    canDrag={canMoveGroups && !renaming && !row.project.device && groupsPerBand[row.project.pinned ? "pinned" : "other"] > 1}
                    dragPhase={dragView?.projectKey === row.project.key ? dragView.phase : null}
                    drag={groupDrag.handlers}
                    handlers={handlersRef}
                  />
                );
              }
              return <PlainRowView key={row.key} row={row} top={top} height={height} handlers={handlersRef} onMoreAction={handleMoreAction} />;
            })}
            {dragSource && (
              <div
                className="session-tree-drag-source"
                aria-hidden="true"
                style={{ top: dragSource.top, height: dragSource.bottom - dragSource.top }}
              />
            )}
            {dropLineY !== null && <div className="session-tree-drop-line" aria-hidden="true" style={{ top: dropLineY }} />}
          </div>
        )}
      </div>
      {ghostRow && ghostProject && (
        <div ref={ghostRef} className="session-tree-row session-tree-group session-tree-drag-ghost" aria-hidden="true">
          <span className="session-tree-group-toggle">
            <ChevronIcon size={12} strokeWidth={3} className={`session-tree-chevron${ghostRow.expanded ? " is-open" : ""}`} />
            <span className="session-tree-group-name">{ghostProject.name}</span>
            {ghostProject.pinned && <PinIcon size={10} className="session-tree-group-pin" />}
          </span>
        </div>
      )}
    </div>
  );
}
