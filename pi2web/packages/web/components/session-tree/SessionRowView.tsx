// A session family's row in the sidebar's tree: its title (a fork's suffix
// kept whole), branch and the one status worth showing, as a link to the
// session; archive or restore and ⋯ beside it; or, in its place, its rename
// field or delete confirmation.
import { memo, type ReactNode } from "react";
import { useI18n } from "@/hooks/useI18n";
import { formatRelativeTime, formatShortRelativeTime } from "@/lib/i18n/format";
import { isImeKey } from "@/lib/browser/ime";
import { writeSessionDrag } from "@/lib/chat-input/session-drag";
import { isPlainActivation, sessionDeepLink } from "@/lib/navigation/session-links";
import { deleteConfirmTitle, sessionRowTitle } from "@/lib/session-tree/title";
import type { SidebarLayout, SidebarRow } from "@/lib/session-tree/types";
import { elementMenuAnchor } from "@/lib/session-sidebar/sidebar-menu-placement";
import { splitForkSuffix } from "@pi2web/shared/session-fork-name";
import type { SessionTreeHandlers } from "../SessionTree";
import { ArchiveIcon, BranchIcon, MoreIcon, RestoreIcon, SpinnerIcon } from "../SidebarIcons";
import { DeleteConfirm, RenameInput } from "./RowEditors";

type SessionRow = Extract<SidebarRow, { kind: "session" }>;

export const SessionRowView = memo(function SessionRowView({
  row,
  layout,
  top,
  height,
  now,
  renaming,
  confirming,
  menuOpen,
  handlers,
}: {
  row: SessionRow;
  layout: SidebarLayout;
  top: number;
  height: number;
  now: number;
  renaming: boolean;
  confirming: boolean;
  menuOpen: boolean;
  handlers: SessionTreeHandlers;
}) {
  const { locale, t } = useI18n();
  const { family, context, status } = row;
  const root = family.root;
  const title = sessionRowTitle(root);
  const nowDate = new Date(now);
  const className = [
    "session-tree-row session-tree-session",
    status.selected ? "is-selected" : "",
    status.running ? "is-running" : "",
    context === "archive" ? "is-archived" : "",
    context === "group" && row.project.device ? "is-on-device" : "",
    menuOpen ? "is-menu-open" : "",
    confirming ? "is-confirming" : "",
    renaming ? "is-renaming" : "",
  ].filter(Boolean).join(" ");

  if (confirming) {
    return (
      <div
        className={className}
        style={{ top, height }}
        data-row-key={row.key}
        onKeyDown={(event) => {
          if (event.key !== "Escape" || isImeKey(event)) return;
          event.preventDefault();
          event.stopPropagation();
          handlers.current.onDeleteCancel();
        }}
      >
        <DeleteConfirm
          label={t("sidebar.deleteSession", { title: deleteConfirmTitle(title) })}
          deleteLabel={t("sidebar.delete")}
          cancelLabel={t("sidebar.cancel")}
          onConfirm={(event) => {
            event.stopPropagation();
            handlers.current.onDeleteConfirm(family, event);
          }}
          onCancel={(event) => {
            event.stopPropagation();
            handlers.current.onDeleteCancel();
          }}
        />
      </div>
    );
  }

  if (renaming) {
    return (
      <div className={className} style={{ top, height }} data-row-key={row.key}>
        <RenameInput
          initialValue={title}
          label={t("sidebar.rename")}
          onCommit={(value) => handlers.current.onRenameCommit(family, value)}
          onCancel={() => handlers.current.onRenameCancel()}
        />
      </div>
    );
  }

  const branch = root.isWorktree && root.branch ? root.branch : null;
  // A fork named by the sidebar's Fork: the ellipsis cuts its title before
  // the suffix that tells it from its source, never the suffix.
  const forkTitle = root.name && root.relation?.kind === "fork" ? splitForkSuffix(root.name) : null;
  const details = root.detailsPending ? "…" : t("sidebar.messagesCount", { count: root.messageCount });
  // Rows outside their project's group name it: the status dots take the
  // place of the name in the right column, so the tooltip says it too.
  const projectPart = context === "pinned" || context === "recent" ? `${row.project.name} · ` : "";
  const tooltip = `${title}\n${projectPart}${details} · ${formatRelativeTime(root.modified, locale, nowDate)}${branch ? ` · ⑂ ${branch}` : ""}`;

  // The right column says the one thing worth knowing: awaiting input, else
  // running, else unread, else when (a pinned or recent row names its project
  // instead).
  // An archived row shows its family's time like every row, never the archive
  // time: an old session archived today read as "just now" (#1351).
  // Nothing sits before the title, so it gets the room.
  let meta: ReactNode;
  let metaState = "";
  let metaTitle: string | undefined;
  if (status.disconnected) {
    // A remote PC out of reach: pi works on there, and the row says so in the spinner's place.
    meta = <span className="session-tree-disconnected" role="img" aria-label={t("sidebar.remoteDisconnected")} />;
    metaState = " is-disconnected";
    metaTitle = t("sidebar.remoteDisconnected");
  } else if (status.awaiting) {
    // The run is parked on a dialog only the user can answer: the same slot as
    // the spinner, in the unread dot's shape, in warning amber. The tooltip says
    // which of the two it is, since the row keeps its running actions.
    meta = <span className="session-tree-awaiting" role="img" aria-label={t("sidebar.agentAwaitingInput")} />;
    metaState = " is-awaiting";
    metaTitle = t("sidebar.agentAwaitingInput");
  } else if (status.running) {
    meta = <SpinnerIcon size={12} label={t("sidebar.agentRunning")} />;
    metaState = " is-running";
    metaTitle = t("sidebar.agentRunning");
  } else if (status.unread) {
    meta = <span className="session-tree-unread" role="img" aria-label={t("sidebar.newSessionActivity")} />;
    metaState = " is-unread";
    metaTitle = t("sidebar.newActivity");
  } else if (context === "pinned" || context === "recent") {
    meta = <span className="session-tree-project">{row.project.name}</span>;
  } else {
    meta = formatShortRelativeTime(family.latestModified, locale, nowDate);
  }

  // Archive (or restore) one click away: desktop only, never for a running
  // family, which would come straight back.
  const quickAction = layout === "desktop" && (context === "archive" || !status.running);

  const mainContent = (
    <>
      {forkTitle ? (
        <span className="session-tree-title has-fork-suffix">
          <span className="session-tree-title-base">{forkTitle.base}</span>
          <span className="session-tree-title-suffix">{forkTitle.suffix}</span>
        </span>
      ) : (
        <span className="session-tree-title">{title}</span>
      )}
      {branch && (
        <span className="session-tree-branch">
          <BranchIcon size={10} className="session-tree-branch-icon" />
          {branch}
        </span>
      )}
      <span className={`session-tree-meta${metaState}`} title={metaTitle}>{meta}</span>
    </>
  );

  return (
    <div
      className={className}
      style={{ top, height }}
      data-row-key={row.key}
      draggable={!status.transient}
      onDragStart={(event) => writeSessionDrag(event.dataTransfer, root)}
      onClick={() => handlers.current.onSelectFamily(family)}
      onContextMenu={(event) => handlers.current.onRowContextMenu(row, event)}
    >
      {status.transient ? (
        // No file yet: a link would open a session no other tab can load.
        <button type="button" className="session-tree-main" title={tooltip} aria-current={status.selected ? "true" : undefined}>
          {mainContent}
        </button>
      ) : (
        // A real link, so middle-click, Ctrl/Cmd-click and the browser's own
        // gestures open the session in another tab. A plain click (or Enter)
        // stays here and selects it as before; never `target`, which would
        // send plain clicks away too.
        <a
          className="session-tree-main"
          href={sessionDeepLink(root.id)}
          title={tooltip}
          aria-current={status.selected ? "true" : undefined}
          onClick={(event) => {
            // The row's handler must not select it again, nor on a modified click.
            event.stopPropagation();
            if (!isPlainActivation(event)) return;
            event.preventDefault();
            handlers.current.onSelectFamily(family);
          }}
        >
          {mainContent}
        </a>
      )}
      {!status.transient && (
        <span className="session-tree-actions">
          {quickAction && (context === "archive" ? (
            <button
              type="button"
              className="session-tree-action session-tree-quick-action"
              aria-label={t("sidebar.restore")}
              title={t("sidebar.restore")}
              onClick={(event) => {
                event.stopPropagation();
                handlers.current.onRestoreFamily(family);
              }}
            >
              <RestoreIcon size={13} />
            </button>
          ) : (
            <button
              type="button"
              className="session-tree-action session-tree-quick-action"
              aria-label={t("sidebar.archive")}
              title={t("sidebar.archive")}
              onClick={(event) => {
                event.stopPropagation();
                handlers.current.onArchiveFamily(family);
              }}
            >
              <ArchiveIcon size={13} />
            </button>
          ))}
          <button
            type="button"
            className={`session-tree-action session-tree-more-action${menuOpen ? " is-active" : ""}`}
            aria-label={t("sidebar.moreActions")}
            title={t("sidebar.moreActions")}
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            onClick={(event) => {
              event.stopPropagation();
              const button = event.currentTarget;
              handlers.current.onOpenRowMenu(row, elementMenuAnchor(button, "end"), button);
            }}
          >
            <MoreIcon size={14} />
          </button>
        </span>
      )}
    </div>
  );
});
