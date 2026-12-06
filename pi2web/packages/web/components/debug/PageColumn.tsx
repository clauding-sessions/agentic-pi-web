// The debug panel's first column: this page, its streams, their freshness and its lease.

import type { DebugClientSession, DebugEventConnectionSnapshot, DebugSnapshotResponse } from "@/lib/debug/debug-types";
import {
  DEBUG_CLOSE_REASON_KEYS,
  DEBUG_LEASE_OUTCOME_KEYS,
  DEBUG_REATTACH_REASON_KEYS,
  DEBUG_STREAM_ERROR_KEYS,
  DEBUG_STREAM_STATE_KEYS,
  formatAgo,
  formatDebugDuration,
  formatDebugSeconds,
  formatSecondsCountdown,
  nextLeaseRenewalAt,
  shortDebugId,
  translateDebugCode,
} from "@/lib/debug/format";
import { DEBUG_POLL_MS, type DebugPageReading } from "@/lib/debug/poller";
import {
  barFraction,
  type DebugPool,
  debugPoolKindCounts,
  type DebugPoolSlot,
  type DebugSamples,
  debugSlotTitle,
  type DebugTone,
  type DebugViewContext,
  freshnessTone,
  joinParts as join,
  poolSlots,
  streamFreshness,
} from "@/lib/debug/display";
import type { Translate } from "@/lib/i18n/types";
import { badgeClass, Bar, BAR_WIDTH, Chip, Dot, SampleValue, sparkLabel, Sparkline } from "./DebugMarks";

/**
 * The page's connections and timings in one column: the meter under its count, then one table of
 * name, scale and value for the two polls, the chat's stream and its lease, each with its details
 * on a dim line below.
 */
export function PageColumn({ page, samples, reply, ctx }: { page: DebugPageReading; samples: DebugSamples; reply: DebugSnapshotResponse | null; ctx: DebugViewContext }) {
  const { t } = ctx;
  const pool = poolSlots(page.sources, page.protocol, page.client?.connection?.sessionId ?? null);
  const running = page.runningPoll;
  return (
    <div className="debug-col debug-col-page">
      <div className="debug-col-head">
        <span className="debug-section-title">{t("debug.section.page")}</span>
      </div>
      <Meter pool={pool} ctx={ctx} />
      <div className="debug-measures">
        <span className="debug-measure-name"><span className="debug-label">{t("debug.page.debugPoll")}</span></span>
        <Sparkline samples={samples.poll} label={sparkLabel(samples.poll, t)} />
        <SampleValue samples={samples.poll} t={t} />
        <span className="debug-measure-name"><span className="debug-label">{t("debug.page.runningPoll")}</span></span>
        <Sparkline
          samples={samples.running}
          label={join([running && t("debug.page.pollCounts", { count: running.count, failures: running.failures }), sparkLabel(samples.running, t)])}
        />
        <SampleValue samples={samples.running} t={t} />
        <StreamRows page={page} reply={reply} ctx={ctx} />
        <LeaseRows page={page} ctx={ctx} />
      </div>
    </div>
  );
}

/** HTTP/1.1's six connections as six slots, filled by this page's own sources, oldest first. */
function Meter({ pool, ctx }: { pool: DebugPool; ctx: DebugViewContext }) {
  const { t, now, titleOf } = ctx;
  // The slots' own titles are not read inside an image: its name says what they count.
  const kindCounts = debugPoolKindCounts(pool, t);
  const label = pool.cap !== null
    ? join([`${t("debug.page.http1", { protocol: pool.protocol ?? "" })} · ${pool.mine}/${pool.cap}`, ...kindCounts])
    : join([t("debug.section.page"), ...kindCounts, pool.protocol ?? t("debug.unknown")]);
  const cells: (DebugPoolSlot | null)[] = pool.cap !== null
    ? Array.from({ length: pool.cap }, (_, index) => pool.slots[index] ?? null)
    : pool.slots;
  return (
    <div className="debug-meter-row">
      <span className={`debug-meter${pool.cap === null ? " is-inline" : ""}`} role="img" aria-label={label} title={label}>
        {cells.map((slot, index) => slot ? (
          // The chat's own stream filled, a stream kept through its grace and the rest outlined;
          // amber and dashed while connecting.
          <span
            key={slot.id}
            className={badgeClass({ tone: slot.connecting ? "warning" : slot.chat ? "accent" : "muted", filled: slot.chat, dashed: slot.connecting }, "debug-slot")}
            title={debugSlotTitle(slot, now, t, titleOf)}
          >
            {slot.kind === "agent" ? "SSE" : t(SLOT_TEXT_KEYS[slot.kind])}
          </span>
        ) : (
          <span key={`empty:${index}`} className="debug-slot is-empty" />
        ))}
        {pool.overflow > 0 && <span className="debug-meter-overflow is-error">{`+${pool.overflow}`}</span>}
      </span>
      {pool.cap === null && pool.protocol !== null && <Chip tone="dim">{pool.protocol}</Chip>}
    </div>
  );
}

/** A meter slot's word for what is not an agent stream ("SSE"). */
const SLOT_TEXT_KEYS: Record<Exclude<DebugPoolSlot["kind"], "agent">, string> = {
  "file-watch": "debug.box.file",
};

const STREAM_DOTS: Record<DebugEventConnectionSnapshot["state"], { tone: DebugTone; ring: boolean }> = {
  connected: { tone: "ok", ring: false },
  connecting: { tone: "warning", ring: true },
  retrying: { tone: "warning", ring: false },
  idle: { tone: "dim", ring: true },
};

/** The stream's history, one line each, only what is known: the state's tooltip. */
function streamStateTitle(client: DebugClientSession, connection: DebugEventConnectionSnapshot, page: DebugPageReading, t: Translate): string {
  const now = page.at;
  const ago = (at: number) => formatAgo(now - at, t);
  const lines: (string | false)[] = [
    connection.readyState !== null && t("debug.stream.readyState", { value: connection.readyState }),
    connection.openedAt !== null && `${t("debug.stream.opened")} ${ago(connection.openedAt)}`,
    connection.connectedAt !== null && `${t("debug.stream.connected")} ${ago(connection.connectedAt)}`,
    `${t("debug.stream.opens")} ${t("debug.stream.opensRetries", { opens: connection.opens, retries: connection.retries })}`,
    connection.lastError !== null && `${t("debug.stream.lastError")} ${join([
      translateDebugCode(connection.lastError.reason, DEBUG_STREAM_ERROR_KEYS, t),
      connection.lastError.message,
      ago(connection.lastError.at),
    ])}`,
    connection.lastClose !== null && `${t("debug.stream.lastClose")} ${join([
      connection.lastClose.reason ? translateDebugCode(connection.lastClose.reason, DEBUG_CLOSE_REASON_KEYS, t) : "—",
      ago(connection.lastClose.at),
    ])}`,
    `${t("debug.stream.wanted")} ${t(client.wantsStream ? "debug.yes" : "debug.no")}`,
  ];
  const visibility = page.visibility;
  if (visibility && visibility.hiddenCount > 0) {
    lines.push(join([
      t("debug.page.hiddenCount", { count: visibility.hiddenCount }),
      visibility.lastHiddenAt !== null && t("debug.page.lastHidden", { time: ago(visibility.lastHiddenAt) }),
    ]));
  }
  if (client.released.count > 0) {
    lines.push(`${t("debug.stream.released")} ${join([
      t("debug.times", { count: client.released.count }),
      client.released.lastAt !== null && ago(client.released.lastAt),
    ])}`);
  }
  if (client.reattached.count > 0) {
    lines.push(`${t("debug.stream.reattached")} ${join([
      t("debug.times", { count: client.reattached.count }),
      client.reattached.lastAt !== null && ago(client.reattached.lastAt),
      client.reattached.lastReason && t(DEBUG_REATTACH_REASON_KEYS[client.reattached.lastReason]),
    ])}`);
  }
  return lines.filter(Boolean).join("\n");
}

/** The chat's stream: its state's dot by the name, time since its last byte, then its counts. */
function StreamRows({ page, reply, ctx }: { page: DebugPageReading; reply: DebugSnapshotResponse | null; ctx: DebugViewContext }) {
  const { t, now } = ctx;
  const client = page.client;
  const connection = client?.connection ?? null;
  const name = (
    <span className="debug-measure-name" title={client && connection ? streamStateTitle(client, connection, page, t) : undefined}>
      <span className="debug-label">{t("debug.section.stream")}</span>
    </span>
  );
  if (!client || !connection) {
    return (
      <>
        {name}
        <span className="debug-measure-empty">{!client ? (page.clientFailed ? "—" : t("debug.stream.noChat")) : t("debug.stream.noConnection")}</span>
      </>
    );
  }
  const freshness = streamFreshness(connection, now);
  const dot = STREAM_DOTS[connection.state];
  return (
    <>
      {name}
      {freshness ? (
        <FreshnessCells connection={connection} freshness={freshness} heartbeatMs={reply?.server.heartbeatMs ?? 0} ctx={ctx} />
      ) : (
        <>
          <span />
          <span className="debug-value is-dim">—</span>
        </>
      )}
      {/* The state leads its line with its dot, so the names stay in one column. */}
      <span className="debug-measure-sub" title={streamStateTitle(client, connection, page, t)}>
        <Dot tone={dot?.tone ?? "dim"} ring={dot?.ring ?? true} />
        {join([
          t(DEBUG_STREAM_STATE_KEYS[connection.state] ?? "debug.unknown"),
          `${t("debug.stream.events")} ${connection.events}`,
          connection.retries > 0 && `${t("debug.stream.opens")} ${t("debug.stream.opensRetries", { opens: connection.opens, retries: connection.retries })}`,
        ])}
      </span>
      {(client.released.active || client.graceDueAt !== null) && (
        <span className="debug-measure-sub debug-chips">
          {client.released.active && <Chip tone="accent">{t("debug.stream.close.released")}</Chip>}
          {client.graceDueAt !== null && <Chip tone="accent">{`${t("debug.stream.grace")} ${formatSecondsCountdown(client.graceDueAt - now, t)}`}</Chip>}
        </span>
      )}
    </>
  );
}

/** Time since the stream's last byte against the watchdog's limit, notched at each heartbeat. */
function FreshnessCells({ connection, freshness, heartbeatMs, ctx }: {
  connection: DebugEventConnectionSnapshot;
  freshness: { ageMs: number; staleAfterMs: number };
  heartbeatMs: number;
  ctx: DebugViewContext;
}) {
  const { t, now } = ctx;
  const { ageMs, staleAfterMs } = freshness;
  const tone = freshnessTone(ageMs, staleAfterMs);
  const notches: number[] = [];
  if (heartbeatMs > 0) {
    for (let at = heartbeatMs; at < staleAfterMs && notches.length < 12; at += heartbeatMs) notches.push(at / staleAfterMs);
  }
  const title = join([
    `${t("debug.stream.lastData")} ${formatAgo(ageMs, t)}`,
    connection.lastHeartbeatAt !== null && t("debug.stream.heartbeat", { time: formatAgo(now - connection.lastHeartbeatAt, t) }),
    t("debug.stream.watchdogArmed", { time: formatDebugDuration(staleAfterMs, t) }),
  ]);
  return (
    <>
      <Bar fraction={barFraction(ageMs, staleAfterMs) ?? 0} tone={tone} width={BAR_WIDTH} notches={notches} title={title} />
      <span className={`debug-value is-${tone}`} title={title}>{t("debug.stream.dataAgo", { time: formatDebugSeconds(ageMs, t) })}</span>
    </>
  );
}

/** The lease: the time to the next renewal against its interval, then how the last one went. */
function LeaseRows({ page, ctx }: { page: DebugPageReading; ctx: DebugViewContext }) {
  const { t, now } = ctx;
  const lease = page.client?.lease ?? null;
  const pageId = page.client?.pageId ?? null;
  const name = <span className="debug-measure-name"><span className="debug-label">{t("debug.section.lease")}</span></span>;
  if (!lease || lease.requests === 0) {
    return (
      <>
        {name}
        <span className="debug-measure-empty">{!lease ? (page.clientFailed ? "—" : t("debug.stream.noChat")) : t("debug.lease.noHolder")}</span>
      </>
    );
  }
  const last = lease.last;
  const next = nextLeaseRenewalAt(lease.renewStartedAt, lease.renewIntervalMs, now);
  const waiting = lease.inFlightSince !== null && now - lease.inFlightSince >= DEBUG_POLL_MS;
  const tone: DebugTone = waiting || last?.outcome === "unanswered" ? "warning" : last?.outcome === "error" ? "error" : "dim";
  const counts = t("debug.lease.countsValue", { requests: lease.requests, unanswered: lease.unanswered, errors: lease.errors });
  const title = join([
    next !== null && `${t("debug.lease.next")} ${formatSecondsCountdown(next - now, t)}`,
    t("debug.lease.every", { time: formatDebugDuration(lease.renewIntervalMs, t) }),
    counts,
    pageId !== null && `${t("debug.holder.thisPage")} ${shortDebugId(pageId)}`,
  ]);
  return (
    <>
      {name}
      {next === null ? (
        <>
          <span />
          <span className="debug-value is-dim">—</span>
        </>
      ) : (
        <>
          {/* Fills toward the renewal, as the stream's bar fills toward its watchdog; waiting for an
              answer: full and amber until it comes. */}
          <Bar fraction={waiting ? 1 : 1 - (barFraction(next - now, lease.renewIntervalMs) ?? 1)} tone={tone} width={BAR_WIDTH} title={title} />
          {/* The value says what it counts: "renews in 18s", as the stream's says "data 21s ago". */}
          <span className="debug-value is-muted" title={title}>
            {next - now > 0 ? t("debug.lease.renewsIn", { time: formatDebugSeconds(next - now, t, "ceil") }) : t("debug.lease.renewing")}
          </span>
        </>
      )}
      <span className="debug-measure-sub">
        {`${t("debug.lease.last")} ${last
          ? join([
            t(DEBUG_LEASE_OUTCOME_KEYS[last.outcome] ?? "debug.unknown"),
            formatDebugDuration(last.durationMs, t),
            last.outcome === "error" && last.httpStatus !== null && `HTTP ${last.httpStatus}`,
            t("debug.time.ago", { time: formatDebugSeconds(now - last.at, t) }),
          ])
          : t("debug.notYet")}`}
      </span>
      {(lease.unanswered > 0 || lease.errors > 0) && <span className="debug-measure-sub">{counts}</span>}
    </>
  );
}
