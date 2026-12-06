// The debug panel's server columns: totals in the head, the pages it serves and its sessions, grouped like the sidebar.

import { Fragment, type ReactNode } from "react";
import type { DebugSessionDetail, DebugSnapshotResponse } from "@/lib/debug/debug-types";
import { FolderIcon } from "@/components/SidebarIcons";
import {
  DEBUG_SOURCE_KIND_KEYS,
  type DebugServerClock,
  formatAgo,
  formatCountdown,
  formatDebugDuration,
  shortDebugId,
} from "@/lib/debug/format";
import type { DebugPageReading } from "@/lib/debug/poller";
import {
  DEBUG_STATUS_KEYS,
  debugHolderLabel,
  type DebugViewContext,
  joinParts as join,
  thisPageFirst,
} from "@/lib/debug/display";
import type { DebugSessionGroup } from "@/lib/debug/sessions";
import { BadgeRun, ClientIcons, Glyph, StatusSlot } from "./DebugMarks";
import { type CurrentRowExtras, DetailBadges, detailStatus, SessionDetail, SessionRow, startsTitle } from "./SessionDetail";

export function ServerHead({ reply, ctx }: { reply: DebugSnapshotResponse | null; ctx: DebugViewContext }) {
  const { t, clock } = ctx;
  const title = <span className="debug-section-title">{t("debug.section.server")}</span>;
  if (!reply || !clock) {
    return (
      <div className="debug-col-head debug-server-head">
        {title}
        <span>{t("debug.poll.waiting")}</span>
      </div>
    );
  }
  const global = reply.server;
  const wrappers = t("debug.global.wrappersValue", { ...global.wrappers });
  const timers = `${t("debug.global.timers")}: ${t("debug.global.timersValue", {
    idle: global.idleTimeoutMs > 0 ? formatDebugDuration(global.idleTimeoutMs, t) : t("debug.server.idleDisabled"),
    heartbeat: formatDebugDuration(global.heartbeatMs, t),
  })}\n${wrappers}`;
  const watchesLabel = `${t("debug.global.fileWatches")}: ${global.fileWatches}`;
  const starting = global.wrappers.starting;
  return (
    <div className="debug-col-head debug-server-head">
      {title}
      <span className="debug-server-item" title={timers}>
        <Glyph kind="server" />
        <span>{`${t("debug.global.uptime")} ${formatDebugDuration(clock.age(global.startedAt), t)}`}</span>
      </span>
      {/* Wrappers still starting: the status slot's dashed ring each, as on the rows. */}
      {starting > 0 && (
        <span className="debug-run" role="img" aria-label={wrappers} title={wrappers}>
          {Array.from({ length: Math.min(starting, 4) }, (_, index) => (
            <span key={index} className="debug-status"><span className="debug-status-ring is-starting" /></span>
          ))}
          {starting > 4 && <span className="debug-run-more">{`+${starting - 4}`}</span>}
        </span>
      )}
      <BadgeRun
        text={t("debug.box.file")}
        items={Array.from({ length: global.fileWatches }, () => ({ tone: "muted" as const, title: watchesLabel }))}
        cap={4}
        label={watchesLabel}
      />
      {/* [agentic-fork] The workflow manager (docs/specs/workflows/12-security-ops.md §8.6). */}
      {global.workflows && (() => {
        const wf = global.workflows;
        const text = t("debug.workflows.value", { status: wf.status, running: wf.running, queued: wf.queued, waiting: wf.waiting });
        const title = [
          `${t("debug.workflows.label")}: ${text}`,
          wf.lockOwnerPid !== undefined ? t("debug.workflows.lock", { pid: wf.lockOwnerPid }) : null,
          t("debug.workflows.active", { workflows: wf.activeWorkflows, webhooks: wf.webhookRoutes }),
          `${t("debug.workflows.db")}: ${Math.round(wf.dbSizeBytes / 1024)} KB`,
          ...wf.nextDue.map((due) => `${t("debug.workflows.next")}: ${due.workflowId} ${formatCountdown(clock.remaining(Date.parse(due.nextDueAt)), t)}`),
        ].filter(Boolean).join("\n");
        return <span className="debug-server-item" title={title}><span>{`${t("debug.workflows.label")} ${text}`}</span></span>;
      })()}
    </div>
  );
}

/**
 * The pages holding the server's event streams, one row each: who it is (browser and system
 * marks and words, its reported address), which page, and how many SSE connections it holds of
 * every kind (the agent's, file watches'; each takes one of the browser's), with the
 * server's total in the head. This page first, on the current row's tint. What a page is lives
 * here once rather than in every badge of every session it holds.
 */
export function PageList({ reply, ctx }: { reply: DebugSnapshotResponse | null; ctx: DebugViewContext }) {
  const { t, myHolder } = ctx;
  if (!reply) return null;
  const { pages, sseTotal } = reply.server;
  if (sseTotal === 0 && pages.length === 0) return null;
  const holders = thisPageFirst(pages, myHolder);
  return (
    <div className="debug-pages">
      <div className="debug-page-row debug-list-head">
        <span className="debug-pages-title">{`${t("debug.pages.title")} ${holders.length}`}</span>
        <span className="debug-page-count">{`SSE ${t("debug.global.streamTotal", { count: sseTotal })}`}</span>
      </div>
      {holders.map((entry, index) => {
        const mine = entry.holder !== null && entry.holder === myHolder;
        const page = debugHolderLabel(entry.holder, myHolder, t);
        const count = entry.agent + entry.fileWatch;
        // By kind, as the page's own meter counts them.
        const kinds = join([
          entry.agent > 0 && `${t(DEBUG_SOURCE_KIND_KEYS.agent)} ${entry.agent}`,
          entry.fileWatch > 0 && `${t(DEBUG_SOURCE_KIND_KEYS["file-watch"])} ${entry.fileWatch}`,
        ]);
        return (
          <div
            key={`${entry.holder ?? ""}:${index}`}
            className={`debug-page-row${mine ? " is-current" : ""}`}
            title={join([page, entry.client, entry.address, `SSE ${count}`, kinds])}
          >
            <span className="debug-page-icons"><ClientIcons client={entry.client} /></span>
            <span className={`debug-page-client${entry.client ? "" : " is-dim"}`}>{entry.client ?? t("debug.pages.unknownClient")}</span>
            <span className="debug-page-address">{entry.address ?? "—"}</span>
            {/* "this page", or another page's short id: the column says the rest. */}
            <span className="debug-page-holder">{mine ? t("debug.holder.thisPage") : entry.holder !== null ? shortDebugId(entry.holder) : t("debug.holder.none")}</span>
            <span className="debug-page-count">{count}</span>
          </div>
        );
      })}
    </div>
  );
}

export function SessionList({ reply, detail, groups, targetSessionId, sources, ctx }: {
  reply: DebugSnapshotResponse | null;
  /** The chat's session in full: its row shows the holders the summaries lack, its details below. */
  detail: DebugSessionDetail | null;
  groups: readonly DebugSessionGroup[] | null;
  targetSessionId: string | null;
  sources: DebugPageReading["sources"];
  ctx: DebugViewContext;
}) {
  const { t, clock } = ctx;
  if (!reply || !clock || !groups) return <div className="debug-empty">{t("debug.poll.waiting")}</div>;
  const listed = detail !== null && groups.some((group) => group.rows.some((row) => row.current && row.id === detail.sessionId));
  // Above the groups: no chat, an answer still about another one, or a chat the server holds
  // nothing for, which has no row to sit under.
  let lead: ReactNode = null;
  if (!targetSessionId) lead = <div className="debug-empty">{t("debug.server.noSession")}</div>;
  else if (!detail) lead = <div className="debug-empty">{t("debug.poll.waiting")}</div>;
  else if (!listed) lead = <UnlistedCurrent detail={detail} clock={clock} ctx={ctx} />;
  return (
    <div className="debug-list">
      {lead}
      {groups.length === 0 && !(detail && !listed) && <div className="debug-empty">{t("debug.none")}</div>}
      {/* What the rows' columns are: the badges and the countdown say nothing on their own. */}
      {groups.length > 0 && (
        <div className="debug-row debug-list-head" aria-hidden="true">
          <span />
          <span>{t("debug.sessions.head.session")}</span>
          <span className="debug-list-head-holders">{t("debug.sessions.head.holders")}</span>
          <span className="debug-list-head-idle">{t("debug.server.idle")}</span>
        </div>
      )}
      {groups.map((group) => (
        <div key={group.key} className="debug-group">
          <div className="debug-group-head">
            {group.name !== null && <FolderIcon size={11} />}
            <span className="debug-group-name">{group.name ?? t("debug.sessions.unlisted")}</span>
            <span className="debug-group-count">{group.rows.filter((row) => row.summary !== null).length}</span>
          </div>
          {group.rows.map((row) => {
            const mine = row.current && detail?.sessionId === row.id ? detail : null;
            return (
              <Fragment key={row.id}>
                <SessionRow
                  row={row}
                  sources={sources}
                  idleTimeoutMs={reply.server.idleTimeoutMs}
                  clock={clock}
                  ctx={ctx}
                  current={mine ? currentRowExtras(mine, clock, ctx) : undefined}
                />
                {mine && <SessionDetail detail={mine} clock={clock} ctx={ctx} />}
              </Fragment>
            );
          })}
        </div>
      ))}
    </div>
  );
}

function currentRowExtras(detail: DebugSessionDetail, clock: DebugServerClock, ctx: DebugViewContext): CurrentRowExtras {
  const { t } = ctx;
  const ago = (at: number) => formatAgo(clock.age(at), t);
  const idle = detail.wrapper?.idle ?? null;
  const lifecycle = detail.lifecycle;
  return {
    badges: <DetailBadges detail={detail} clock={clock} ctx={ctx} />,
    idleTitle: idle && idle.nextCheckAt !== null ? join([
      `${t("debug.server.idle")} ${formatDebugDuration(clock.remaining(idle.nextCheckAt), t)}`,
      idle.timeoutMs > 0 && t("debug.server.idleTimeout", { time: formatDebugDuration(idle.timeoutMs, t) }),
      idle.lastResetAt !== null && t("debug.server.idleReset", { time: ago(idle.lastResetAt) }),
      t(idle.forcedByStop ? "debug.server.idleForced" : "debug.server.idleHint"),
    ]) : undefined,
    startsTitle: lifecycle && lifecycle.starts > 1 ? startsTitle(lifecycle, ago, t) : undefined,
  };
}

/** The chat when the server holds no wrapper or stream for it: its row on its own, its state below. */
function UnlistedCurrent({ detail, clock, ctx }: { detail: DebugSessionDetail; clock: DebugServerClock; ctx: DebugViewContext }) {
  const { t, titleOf } = ctx;
  const name = titleOf(detail.sessionId) ?? shortDebugId(detail.sessionId);
  const status = detailStatus(detail);
  return (
    <div className="debug-group">
      <div className="debug-row is-current has-detail is-placeholder" title={t("debug.sessions.current")}>
        <span className="debug-row-status"><StatusSlot state={status} label={t(DEBUG_STATUS_KEYS[status])} /></span>
        <span className="debug-row-title"><span className="debug-row-name">{name}</span></span>
      </div>
      <SessionDetail detail={detail} clock={clock} ctx={ctx} unlisted />
    </div>
  );
}
