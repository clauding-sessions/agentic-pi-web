// Subagent runs (Pi Web's lib/subagent-runtime.ts, on pi processes): a child
// is a session of its own with its own `pi --mode rpc`, started by the
// process manager like any session, so it counts against the process limit,
// shows in the sidebar and opens as a chat. Its file is written first
// (child-file.ts); every start reads its resources from there
// (session-relation.ts). The task is its prompt; the assistant messages it
// appends decide the result, which the child's bridge writes into its file. At
// most `maxConcurrent` children run at once; more wait in a queue.
import { randomUUID } from "node:crypto";
import { TO_BRIDGE } from "@pi2web/bridge";
import { readSubagentSettings, DEFAULT_SUBAGENT_MAX_CONCURRENT } from "@pi2web/module-settings/subagent-settings";
import { abort, prompt } from "@pi2web/pi-rpc";
import type { BridgeLink, DebugSubagentRun, ServerContext, SessionProcess } from "@pi2web/server";
import { isRecord } from "@pi2web/shared/is-record";
import { SUBAGENT_NOTIFICATION_TYPE, SUBAGENT_RESULT_TYPE, SUBAGENT_STATUS_TYPE } from "@pi2web/shared/subagent";
import { z } from "zod";
import { appendResultLine, type ResultData } from "./child-file.ts";
import { notificationText, runDetails, runOutcome, TERMINAL, type RunInfo } from "./run-text.ts";

const Ok = z.object({}).loose();
const BRIDGE_WAIT_MS = 10_000;

export interface Run {
  info: RunInfo;
  cwd: string;
  parentFile: string;
  completion: Promise<RunInfo>;
  /** Stops the run: a queued one never starts, a running one is aborted. */
  stop(): void;
  /** Report the result to the parent when it ends (a background run, a foreground one whose wait expired). */
  report: boolean;
  /** `stop()` was called (the Debug panel shows a run that is still winding down). */
  stopRequested?: boolean;
}

export interface LaunchOptions {
  info: RunInfo;
  cwd: string;
  parentFile: string;
  /** pi options for the child's first start (its model and thinking level). */
  firstArgs?: string[];
  /** Renames the child as the run starts (a resume with a new description). */
  name?: string;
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

  markConsumed(info: RunInfo): void {
    if (TERMINAL.has(info.status)) this.consumed.add(`${info.sessionId}:${info.completedAt ?? ""}`);
  }

  /** Queues and runs a child; answers at once with the run, whose `completion` settles at its end. */
  launch(options: LaunchOptions): Run {
    const controller = new AbortController();
    const run: Run = {
      info: options.info,
      cwd: options.cwd,
      parentFile: options.parentFile,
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
      return undefined;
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
      return this.record(run, bridge, await promptChild(proc, run.info.task, signal));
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

  private finished(run: Run, outcome: Pick<RunInfo, "status" | "result" | "error">): ResultData {
    const completedAt = new Date().toISOString();
    run.info = { ...run.info, status: outcome.status, completedAt, ...(outcome.result ? { result: outcome.result } : {}), ...(outcome.error ? { error: outcome.error } : {}) };
    return { version: 1, status: outcome.status as ResultData["status"], completedAt, ...(outcome.result ? { result: outcome.result } : {}), ...(outcome.error ? { error: outcome.error } : {}) };
  }

  private async record(run: Run, bridge: BridgeLink, outcome: Pick<RunInfo, "status" | "result" | "error">): Promise<RunInfo> {
    const data = this.finished(run, outcome);
    await bridge.request(TO_BRIDGE.subagentEntries, { entries: [{ customType: SUBAGENT_RESULT_TYPE, data }] }, Ok).catch(() => {
      this.ctx.log.warn(`the result of subagent ${run.info.sessionId} could not be recorded`);
    });
    return run.info;
  }

  private async recordWithoutPi(run: Run, outcome: Pick<RunInfo, "status" | "result" | "error">): Promise<RunInfo> {
    const data = this.finished(run, outcome);
    await appendResultLine(run.info.sessionPath, data).catch(() => this.ctx.log.warn(`the result of subagent ${run.info.sessionId} could not be recorded`));
    return run.info;
  }

  /** A run's report for its parent; a parent whose pi stopped meanwhile is started again to hear it. */
  private async reportToParent(run: Run): Promise<void> {
    const { info } = run;
    try {
      const parent = this.ctx.processes.get(info.parentSessionId) ?? (await this.ctx.processes.open({ sessionFile: run.parentFile, cwd: run.cwd, sessionId: info.parentSessionId }));
      if (!parent.bridge || !(await parent.bridge.waitConnected(BRIDGE_WAIT_MS))) throw new Error("no bridge");
      await parent.bridge.request(TO_BRIDGE.subagentReport, { customType: SUBAGENT_NOTIFICATION_TYPE, content: notificationText(info), details: runDetails(info) }, Ok);
    } catch {
      this.ctx.log.warn(`the report of subagent ${info.sessionId} could not reach its parent`);
    }
  }
}

/** Sends the task and follows the run to `agent_settled`; the assistant messages it appended decide the outcome. */
async function promptChild(proc: SessionProcess, task: string, signal: AbortSignal): Promise<Pick<RunInfo, "status" | "result" | "error">> {
  const messages: Record<string, unknown>[] = [];
  let settle = () => {};
  const settled = new Promise<void>((resolve) => (settle = resolve));
  const off = proc.client.onEvent((event) => {
    const message = (event as { message?: unknown }).message;
    if (event.type === "message_end" && isRecord(message) && message.role === "assistant") messages.push(message);
    else if (event.type === "agent_settled") settle();
  });
  const stop = () => void abort(proc.client).catch(() => undefined);
  signal.addEventListener("abort", stop, { once: true });
  try {
    // A task is never run as a command or a prompt template.
    const disposition = await prompt(proc.client, { message: task.startsWith("/") ? `Task: ${task}` : task });
    if (disposition === "handled") return { status: "failed", error: "The task did not start a run." };
    const ended = await Promise.race([settled.then(() => "settled" as const), proc.client.exited.then(() => "exited" as const)]);
    if (ended === "exited") return { ...runOutcome(messages), status: "failed", error: "The subagent's pi stopped." };
    return messages.length === 0 && signal.aborted ? { status: "aborted" } : runOutcome(messages);
  } catch {
    return signal.aborted ? { status: "aborted" } : { status: "failed", error: "The subagent could not take the task." };
  } finally {
    off();
    signal.removeEventListener("abort", stop);
  }
}

export const newChildId = (): string => randomUUID();
