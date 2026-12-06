// Late reports of delegated runs (T12.5/1, T12.5/5): a `remote_task` run that
// outlived its call (background mode, a wait that ran out) reports to the
// session that delegated it as a message, the way a background subagent does
// (packages/bridge/src/subagent-reports.ts); that session is started again if
// its pi stopped meanwhile. The runs still open when the orchestrator stopped
// (models/delegation-store.ts) are followed again after its start, once their
// PC is back: a run still going is taken over and waited for, one that ended
// meanwhile is read from its session, and either reports the same way.
import { TO_BRIDGE } from "@pi2web/bridge";
import { getState } from "@pi2web/pi-rpc";
import { ProcessError, type Logger, type ProcessManager, type RemoteTaskResult, type SessionProcess } from "@pi2web/server";
import { parseRemoteSessionId } from "@pi2web/shared/remote-ids";
import { REMOTE_TASK_NOTIFICATION_TYPE } from "@pi2web/shared/remote-task";
import { z } from "zod";
import type { DelegationStore, OpenDelegation } from "../models/delegation-store.ts";
import { lastRunOutcome, lateReport, recordUsage } from "./task-answer.ts";

const Ok = z.object({}).loose();
const BRIDGE_WAIT_MS = 10_000;
/** A report waits in a running session until its next turn boundary; a run there may last hours. */
const REPORT_WAIT_MS = 2_147_483_647;
const READ_TIMEOUT_MS = 30_000;
/** How often the runs left from before a restart are tried while their PC is away. */
const RECOVER_EVERY_MS = 15_000;
/** A run open this long is given up: its PC has not been back for a month. */
const GIVE_UP_MS = 30 * 24 * 60 * 60 * 1000;

const Messages = z.object({ messages: z.array(z.unknown()).max(100_000) }).loose();

export interface DelegationReportsDeps {
  processes: ProcessManager;
  store: DelegationStore;
  log: Logger;
  online(deviceId: string): boolean;
}

export class DelegationReports {
  private readonly deps: DelegationReportsDeps;
  /** Runs from before this start, by remote session id, until they reported. */
  private readonly left = new Map<string, OpenDelegation>();
  private readonly following = new Set<string>();
  private timer: NodeJS.Timeout | undefined;
  private closed = false;

  constructor(deps: DelegationReportsDeps) {
    this.deps = deps;
  }

  /** The server is stopping: runs that end now stay open, and report after the next start. */
  get stopping(): boolean {
    return this.closed;
  }

  /** Delivers a run's result to the session that delegated it, then strikes the run off. */
  async report(delegation: OpenDelegation, result: RemoteTaskResult): Promise<void> {
    if (this.closed) return;
    try {
      const { processes } = this.deps;
      const parent = processes.get(delegation.parentSessionId) ?? (await processes.open({ sessionFile: delegation.parentFile, cwd: delegation.parentCwd, sessionId: delegation.parentSessionId }));
      if (!parent.bridge || !(await parent.bridge.waitConnected(BRIDGE_WAIT_MS))) throw new Error("no bridge");
      await recordUsage(parent, result, delegation.description);
      await parent.bridge.request(TO_BRIDGE.subagentReport, { customType: REMOTE_TASK_NOTIFICATION_TYPE, ...lateReport(result, delegation.description) }, Ok, REPORT_WAIT_MS);
    } catch {
      if (this.closed) return;
      this.deps.log.warn(`the report of remote task ${delegation.sessionId} could not reach the session that delegated it`);
    }
    this.deps.store.remove(delegation.sessionId);
  }

  /** Takes up the runs the store holds from before this start; call once, before any new delegation. */
  recover(): void {
    for (const delegation of this.deps.store.list()) this.left.set(delegation.sessionId, delegation);
    if (this.left.size === 0) return;
    this.timer = setInterval(() => this.tryLeft(), RECOVER_EVERY_MS).unref();
    this.tryLeft();
  }

  close(): void {
    this.closed = true;
    clearInterval(this.timer);
  }

  private tryLeft(): void {
    for (const delegation of this.left.values()) {
      if (this.following.has(delegation.sessionId)) continue;
      const ids = parseRemoteSessionId(delegation.sessionId);
      if (!ids || Date.now() - Date.parse(delegation.startedAt) > GIVE_UP_MS) {
        this.done(delegation);
        continue;
      }
      if (!this.deps.online(ids.deviceId)) continue;
      this.following.add(delegation.sessionId);
      void this.follow(delegation).finally(() => this.following.delete(delegation.sessionId));
    }
  }

  private done(delegation: OpenDelegation): void {
    this.left.delete(delegation.sessionId);
    this.deps.store.remove(delegation.sessionId);
    if (this.left.size === 0) clearInterval(this.timer);
  }

  /** One run from before the restart: taken over (or resumed) on its PC, waited for, reported. */
  private async follow(delegation: OpenDelegation): Promise<void> {
    const base = { pc: delegation.pc, ...(delegation.folder ? { folder: delegation.folder } : {}), sessionId: delegation.sessionId };
    let proc: SessionProcess;
    try {
      proc = this.deps.processes.get(delegation.sessionId) ?? (await this.deps.processes.open({ sessionId: delegation.sessionId, cwd: "" }));
    } catch (error) {
      // 503: the PC is away or still hands the run back; tried again. Anything else: the session is gone.
      if (error instanceof ProcessError && error.status === 503) return;
      if (this.closed) return;
      await this.report(delegation, { ...base, status: "failed", error: `The session on ${delegation.pc} could not be opened again after Pi2Web restarted.` });
      return this.done(delegation);
    }
    const result = await settledResult(proc, delegation.pc).catch(() => undefined);
    if (!result || this.closed) return;
    await this.report(delegation, { ...base, ...result });
    this.done(delegation);
  }
}

/** Waits for the session's run to end (if one is going) and reads its outcome; undefined when pi stopped meanwhile. */
async function settledResult(proc: SessionProcess, pcName: string): Promise<ReturnType<typeof lastRunOutcome> | undefined> {
  let off = () => {};
  const settled = new Promise<"settled">((resolve) => (off = proc.client.onEvent((event) => event.type === "agent_settled" && resolve("settled"))));
  try {
    const state = await getState(proc.client, { timeoutMs: READ_TIMEOUT_MS });
    if (state.isStreaming && (await Promise.race([settled, proc.client.exited.then(() => "exited" as const)])) === "exited") return undefined;
    const { messages } = Messages.parse(await proc.client.request({ type: "get_messages" }, { timeoutMs: READ_TIMEOUT_MS }));
    return lastRunOutcome(messages, pcName);
  } finally {
    off();
  }
}
