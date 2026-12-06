// A background subagent's report in its parent's pi (T7.3/5; Pi Web's
// `steerIntoRun`, lib/subagent-runtime.ts, MIT, Copyright (c) 2026 agegr). An
// idle parent gets it as a custom message that starts a turn. A running parent
// takes it into its current run: it is steered in at a turn boundary
// (`turn_end`, after the tool batch, when pi reads its steering queue right
// away), so no Stop or queue clearing can drop it unseen. Not after a turn that
// ended in an error or was stopped, not while other messages wait (one at a
// time), not into a parent that is itself a subagent at its turn limit. A run
// that ends before the report got in hands it over as a follow-up that starts
// a turn. A report the parent collected itself (`get_subagent_result`) is
// withdrawn by the server before that call answers. A remote task that outlived
// its `remote_task` call reports the same way (T12.5/1).
import { REMOTE_TASK_NOTIFICATION_TYPE } from "@pi2web/shared/remote-task";
import { SUBAGENT_NOTIFICATION_TYPE } from "@pi2web/shared/subagent";
import { BridgeError } from "./channel.ts";
import type { ExtensionApi, ExtensionContext } from "./pi-api.ts";
import type { SubagentReport } from "./subagent-protocol.ts";

const MAX_TEXT = 1024 * 1024;
const REPORT_TYPES: ReadonlySet<string> = new Set([SUBAGENT_NOTIFICATION_TYPE, REMOTE_TASK_NOTIFICATION_TYPE]);
const IDLE_POLL_MS = 1_000;

interface Pending {
  report: SubagentReport;
  resolve(): void;
}

export class ParentReports {
  private readonly pi: ExtensionApi;
  private readonly atTurnLimit: () => boolean;
  private pending: Pending[] = [];
  private poll: NodeJS.Timeout | undefined;
  private ctx: ExtensionContext | undefined;

  constructor(pi: ExtensionApi, atTurnLimit: () => boolean) {
    this.pi = pi;
    this.atTurnLimit = atTurnLimit;
  }

  /** Answers once pi took the report: at once while idle, at a turn boundary while running. */
  deliver(params: unknown, ctx: ExtensionContext): Promise<Record<string, never>> {
    const r = params as Partial<SubagentReport> | undefined;
    const ok = typeof r?.customType === "string" && REPORT_TYPES.has(r.customType) && typeof r.content === "string" && r.content.length <= MAX_TEXT && typeof r.details === "object" && r.details !== null && !Array.isArray(r.details);
    if (!ok) throw new BridgeError("bad_request", "Invalid subagent report.");
    const report = { customType: r.customType as string, content: r.content as string, details: r.details as Record<string, unknown> };
    this.ctx = ctx;
    if (ctx.isIdle()) {
      this.send(report, { triggerTurn: true });
      return Promise.resolve({});
    }
    return new Promise((resolve) => {
      this.pending.push({ report, resolve: () => resolve({}) });
      this.poll ??= setInterval(() => this.flushIfIdle(), IDLE_POLL_MS);
    });
  }

  /** `{ sessionId, completedAt }`: the parent collected that result itself; its report is not delivered. */
  withdraw(params: unknown): Record<string, never> {
    const p = params as { sessionId?: unknown; completedAt?: unknown } | undefined;
    if (typeof p?.sessionId !== "string") throw new BridgeError("bad_request", "Invalid subagent report.");
    const matches = (entry: Pending) => entry.report.details.sessionId === p.sessionId && (p.completedAt === undefined || entry.report.details.completedAt === p.completedAt);
    for (const entry of this.pending.filter(matches)) entry.resolve();
    this.pending = this.pending.filter((entry) => !matches(entry));
    this.stopPollWhenDone();
    return {};
  }

  /** After a turn: the first waiting report goes into the run, if pi reads it before the next model call. */
  turnEnd(event: { message?: { stopReason?: unknown } }, ctx: ExtensionContext): void {
    const next = this.pending[0];
    if (!next) return;
    const stop = event.message?.stopReason;
    if (stop === "error" || stop === "aborted" || ctx.signal?.aborted || ctx.hasPendingMessages() || this.atTurnLimit()) return;
    this.pending.shift();
    this.send(next.report, { deliverAs: "steer" });
    next.resolve();
    this.stopPollWhenDone();
  }

  /** The run ended with reports still waiting: each starts or follows a turn. */
  settled(): void {
    const waiting = this.pending;
    this.pending = [];
    for (const entry of waiting) {
      this.send(entry.report, { triggerTurn: true, deliverAs: "followUp" });
      entry.resolve();
    }
    this.stopPollWhenDone();
  }

  /** The session is going away: nothing is sent; the server's requests fail with the channel and it reports again. */
  close(): void {
    this.pending = [];
    this.stopPollWhenDone();
    clearInterval(this.poll);
    this.poll = undefined;
  }

  private flushIfIdle(): void {
    if (this.ctx?.isIdle()) this.settled();
  }

  private stopPollWhenDone(): void {
    if (this.pending.length > 0 || !this.poll) return;
    clearInterval(this.poll);
    this.poll = undefined;
  }

  private send(report: SubagentReport, options: { triggerTurn?: boolean; deliverAs?: "steer" | "followUp" }): void {
    this.pi.sendMessage({ customType: report.customType, content: report.content, display: true, details: report.details }, options);
  }
}
