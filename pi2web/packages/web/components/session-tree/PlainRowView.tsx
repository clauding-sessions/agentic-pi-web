// The sidebar tree's rows with at most one control: the pinned and date
// section headers, a remote PC's header, "show more" / "show less", a
// project's workflow runs, an empty group, and the footer links.
import { memo } from "react";
import { Link } from "@/components/Link"; // [agentic-fork]
import { useI18n } from "@/hooks/useI18n";
import { PINNED_MORE_KEY, type RecentSection, type SidebarRow } from "@/lib/session-tree/types";
import { isRemotePath } from "@pi2web/shared/remote-ids";
import type { SessionTreeHandlers } from "../SessionTree";
import { ActivitySummary } from "../SessionTreeBadges";
import { ArchiveIcon, ChevronIcon, FolderPlusIcon } from "../SidebarIcons";

const RECENT_SECTION_LABELS = {
  today: "sidebar.recentToday",
  yesterday: "sidebar.recentYesterday",
  week: "sidebar.recentWeek",
  earlier: "sidebar.recentEarlier",
} as const satisfies Record<RecentSection, string>;

/** The rows with at most one control: section headers, "show more", footer links. */
export const PlainRowView = memo(function PlainRowView({
  row,
  top,
  height,
  handlers,
  onMoreAction,
}: {
  row: Exclude<SidebarRow, { kind: "session" | "group" | "archive-group" | "spacer" }>;
  top: number;
  height: number;
  handlers: SessionTreeHandlers;
  onMoreAction: (rowKey: string, key: string, action: "more" | "less", button: HTMLElement) => void;
}) {
  const { t } = useI18n();
  const style = { top, height };
  // A remote folder's rows sit one step in, under its PC's header (T12.4/2).
  const onDevice = "projectKey" in row && isRemotePath(row.projectKey) ? " is-on-device" : "";

  switch (row.kind) {
    case "device": {
      const { device } = row;
      const title = device.online ? device.name : `${device.name} · ${t("sidebar.remoteOffline")}`;
      return (
        <div className={`session-tree-row session-tree-pinned-header session-tree-device${device.online ? "" : " is-offline"}`} style={style} data-row-key={row.key}>
          <button type="button" className="session-tree-pinned-toggle" aria-expanded={row.expanded} title={title} onClick={() => handlers.current.onToggleDevice?.(device.id)}>
            <ChevronIcon size={12} strokeWidth={3} className={`session-tree-chevron${row.expanded ? " is-open" : ""}`} />
            <span className="session-tree-device-name">{device.name}</span>
            <span className="session-tree-pinned-count">· {row.count}</span>
            {!row.expanded && <ActivitySummary running={row.running} awaiting={row.awaiting} unread={row.unread} t={t} />}
          </button>
        </div>
      );
    }
    case "pinned-header":
    case "recent-header": {
      // A date section is a section label like the pinned one, in its look.
      const label = row.kind === "pinned-header" ? t("sidebar.pinned") : t(RECENT_SECTION_LABELS[row.section]);
      return (
        <div className="session-tree-row session-tree-pinned-header" style={style} data-row-key={row.key}>
          <button
            type="button"
            className="session-tree-pinned-toggle"
            aria-expanded={!row.collapsed}
            onClick={() => {
              if (row.kind === "pinned-header") handlers.current.onTogglePinned();
              else handlers.current.onToggleRecentSection?.(row.section);
            }}
          >
            <ChevronIcon size={12} strokeWidth={3} className={`session-tree-chevron${row.collapsed ? "" : " is-open"}`} />
            <span className="session-tree-pinned-label">{label}</span>
            <span className="session-tree-pinned-count">· {row.count}</span>
            {row.collapsed && row.running > 0 && (
              <span
                className="session-tree-pinned-dot is-running"
                role="img"
                title={t("sidebar.agentRunning")}
                aria-label={`${t("sidebar.agentRunning")} (${row.running})`}
              />
            )}
            {row.collapsed && row.awaiting > 0 && (
              <span
                className="session-tree-pinned-dot is-awaiting"
                role="img"
                title={t("sidebar.agentAwaitingInput")}
                aria-label={`${t("sidebar.agentAwaitingInput")} (${row.awaiting})`}
              />
            )}
            {row.collapsed && row.unread > 0 && (
              <span
                className="session-tree-pinned-dot is-unread"
                role="img"
                title={t("sidebar.newSessionActivity")}
                aria-label={`${t("sidebar.newSessionActivity")} (${row.unread})`}
              />
            )}
          </button>
        </div>
      );
    }
    case "pinned-more":
    case "group-more": {
      const moreKey = row.kind === "pinned-more" ? PINNED_MORE_KEY : row.projectKey;
      return (
        <div className={`session-tree-row session-tree-more${onDevice}`} style={style} data-row-key={row.key}>
          {row.hidden > 0 && (
            <button
              type="button"
              className="session-tree-more-toggle"
              data-more-action="more"
              onClick={(event) => onMoreAction(row.key, moreKey, "more", event.currentTarget)}
            >
              {t("sidebar.showMore", { count: row.hidden })}
            </button>
          )}
          {row.canShowLess && (
            <button
              type="button"
              className="session-tree-more-toggle"
              data-more-action="less"
              onClick={(event) => onMoreAction(row.key, moreKey, "less", event.currentTarget)}
            >
              {t("sidebar.showLess")}
            </button>
          )}
        </div>
      );
    }
    // [agentic-fork] A project's workflow sessions, folded: a section header like the pinned one.
    case "workflow-runs":
      return (
        <div className={`session-tree-row session-tree-pinned-header session-tree-workflow-runs${onDevice}`} style={style} data-row-key={row.key}>
          <button
            type="button"
            className="session-tree-pinned-toggle"
            aria-expanded={row.expanded}
            onClick={() => handlers.current.onToggleWorkflowRuns?.(row.projectKey)}
          >
            <ChevronIcon size={12} strokeWidth={3} className={`session-tree-chevron${row.expanded ? " is-open" : ""}`} />
            <span className="session-tree-pinned-label">{t("workflows.sidebar.runs")}</span>
            <span className="session-tree-pinned-count">· {row.count}</span>
            {!row.expanded && row.running > 0 && (
              <span className="session-tree-pinned-dot is-running" role="img" title={t("sidebar.agentRunning")} aria-label={`${t("sidebar.agentRunning")} (${row.running})`} />
            )}
            {!row.expanded && row.awaiting > 0 && (
              <span className="session-tree-pinned-dot is-awaiting" role="img" title={t("sidebar.agentAwaitingInput")} aria-label={`${t("sidebar.agentAwaitingInput")} (${row.awaiting})`} />
            )}
          </button>
        </div>
      );
    // [agentic-fork] The rest of a project's workflow sessions live in Workflows › Executions.
    case "workflow-runs-all":
      return (
        <div className={`session-tree-row session-tree-group-more${onDevice}`} style={style} data-row-key={row.key}>
          <Link className="session-tree-more-toggle" href="/workflows/executions">{t("workflows.sidebar.allInExecutions", { count: row.hidden })}</Link>
        </div>
      );
    case "group-empty":
      return (
        <div className={`session-tree-row session-tree-group-empty${row.project.device ? " is-on-device" : ""}`} style={style} data-row-key={row.key}>
          <span className="session-tree-group-empty-label">{t("sidebar.noLiveSessions")}</span>
          {!row.project.pinned && (
            <button
              type="button"
              className="session-tree-more-toggle"
              onClick={() => handlers.current.onPinEmptyGroup(row.project)}
            >
              {t("sidebar.pinToKeep")}
            </button>
          )}
        </div>
      );
    case "footer-open":
      return (
        <div className="session-tree-row session-tree-footer" style={style} data-row-key={row.key}>
          <button
            type="button"
            className="session-tree-footer-button"
            onClick={(event) => handlers.current.onOpenOtherProject(event.currentTarget)}
          >
            <FolderPlusIcon size={12} />
            <span className="session-tree-footer-label">{t("sidebar.openOtherProject")}</span>
          </button>
        </div>
      );
    case "footer-archived":
      return (
        <div className="session-tree-row session-tree-footer" style={style} data-row-key={row.key}>
          <button type="button" className="session-tree-footer-button" onClick={() => handlers.current.onOpenArchive()}>
            <ArchiveIcon size={12} />
            <span className="session-tree-footer-label">{t("sidebar.archivedCount", { count: row.count })}</span>
            <ChevronIcon size={10} className="session-tree-footer-chevron" />
          </button>
        </div>
      );
  }
});
