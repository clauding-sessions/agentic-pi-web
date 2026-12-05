// A project's header in the sidebar's tree, and its archive view's header.
import { memo, useEffect, useRef } from "react";
import type { GroupDragHandlers } from "@/hooks/useGroupDrag";
import { useI18n } from "@/hooks/useI18n";
import type { SidebarRow } from "@/lib/session-tree/types";
import { MAX_PROJECT_NAME_LENGTH } from "@pi2web/shared/ui-state";
import type { SessionTreeHandlers } from "../SessionTree";
import { ActivitySummary, DeviceLabel } from "../SessionTreeBadges";
import { ChevronIcon, MoreIcon, PinIcon, PlusIcon } from "../SidebarIcons";
import { RenameInput } from "./RowEditors";

/**
 * A project's header: its toggle (chevron, device, name, pin, and while
 * folded what runs in it), "+" for a new session and ⋯. It can be dragged
 * within its band, or be the field for the project's display name.
 */
export const GroupRowView = memo(function GroupRowView({
  row,
  top,
  height,
  menuOpen,
  renaming,
  canDrag,
  dragPhase,
  drag,
  handlers,
}: {
  row: Extract<SidebarRow, { kind: "group" }>;
  top: number;
  height: number;
  /** The group's ⋯ menu is open. */
  menuOpen: boolean;
  /** The header is a field for the project's display name. */
  renaming: boolean;
  /** Its band has another group to move it past. */
  canDrag: boolean;
  /** This group is picked up by a long-press, or being dragged. */
  dragPhase: "armed" | "dragging" | null;
  drag: GroupDragHandlers;
  handlers: SessionTreeHandlers;
}) {
  const { t } = useI18n();
  const { project, expanded } = row;
  const rowRef = useRef<HTMLDivElement>(null);
  const className = [
    "session-tree-row session-tree-group",
    project.current ? "is-current" : "",
    menuOpen ? "is-active" : "",
    dragPhase === "armed" ? "is-drag-armed" : "",
  ].filter(Boolean).join(" ");

  // Once a long-press has picked the group up, the finger's moves must not
  // scroll the list. That takes a touchmove listener that is not passive
  // (React's onTouchMove is) and is in place before the touch starts: added
  // later, the browser has already taken the gesture for a scroll. It sits on
  // the header alone, so only touches that start on one wait for it.
  useEffect(() => {
    const element = rowRef.current;
    if (!canDrag || !element) return;
    const onTouchMove = (event: TouchEvent) => drag.onTouchMove(event);
    element.addEventListener("touchmove", onTouchMove, { passive: false });
    return () => element.removeEventListener("touchmove", onTouchMove);
  }, [canDrag, drag]);

  // Seeded with the name shown. The field counts UTF-16 units, the server
  // code points: whatever fits the field, the server takes.
  if (renaming) {
    return (
      <div ref={rowRef} className={`${className} is-renaming`} style={{ top, height }} data-row-key={row.key}>
        <RenameInput
          initialValue={project.name}
          label={t("sidebar.projectName")}
          maxLength={MAX_PROJECT_NAME_LENGTH}
          onCommit={(value) => handlers.current.onRenameProjectCommit(project, value)}
          onCancel={() => handlers.current.onRenameProjectCancel()}
        />
      </div>
    );
  }

  return (
    <div
      ref={rowRef}
      className={className}
      style={{ top, height }}
      data-row-key={row.key}
      onPointerDown={canDrag ? (event) => drag.onPointerDown(event, project.key) : undefined}
    >
      <button
        type="button"
        className="session-tree-group-toggle"
        aria-expanded={expanded}
        title={project.root}
        onClick={(event) => handlers.current.onToggleGroup(project.key, event.altKey)}
      >
        {/* A section header, not one more row: the chevron leads in a
            column of its own, so the name starts where the session titles
            below it do and every header's chevron lines up. */}
        <ChevronIcon size={12} strokeWidth={3} className={`session-tree-chevron${expanded ? " is-open" : ""}`} />
        <DeviceLabel project={project} t={t} />
        <span className="session-tree-group-name">{project.name}</span>
        {project.pinned && <PinIcon size={10} className="session-tree-group-pin" label={t("sidebar.pinnedProject")} />}
        {!expanded && <ActivitySummary running={row.running} awaiting={row.awaiting} unread={row.unread} t={t} />}
      </button>
      <span className="session-tree-group-actions">
        <button
          type="button"
          className="session-tree-group-action"
          aria-label={t("sidebar.newSessionInProject", { name: project.name })}
          title={t("sidebar.newSessionInProject", { name: project.name })}
          onClick={(event) => {
            event.stopPropagation();
            handlers.current.onGroupNew(project);
          }}
        >
          <PlusIcon size={13} />
        </button>
        <button
          type="button"
          className={`session-tree-group-action${menuOpen ? " is-active" : ""}`}
          aria-label={t("sidebar.projectActions", { name: project.name })}
          title={t("sidebar.projectActions", { name: project.name })}
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          onClick={(event) => {
            event.stopPropagation();
            handlers.current.onGroupMenu(project, event.currentTarget);
          }}
        >
          <MoreIcon size={13} />
        </button>
      </span>
    </div>
  );
});

/**
 * An archive view's project header: a main group's header (chevron, name;
 * the current project in `--text`) with its count, and ⋯ for the project's
 * archived sessions. No "+", no pin, no drag: the archive keeps no order.
 */
export const ArchiveGroupRowView = memo(function ArchiveGroupRowView({
  row,
  top,
  height,
  menuOpen,
  handlers,
}: {
  row: Extract<SidebarRow, { kind: "archive-group" }>;
  top: number;
  height: number;
  menuOpen: boolean;
  handlers: SessionTreeHandlers;
}) {
  const { t } = useI18n();
  const { project, expanded } = row;
  const className = [
    "session-tree-row session-tree-group session-tree-archive-group",
    project.current ? "is-current" : "",
    menuOpen ? "is-active" : "",
  ].filter(Boolean).join(" ");
  return (
    <div className={className} style={{ top, height }} data-row-key={row.key}>
      <button
        type="button"
        className="session-tree-group-toggle"
        aria-expanded={expanded}
        title={project.root}
        onClick={(event) => handlers.current.onToggleArchiveGroup?.(project.key, event.altKey)}
      >
        <ChevronIcon size={12} strokeWidth={3} className={`session-tree-chevron${expanded ? " is-open" : ""}`} />
        <DeviceLabel project={project} t={t} />
        <span className="session-tree-group-name">{project.name}</span>
        <span className="session-tree-archive-group-count">· {row.count}</span>
      </button>
      <span className="session-tree-group-actions">
        <button
          type="button"
          className={`session-tree-group-action${menuOpen ? " is-active" : ""}`}
          aria-label={t("sidebar.archivedProjectActions", { name: project.name })}
          title={t("sidebar.archivedProjectActions", { name: project.name })}
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          onClick={(event) => {
            event.stopPropagation();
            handlers.current.onArchiveGroupMenu?.(project, event.currentTarget);
          }}
        >
          <MoreIcon size={13} />
        </button>
      </span>
    </div>
  );
});
