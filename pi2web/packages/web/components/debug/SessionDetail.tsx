// A session row in the debug panel and the details under the chat's own: its listeners, runs, subagents and MCP servers.

import type { ReactNode } from "react";
import type { DebugSessionDetail, DebugSessionSummary } from "@/lib/debug/debug-types";
import type { SubagentSessionStatus } from "@/lib/types";
import { StatusIcon } from "@/components/agent-switcher/AgentIcons";
import { MCP_SESSION_STATE_KEYS } from "@/lib/mcp-settings/groups";
import { sessionRowTitle } from "@/lib/session-tree/title";
import { SpinnerIcon } from "@/components/SidebarIcons";
import {
  DEBUG_RUN_STATUS_KEYS,
  type DebugServerClock,
  formatAgo,
  formatCountdown,
  formatDebugSeconds,
  shortDebugId,
  translateDebugCode,
} from "@/lib/debug/format";
import { formatBytes } from "@/lib/files/format-bytes";
import type { DebugPageReading } from "@/lib/debug/poller";
import {
  barFraction,
  DEBUG_STATUS_KEYS,
  debugHolderLabel,
  debugHolderTone,
  debugStatusState,
  type DebugStatusState,
  type DebugTone,
  type DebugViewContext,
  holderGroupLabel,
  joinParts as join,
  mcpServerTone,
  pageAgentStreamCount,
  thisPageFirst,
} from "@/lib/debug/display";
import { type DebugSessionRow, debugSessionTitle } from "@/lib/debug/sessions";
import type { Translate } from "@/lib/i18n/types";
import { type BadgeItem, BadgeRun, Bar, Chip, Dot, StatusSlot } from "./DebugMarks";

export function detailStatus(detail: DebugSessionDetail): DebugStatusState {
  const wrapper = detail.wrapper;
  if (wrapper) return debugStatusState({ awaitingInput: wrapper.awaitingInput, running: wrapper.run.running, state: wrapper.state });
  return detail.starting ? "starting" : "none";
}

/**
 * What the server holds for the chat beyond its row: its id and marks, the run's chips, its start
 * and last event and command, its subagents and MCP servers. The row above has its state, holders
 * and reap countdown.
 */
export function SessionDetail({ detail, clock, ctx, unlisted = false }: { detail: DebugSessionDetail; clock: DebugServerClock; ctx: DebugViewContext; unlisted?: boolean }) {
  const { t, titleOf } = ctx;
  const wrapper = detail.wrapper;
  const lifecycle = detail.lifecycle;
  const ago = (at: number) => formatAgo(clock.age(at), t);
  const live = wrapper !== null && !wrapper.stale;
  const closing = wrapper?.state === "closing"
    ? wrapper.closingAt !== null ? t("debug.server.closingSince", { time: ago(wrapper.closingAt) }) : t("debug.state.closing")
    : null;
  const activity = wrapper && join([
    wrapper.startedAt != null && `${t("debug.server.started")} ${ago(wrapper.startedAt)}`,
    live && wrapper.lastEvent && `${t("debug.server.lastEvent")} ${wrapper.lastEvent.type} ${ago(wrapper.lastEvent.at)}`,
    live && wrapper.lastCommand && `${t("debug.server.lastCommand")} ${wrapper.lastCommand.type} ${ago(wrapper.lastCommand.at)}`,
  ]);
  return (
    <div className="debug-detail">
      <div className="debug-detail-line">
        {titleOf(detail.sessionId) !== null && <span className="debug-detail-id">{shortDebugId(detail.sessionId)}</span>}
        {!wrapper && <span className="debug-note">{t(detail.starting ? "debug.server.starting" : "debug.server.noWrapper")}</span>}
        {/* A listed row has its own ↻ count. */}
        {unlisted && lifecycle && lifecycle.starts > 1 && (
          <span className="debug-starts" title={startsTitle(lifecycle, ago, t)}>{`↻${lifecycle.starts}`}</span>
        )}
        {closing && <Chip tone="warning">{closing}</Chip>}
        {wrapper?.chatOnly && <Chip tone="dim">{t("debug.server.chatOnly")}</Chip>}
        {wrapper?.subagent && <Chip tone="dim">{t("debug.server.subagent")}</Chip>}
        {wrapper?.stale && <Chip tone="warning">{t("debug.server.stale")}</Chip>}
        <ListenerMismatch detail={detail} t={t} />
        {live && <RunChips detail={detail} t={t} />}
        {activity && <span className="debug-line">{activity}</span>}
      </div>
      {live && <CardSubagents detail={detail} clock={clock} ctx={ctx} />}
      {live && <CardMcp detail={detail} clock={clock} ctx={ctx} />}
    </div>
  );
}

/** A wrapper whose listeners differ from the streams the server lists for it: one leaked or lost. */
function ListenerMismatch({ detail, t }: { detail: DebugSessionDetail; t: Translate }) {
  const wrapper = detail.wrapper;
  const mismatch = wrapper !== null && !wrapper.stale
    && detail.eventStreams.every((stream) => stream.connectedAt !== null)
    && wrapper.eventListeners !== detail.eventStreams.length;
  if (!mismatch || !wrapper) return null;
  return <Chip tone="warning">{`${t("debug.server.listeners")} ${wrapper.eventListeners}`}</Chip>;
}

/**
 * The chat's row in the list: one badge per event stream ("SSE") and liveness provider (its name)
 * the server holds for the session, with the holders the other rows' summaries lack: this page's
 * first and filled. Same caps as the other rows.
 */
export function DetailBadges({ detail, clock, ctx }: { detail: DebugSessionDetail; clock: DebugServerClock; ctx: DebugViewContext }) {
  const { t, myHolder } = ctx;
  const ago = (at: number) => formatAgo(clock.age(at), t);
  const streams = thisPageFirst([...detail.eventStreams].sort((a, b) => a.openedAt - b.openedAt), myHolder);
  const streamItems: BadgeItem[] = streams.map((stream) => {
    const starting = stream.connectedAt === null;
    return {
      tone: starting || stream.droppedEvents > 0 ? "warning" : debugHolderTone(stream.holder, myHolder),
      filled: stream.holder !== null && stream.holder === myHolder,
      dashed: starting,
      // Which page, then where it says it is: a browser label and an address tell pages apart.
      title: join([
        debugHolderLabel(stream.holder, myHolder, t),
        stream.client,
        stream.address,
        stream.connectedAt !== null ? t("debug.server.streamConnected", { time: ago(stream.connectedAt) }) : t("debug.server.streamStarting"),
        stream.lastWriteAt !== null && t("debug.server.lastWrite", { time: ago(stream.lastWriteAt) }),
        stream.droppedEvents > 0 && t("debug.server.dropped", { count: stream.droppedEvents }),
        stream.queuedBytes > 0 && t("debug.server.queued", { size: formatBytes(stream.queuedBytes) }),
      ]),
    };
  });
  const providers = detail.providers;
  // Names unknown (server code from before a reload): one dim badge with the generic word.
  const providerItems: BadgeItem[] = providers === null
    ? [{ tone: "dim", title: t("debug.server.providersUnknown") }]
    : providers.map((provider) => ({
      tone: provider.active === "error" ? "error" : provider.active ? "muted" : "dim",
      faded: provider.active === false,
      text: provider.name,
      title: join([
        provider.name,
        t(provider.active === "error" ? "debug.server.providerError" : provider.active ? "debug.server.providerActive" : "debug.server.providerInactive"),
        provider.byFile && t("debug.server.byFile"),
      ]),
    }));
  return (
    <>
      <BadgeRun text="SSE" items={streamItems} cap={3} label={holderGroupLabel("SSE", streams.map((stream) => stream.holder), myHolder, t)} />
      <BadgeRun
        text={t("debug.box.provider")}
        items={providerItems}
        cap={1}
        label={`${t("debug.server.providers")}: ${providers === null ? t("debug.server.providersUnknown") : providers.length}`}
      />
    </>
  );
}

/** What the run is doing, dim; what it waits on, amber. */
function RunChips({ detail, t }: { detail: DebugSessionDetail; t: Translate }) {
  const wrapper = detail.wrapper;
  if (!wrapper) return null;
  const run = wrapper.run;
  const dimChips = [
    run.streaming && t("debug.run.streaming"),
    run.promptRunning && t("debug.run.prompt"),
    run.bashRunning && t("debug.run.bash"),
    run.compacting && t("debug.run.compacting"),
    run.queuedMessages > 0 && t("debug.run.queued", { count: run.queuedMessages }),
    run.runningTools > 0 && t("debug.run.tools", { count: run.runningTools }),
    run.mutatingCommands > 0 && t("debug.run.mutating", { count: run.mutatingCommands }),
    run.replacement && t("debug.run.replacement", { kind: run.replacement }),
    wrapper.extensions === "binding" && `${t("debug.server.extensions")} ${t("debug.server.extensions.binding")}`,
  ].filter((chip): chip is string => Boolean(chip));
  const warnChips = [
    run.pendingPrompts > 0 && t("debug.run.pending", { count: run.pendingPrompts }),
    run.retrying && t("debug.run.retrying"),
    run.waitingForMcp && t("debug.run.waitingForMcp"),
    wrapper.awaitingInput && wrapper.pendingUiRequests > 0 && t("debug.server.uiRequests", { count: wrapper.pendingUiRequests }),
    wrapper.awaitingInput && wrapper.customUis > 0 && t("debug.server.customUis", { count: wrapper.customUis }),
  ].filter((chip): chip is string => Boolean(chip));
  return (
    <>
      {dimChips.map((chip) => <Chip key={chip} tone="dim">{chip}</Chip>)}
      {warnChips.map((chip) => <Chip key={chip} tone="warning">{chip}</Chip>)}
    </>
  );
}

const RUN_TONES: Partial<Record<string, DebugTone>> = {
  completed: "ok",
  failed: "error",
  aborted: "warning",
  interrupted: "warning",
};

/** A subagent run's mark: the sidebar's spinner while it runs, the agent switcher's shapes once settled. */
function RunIcon({ status }: { status: string }) {
  if (status === "running" || status === "starting") {
    return <span className="debug-run-icon is-accent"><SpinnerIcon size={12} /></span>;
  }
  const tone = RUN_TONES[status];
  if (tone) return <span className={`debug-run-icon is-${tone}`}><StatusIcon status={status as SubagentSessionStatus} /></span>;
  return <span className="debug-run-icon"><span className="debug-status-ring is-alive" /></span>;
}

function CardSubagents({ detail, clock, ctx }: { detail: DebugSessionDetail; clock: DebugServerClock; ctx: DebugViewContext }) {
  const { t, titleOf } = ctx;
  const subagents = detail.subagents;
  if (!subagents.active && subagents.runs.length === 0 && subagents.notifications.length === 0) return null;
  const ago = (at: number) => formatAgo(clock.age(at), t);
  return (
    <div className="debug-block">
      <div className="debug-subhead">
        <span>{t("debug.server.subagents")}</span>
        {subagents.active && <Chip tone="accent">{t("debug.server.subagentsActive")}</Chip>}
      </div>
      {subagents.runs.map((run, index) => (
        <div key={`${run.sessionId}:${index}`} className="debug-run-line">
          <RunIcon status={run.status} />
          <span className="debug-run-name">{titleOf(run.sessionId) ?? run.profile ?? shortDebugId(run.sessionId)}</span>
          <span className="debug-line">
            {join([
              translateDebugCode(run.status, DEBUG_RUN_STATUS_KEYS, t),
              run.background && t("debug.server.background"),
              run.resumed && t("debug.server.resumed"),
              run.dispatchedAt !== null && ago(run.dispatchedAt),
            ])}
          </span>
          {run.abortRequested && <Chip tone="warning">{t("debug.server.abortRequested")}</Chip>}
          {run.mcpWaiting && <Chip tone="warning">{t("debug.run.waitingForMcp")}</Chip>}
        </div>
      ))}
      {subagents.notifications.map((notification, index) => (
        <div key={`${notification.sessionId}:${index}`} className="debug-line is-warning">
          {join([
            t("debug.server.notifying", { parent: shortDebugId(notification.parentSessionId) }),
            notification.since !== null && ago(notification.since),
          ])}
        </div>
      ))}
    </div>
  );
}

function CardMcp({ detail, clock, ctx }: { detail: DebugSessionDetail; clock: DebugServerClock; ctx: DebugViewContext }) {
  const { t } = ctx;
  const mcp = detail.mcp;
  if (!mcp || (mcp.servers.length === 0 && mcp.problems === 0)) return null;
  const release = mcp.idleReleaseAt !== null && mcp.idleMs > 0 ? clock.remaining(mcp.idleReleaseAt) : null;
  return (
    <div className="debug-block">
      <div className="debug-pills">
        <span className={`debug-subhead${mcp.active ? "" : " is-dim"}`}>MCP</span>
        {mcp.servers.map((mcpServer, index) => {
          const { tone, filled } = mcpServerTone(mcpServer);
          const stateWord = translateDebugCode(mcpServer.state, MCP_SESSION_STATE_KEYS, t);
          const label = join([
            `${mcpServer.name} (${mcpServer.scope})`,
            stateWord,
            mcpServer.released && t("debug.server.mcpReleased"),
            mcpServer.hasError && t("debug.server.mcpError"),
          ]);
          // Any state but connected also in words, and an error on a connected one: the dot's
          // amber and red alone are a hue.
          const word = mcpServer.state !== "connected" ? stateWord : mcpServer.hasError ? t("debug.server.mcpError") : null;
          return (
            <span key={`${mcpServer.scope}:${mcpServer.name}:${index}`} className="debug-pill" role="img" aria-label={label} title={label}>
              <Dot tone={tone} ring={!filled} />
              <span className={mcpServer.released ? "is-dim" : undefined}>{mcpServer.name}</span>
              {word && <span className="debug-pill-state">{`· ${word}`}</span>}
            </span>
          );
        })}
        {mcp.problems > 0 && <Chip tone="warning">{t("debug.server.mcpProblems", { count: mcp.problems })}</Chip>}
        {mcp.disposed && <Chip tone="dim">{t("debug.server.mcpDisposed")}</Chip>}
      </div>
      {release !== null && (
        <div className="debug-idle-row">
          <Bar fraction={barFraction(release, mcp.idleMs) ?? 0} tone="dim" width={80} />
          <span className="debug-value is-muted">{t("debug.server.mcpRelease", { time: formatCountdown(release, t) })}</span>
        </div>
      )}
    </div>
  );
}

export function SessionRow({ row, sources, idleTimeoutMs, clock, ctx, current }: {
  row: DebugSessionRow;
  sources: DebugPageReading["sources"];
  idleTimeoutMs: number;
  clock: DebugServerClock;
  ctx: DebugViewContext;
  /** The chat's row: what the session's detail adds to the summary. */
  current?: CurrentRowExtras;
}) {
  const { t } = ctx;
  const summary = row.summary;
  const name = row.info ? sessionRowTitle(row.info) : shortDebugId(row.id);
  const remaining = summary && summary.nextIdleCheckAt !== null ? clock.remaining(summary.nextIdleCheckAt) : null;
  const state = summary ? debugStatusState(summary) : null;
  // The chat's row with its details: they follow on the same tint.
  const className = ["debug-row", row.depth === 1 && "is-sub", row.current && "is-current", current && "has-detail", row.placeholder && "is-placeholder"]
    .filter(Boolean)
    .join(" ");
  return (
    <div
      className={className}
      title={join([row.current && t("debug.sessions.current"), summary ? debugSessionTitle(summary, remaining, t) : name])}
    >
      <span className="debug-row-status">{state && <StatusSlot state={state} label={t(DEBUG_STATUS_KEYS[state])} />}</span>
      <span className="debug-row-title">
        {row.depth === 1 && <span className="debug-row-branch" aria-hidden="true" />}
        <span className="debug-row-name">{name}</span>
        {summary && summary.starts > 1 && <span className="debug-row-starts" title={current?.startsTitle}>{`↻${summary.starts}`}</span>}
      </span>
      {summary && (
        <SessionRowCells
          summary={summary}
          mine={pageAgentStreamCount(sources, row.id)}
          remaining={remaining}
          idleTimeoutMs={idleTimeoutMs}
          t={t}
          badges={current?.badges}
          idleTitle={current?.idleTitle}
        />
      )}
    </div>
  );
}

function SessionRowCells({ summary, mine, remaining, idleTimeoutMs, t, badges, idleTitle }: {
  summary: DebugSessionSummary;
  badges?: ReactNode;
  idleTitle?: string;
  /** This page's streams for the session: the first badges are filled. */
  mine: number;
  remaining: number | null;
  idleTimeoutMs: number;
  t: Translate;
}) {
  const streamsLabel = t("debug.overlay.streams", { count: summary.eventStreams });
  const ours = Math.min(summary.eventStreams, mine);
  const streams: BadgeItem[] = Array.from({ length: summary.eventStreams }, (_, index) => (
    index < ours ? { tone: "accent", filled: true, title: streamsLabel } : { tone: "muted", title: streamsLabel }
  ));
  // The summary holds no holders and no provider names: outlined, and the generic word.
  const providersLabel = t("debug.overlay.providers", { count: summary.providers });
  const providers: BadgeItem[] = Array.from({ length: summary.providers }, () => ({ tone: "muted", title: providersLabel }));
  const idleShown = remaining !== null && (idleTimeoutMs > 0 || summary.forcedByStop);
  const idleTone: DebugTone = summary.forcedByStop ? "warning" : "dim";
  const forcedLabel = remaining !== null ? t("debug.overlay.closesIn", { time: formatDebugSeconds(remaining, t) }) : undefined;
  return (
    <>
      {/* One cell for both runs: a second line under the title in a narrow panel. */}
      <span className="debug-row-badges">
        {badges ?? (
          <>
            <BadgeRun text="SSE" items={streams} cap={3} label={streamsLabel} />
            <BadgeRun text={t("debug.box.provider")} items={providers} cap={1} label={providersLabel} />
          </>
        )}
      </span>
      <span className={`debug-row-idle is-${idleTone}`} title={idleTitle}>
        {idleShown && remaining !== null && (
          <>
            {idleTimeoutMs > 0 && (
              <Bar fraction={barFraction(remaining, idleTimeoutMs) ?? 0} tone={idleTone} width={36} height={3} className="debug-row-idle-bar" />
            )}
            {/* Closing after Stop, at every width: a stop square, not the amber alone. */}
            {summary.forcedByStop && <span className="debug-row-forced" role="img" aria-label={forcedLabel} title={forcedLabel} />}
            <span className="debug-row-idle-text">{formatDebugSeconds(remaining, t)}</span>
          </>
        )}
      </span>
    </>
  );
}

export interface CurrentRowExtras {
  /** Its holders, which the other rows' summaries lack. */
  badges: ReactNode;
  /** The reap countdown to the second, with what moves it. */
  idleTitle?: string;
  /** When it last started and closed. */
  startsTitle?: string;
}

export function startsTitle(lifecycle: NonNullable<DebugSessionDetail["lifecycle"]>, ago: (at: number) => string, t: Translate): string {
  return join([
    t("debug.overlay.starts", { count: lifecycle.starts }),
    t("debug.server.lastStart", { time: ago(lifecycle.lastStartedAt) }),
    lifecycle.lastClosedAt !== null && t("debug.server.lastClosed", { time: ago(lifecycle.lastClosedAt) }),
  ]);
}
