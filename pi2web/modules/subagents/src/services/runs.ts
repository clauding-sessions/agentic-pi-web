// Subagent runs (Pi Web's lib/subagent-runtime.ts, on pi processes): a child
// is a session of its own with its own `pi --mode rpc`, started by the
// process manager like any session, so it counts against the process limit,
// shows in the sidebar and opens as a chat. Its file is written first
// (child-file.ts); every start reads its resources from there
// (session-relation.ts). The child's bridge takes the task as the user's words
// (never a command or template) and holds the run to the profile's `max_turns`;
// when the run settled it reads the outcome from the entries the run appended
// and writes the result into the child's file (packages/bridge/src/subagent-run.ts).
// The run's model usage is recorded in the parent (pi's appendUsage). At most
// `maxConcurrent` children run at once; more wait in a queue.
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { TO_BRIDGE } from "@pi2web/bridge";
import { readSubagentSettings, DEFAULT_SUBAGENT_MAX_CONCURRENT } from "@pi2web/pi-config";
import { abort } from "@pi2web/pi-rpc";
import type { BridgeLink, DebugSubagentRun, ServerContext, SessionProcess } from "@pi2web/server";
import { SUBAGENT_NOTIFICATION_TYPE, SUBAGENT_RESULT_TYPE, SUBAGENT_STATUS_TYPE } from "@pi2web/shared/subagent";
import { z } from "zod";
import { appendResultLine, type ResultData } from "./child-file.ts";
import { removeChildWorktree } from "./isolation.ts";
import { notificationText, runDetails, TERMINAL, type RunInfo } from "./run-text.ts";

const Ok = z.object({}).loose();
const BRIDGE_WAIT_MS = 10_000;
/** A report waits in a running parent until its next turn boundary; a run may last hours. */
const REPORT_WAIT_MS = 2_147_483_647;
const Count = z.number().finite().nonnegative();
const Usage = z.object({
  provider: z.string().min(1).max(200),
  model: z.string().min(1).max(300),
  usage: z.object({ input: Count, output: Count, cacheRead: Count, cacheWrite: Count, totalTokens: Count, cost: z.object({ input: Count, output: Count, cacheRead: Count, cacheWrite: Count, total: Count }) }),
});
const Outcome = z.object({
  status: z.enum(["completed", "failed", "aborted"]).optional(),
  result: z.string().max(4 * 1024 * 1024).optional(),
  error: z.string().max(65_536).optional(),
  usage: z.array(Usage).max(50).optional(),
});
type UsageRecord = z.infer<typeof Usage>;

export interface Run {
  info: RunInfo;
  cwd: string;
  parentCwd: string;
  parentFile: string;
  /** An isolated new run's worktree, removed when it ends (a resumed run removes nothing). */
  removeWorktree?: string;
  completion: Promise<RunInfo>;
  /** Stops the run: a queued one never starts, a running one is aborted. */
  stop(): void;
  /** Report the result to the parent when it ends (a background run, a foreground one whose wait expired). */
  report: boolean;
  /** `stop()` was called (the Debug panel shows a run that is still winding down). */
  stopRequested?: boolean;
  /** The run's model usage, recorded in the parent when it ends. */
  usage?: UsageRecord[];
}

export interface LaunchOptions {
  info: RunInfo;
  cwd: string;
  parentCwd: string;
  parentFile: string;
  /** The worktree this run created, removed when it ends. */
  removeWorktree?: string;
  /** pi options for the child's first start (its model and thinking level). */
  firstArgs?: string[];
  /** Renames the child as the run starts (a resume with a new description). */
  name?: string;
  /** The profile's `max_turns` for this run. */
  maxTurns?: number;
  /** What the child receives when it is not the task as written: with `input_files`' documents or the parent's context. */
  prompt?: string;
}

export class SubagentRuns {
  private readonly ctx: ServerContext;
  private readonly runs = new Map<string, Run>();
  /** Results the parent collected itself (`sessionId:completedAt`): no report follows. */
  private readonly consumed = new Set<string>();
  private readonly waiting: { go(): void; cancelled: boolean }[] = [];
  private active = 0;
  private max = DEFAULT_SUBAGENT_MAX_CONCURRENT;

  constructor(ctx: ServerContext) {
    this.ctx = ctx;
  }

  /** The live run of a child, until its result is recorded. */
  live(sessionId: string): Run | undefined {
    return this.runs.get(sessionId);
  }

  /** The runs still going (the sidebar keeps their parents busy). */
  going(): { sessionId: string; parentSessionId: string }[] {
    return [...this.runs.values()].map((run) => ({ sessionId: run.info.sessionId, parentSessionId: run.info.parentSessionId }));
  }

  /** The runs still going, as the Debug panel lists them: states and times, never the task. */
  debugRuns(): DebugSubagentRun[] {
    return [...this.runs.values()].map(({ info, stopRequested }) => ({
      sessionId: info.sessionId,
      parentSessionId: info.parentSessionId,
      status: info.status,
      profile: info.profile || null,
      background: info.runInBackground,
      resumed: info.resumed === true,
      dispatchedAt: Number.isFinite(Date.parse(info.createdAt)) ? Date.parse(info.createdAt) : null,
      abortRequested: stopRequested === true,
      mcpWaiting: false,
    }));
  }

  /** The parent collected the result itself: no report follows, and one already waiting in its pi is dropped. */
  async markConsumed(info: RunInfo, parent: SessionProcess): Promise<void> {
    if (!TERMINAL.has(info.status)) return;
    this.consumed.add(`${info.sessionId}:${info.completedAt ?? ""}`);
    await parent.bridge?.request(TO_BRIDGE.subagentReportWithdraw, { sessionId: info.sessionId, ...(info.completedAt ? { completedAt: info.completedAt } : {}) }, Ok).catch(() => undefined);
  }

  /** Queues and runs a child; answers at once with the run, whose `completion` settles at its end. */
  launch(options: LaunchOptions): Run {
    const controller = new AbortController();
    const run: Run = {
      info: options.info,
      cwd: options.cwd,
      parentCwd: options.parentCwd,
      parentFile: options.parentFile,
      ...(options.removeWorktree ? { removeWorktree: options.removeWorktree } : {}),
      completion: Promise.resolve(options.info),
      stop: () => {
        run.stopRequested = true;
        controller.abort();
      },
      report: options.info.runInBackground,
    };
    this.runs.set(run.info.sessionId, run);
    run.completion = this.execute(run, options, controller.signal).finally(() => {
      if (this.runs.get(run.info.sessionId) === run) this.runs.delete(run.info.sessionId);
    });
    void run.completion.then((info) => {
      if (run.report && !this.consumed.has(`${info.sessionId}:${info.completedAt ?? ""}`)) return this.reportToParent(run);
      return this.recordUsage(run, this.ctx.processes.get(info.parentSessionId));
    });
    return run;
  }

  private async execute(run: Run, options: LaunchOptions, signal: AbortSignal): Promise<RunInfo> {
    if (!(await this.acquire(signal))) return this.recordWithoutPi(run, { status: "aborted" });
    try {
      let proc: SessionProcess;
      try {
        proc = await this.ctx.processes.open({ sessionFile: run.info.sessionPath, cwd: run.cwd, sessionId: run.info.sessionId, ...(options.firstArgs ? { args: options.firstArgs } : {}) });
      } catch (error) {
        return this.recordWithoutPi(run, { status: "failed", error: error instanceof Error ? error.message : "pi could not start the subagent." });
      }
      const bridge = proc.bridge && (await proc.bridge.waitConnected(BRIDGE_WAIT_MS)) ? proc.bridge : undefined;
      if (!bridge) {
        await this.ctx.processes.close(run.info.sessionId);
        return this.recordWithoutPi(run, { status: "failed", error: "Subagents need pi's bridge, which is not connected." });
      }
      if (signal.aborted) return this.record(run, bridge, { status: "aborted" });
      await bridge.request(TO_BRIDGE.subagentEntries, { entries: [{ customType: SUBAGENT_STATUS_TYPE, data: { version: 1, status: "running" } }], ...(options.name ? { name: options.name } : {}) }, Ok).catch(() => undefined);
      run.info = { ...run.info, status: "running" };
      const outcome = await runChild(proc, bridge, { task: options.prompt ?? run.info.task, ...(options.maxTurns ? { maxTurns: options.maxTurns } : {}) }, signal);
      if (outcome.usage?.length) run.usage = outcome.usage;
      return this.record(run, bridge, outcome);
    } finally {
      this.release();
    }
  }

  /** A slot under `maxConcurrent`; false when the run was stopped while it waited. */
  private async acquire(signal: AbortSignal): Promise<boolean> {
    this.max = (await readSubagentSettings(this.ctx.config.piAgentDir).catch(() => undefined))?.maxConcurrent ?? this.max;
    if (signal.aborted) return false;
    if (this.active < this.max) {
      this.active++;
      return true;
    }
    return new Promise((resolve) => {
      const waiter = { go: () => resolve(true), cancelled: false };
      this.waiting.push(waiter);
      signal.addEventListener("abort", () => {
        waiter.cancelled = true;
        resolve(false);
      }, { once: true });
    });
  }

  private release(): void {
    this.active--;
    while (this.active < this.max && this.waiting.length > 0) {
      const next = this.waiting.shift();
      if (!next || next.cancelled) continue;
      this.active++;
      next.go();
    }
  }

  /** The result as recorded: an isolated run's worktree is removed first, and whether it is still there goes with it. */
  private async finished(run: Run, outcome: Pick<RunInfo, "status" | "result" | "error">): Promise<ResultData> {
    const cleanupError = run.removeWorktree ? await removeChildWorktree(run.parentCwd, run.removeWorktree) : undefined;
    const worktree = run.info.worktreePath ? { worktreeExists: existsSync(run.info.worktreePath), ...(cleanupError ? { worktreeCleanupError: cleanupError } : {}) } : {};
    const completedAt = new Date().toISOString();
    const fields = { ...(outcome.result ? { result: outcome.result } : {}), ...(outcome.error ? { error: outcome.error } : {}), ...worktree };
    run.info = { ...run.info, status: outcome.status, completedAt, ...fields };
    return { version: 1, status: outcome.status as ResultData["status"], completedAt, ...fields };
  }

  private async record(run: Run, bridge: BridgeLink, outcome: Pick<RunInfo, "status" | "result" | "error">): Promise<RunInfo> {
    const data = await this.finished(run, outcome);
    await bridge.request(TO_BRIDGE.subagentEntries, { entries: [{ customType: SUBAGENT_RESULT_TYPE, data }] }, Ok).catch(() => {
      this.ctx.log.warn(`the result of subagent ${run.info.sessionId} could not be recorded`);
    });
    return run.info;
  }

  private async recordWithoutPi(run: Run, outcome: Pick<RunInfo, "status" | "result" | "error">): Promise<RunInfo> {
    const data = await this.finished(run, outcome);
    await appendResultLine(run.info.sessionPath, data).catch(() => this.ctx.log.warn(`the result of subagent ${run.info.sessionId} could not be recorded`));
    return run.info;
  }

  /** A run's report for its parent; a parent whose pi stopped meanwhile is started again to hear it. */
  private async reportToParent(run: Run): Promise<void> {
    const { info } = run;
    try {
      const parent = this.ctx.processes.get(info.parentSessionId) ?? (await this.ctx.processes.open({ sessionFile: run.parentFile, cwd: run.parentCwd, sessionId: info.parentSessionId }));
      if (!parent.bridge || !(await parent.bridge.waitConnected(BRIDGE_WAIT_MS))) throw new Error("no bridge");
      await this.recordUsage(run, parent);
      await parent.bridge.request(TO_BRIDGE.subagentReport, { customType: SUBAGENT_NOTIFICATION_TYPE, content: notificationText(info), details: runDetails(info) }, Ok, REPORT_WAIT_MS);
    } catch {
      this.ctx.log.warn(`the report of subagent ${info.sessionId} could not reach its parent`);
    }
  }

  /** The run's usage in the parent's totals (pi's appendUsage), once; a parent whose pi is not running keeps none. */
  private async recordUsage(run: Run, parent: SessionProcess | undefined): Promise<void> {
    const records = run.usage;
    if (!records?.length) return;
    run.usage = undefined;
    const note = `Subagent ${run.info.sessionId}: ${run.info.description}`.slice(0, 500);
    await parent?.bridge?.request(TO_BRIDGE.usageAppend, { kind: "subagent", records, note }, Ok).catch(() => {
      this.ctx.log.warn(`the usage of subagent ${run.info.sessionId} could not be recorded in its parent`);
    });
  }
}

/**
 * Hands the task to the child's bridge and follows the run to `agent_settled`; the bridge then
 * reads the outcome from the run's entries. A task pi refused to start (no model, no credential)
 * comes back as pi's extension error.
 */
async function runChild(proc: SessionProcess, bridge: BridgeLink, run: { task: string; maxTurns?: number }, signal: AbortSignal): Promise<Pick<RunInfo, "status" | "result" | "error"> & { usage?: UsageRecord[] }> {
  let settle = (_: "settled" | string) => {};
  const ended = new Promise<string>((resolve) => (settle = resolve));
  const off = proc.client.onEvent((event) => {
    const e = event as { type?: unknown; event?: unknown; error?: unknown };
    if (e.type === "agent_settled") settle("settled");
    else if (e.type === "extension_error" && e.event === "send_user_message") settle(typeof e.error === "string" && e.error ? e.error.slice(0, 2_000) : "The task did not start a run.");
  });
  const stop = () => void abort(proc.client).catch(() => undefined);
  signal.addEventListener("abort", stop, { once: true });
  try {
    try {
      await bridge.request(TO_BRIDGE.subagentRun, run, Ok);
    } catch {
      return signal.aborted ? { status: "aborted" } : { status: "failed", error: "The subagent could not take the task." };
    }
    const end = await Promise.race([ended, proc.client.exited.then(() => "exited")]);
    if (end === "exited") return { status: "failed", error: "The subagent's pi stopped." };
    const outcome = end === "settled" ? await bridge.request(TO_BRIDGE.subagentOutcome, undefined, Outcome).catch(() => undefined) : undefined;
    if (end !== "settled") return { status: "failed", error: end };
    if (!outcome?.status) return { status: "failed", error: "The subagent's outcome could not be read." };
    // Stopped before the model wrote anything: the run was stopped, not failed.
    if (signal.aborted && outcome.status === "failed" && !outcome.result) return { status: "aborted", ...(outcome.usage ? { usage: outcome.usage } : {}) };
    return { status: outcome.status, ...(outcome.result ? { result: outcome.result } : {}), ...(outcome.error ? { error: outcome.error } : {}), ...(outcome.usage ? { usage: outcome.usage } : {}) };
  } finally {
    off();
    signal.removeEventListener("abort", stop);
  }
}

export const newChildId = (): string => randomUUID();
