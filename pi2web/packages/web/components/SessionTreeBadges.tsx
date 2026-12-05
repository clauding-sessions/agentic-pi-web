"use client";

// Small parts of the sidebar's group headers (components/SessionTree.tsx): a
// folded group's activity counts, also a project's badge in the project menus,
// and a remote PC's name before its folder's name (T12.4).
import type { SidebarProject } from "@/lib/session-tree";
import { SpinnerIcon } from "./SidebarIcons";

/** A remote PC's name before its folder's group name (T12.4), dimmed while the PC is out of reach. */
export function DeviceLabel({ project, t }: { project: SidebarProject; t: (key: string) => string }) {
  if (!project.device) return null;
  const { name, online } = project.device;
  return (
    <span className={`session-tree-group-device${online ? "" : " is-offline"}`} title={online ? name : `${name} · ${t("sidebar.remoteOffline")}`}>
      {name}
    </span>
  );
}

/**
 * Spinner + count, amber dot + count (awaiting input) and dot + count; the
 * label carries the count for screen readers. Also a project's badge in the
 * project menus (ProjectWorktreePicker), which counts no awaiting.
 */
export function ActivitySummary({ running, awaiting = 0, unread, t }: { running: number; awaiting?: number; unread: number; t: (key: string) => string }) {
  if (running === 0 && awaiting === 0 && unread === 0) return null;
  return (
    <span className="session-tree-summary">
      {running > 0 && (
        <span
          className="session-tree-summary-running"
          role="img"
          title={t("sidebar.agentRunning")}
          aria-label={`${t("sidebar.agentRunning")} (${running})`}
        >
          <SpinnerIcon size={10} />
          {running}
        </span>
      )}
      {awaiting > 0 && (
        <span
          className="session-tree-summary-awaiting"
          role="img"
          title={t("sidebar.agentAwaitingInput")}
          aria-label={`${t("sidebar.agentAwaitingInput")} (${awaiting})`}
        >
          <span className="session-tree-summary-dot is-awaiting" />
          {awaiting}
        </span>
      )}
      {unread > 0 && (
        <span
          className="session-tree-summary-unread"
          role="img"
          title={t("sidebar.newSessionActivity")}
          aria-label={`${t("sidebar.newSessionActivity")} (${unread})`}
        >
          <span className="session-tree-summary-dot" />
          {unread}
        </span>
      )}
    </span>
  );
}
