// The server's side of the bridge's `remote_task` (packages/bridge/src/
// remote-tools.ts, T12.5): which sessions get it, one call as one delegated
// run, Stop as its stop. Whatever pi sends is untrusted: the arguments are
// checked here, and the PC and folder by the delegation and again by the
// runner (its allowed folders, its sandbox and approvals).
//
// A call waits for its run like a subagent's (T12.5/1): at most `wait_timeout`
// seconds (30 minutes by default), or not at all in background mode. A run that
// outlives its call goes on and reports to the session as a message
// (delegation-reports.ts); Stop in the session then no longer reaches it, its
// own session on the PC stops it. Every run with a session is written down
// until its result was answered or reported, so an orchestrator restart in
// between loses no result (T12.5/5).
import { BridgeError } from "@pi2web/bridge/channel";
import type { RemoteToolConfig, ToolAnswer } from "@pi2web/bridge";
import type { RemoteTaskResult, SessionProcess } from "@pi2web/server";
import { z } from "zod";
import type { DelegationStore, OpenDelegation } from "../models/delegation-store.ts";
import type { RemoteDelegation } from "./delegation.ts";
import type { DelegationReports } from "./delegation-reports.ts";
import { recordUsage, startedAnswer, toolAnswer } from "./task-answer.ts";

const DEFAULT_WAIT_S = 1800;
const MAX_WAIT_S = Math.floor(2_147_483_647 / 1000);

const CallSchema = z.object({ toolCallId: z.string().min(1).max(200), params: z.unknown() });
const TaskArgs = z.object({
  pc: z.string().trim().min(1).max(200),
  folder: z.string().trim().max(4096).optional(),
  prompt: z.string().min(1).max(200_000),
  description: z.string().max(500),
  run_in_background: z.boolean().optional(),
  wait_timeout: z.number().positive().max(MAX_WAIT_S).optional(),
});

export interface TaskToolDeps {
  delegation: RemoteDelegation;
  store: DelegationStore;
  reports: DelegationReports;
  /** Orchestrator mode is on. */
  enabled(): boolean;
  audit(event: string, fields: Record<string, string | null>): void;
}

type First = { ended: RemoteTaskResult } | { started: true } | { waited: true };

export class RemoteTaskTool {
  private readonly deps: TaskToolDeps;
  /** Calls still waiting, by process and tool call id: Stop in the session stops their runs. */
  private readonly calls = new WeakMap<SessionProcess, Map<string, AbortController>>();

  constructor(deps: TaskToolDeps) {
    this.deps = deps;
  }

  /** A session of its own on this machine, with the mode on and a PC paired; never a child, side chat, workflow agent or the control process. */
  config(proc: SessionProcess): RemoteToolConfig {
    const pcs = this.deps.enabled() ? this.deps.delegation.pcs() : [];
    if (pcs.length === 0 || proc.relation !== undefined || proc.remote || proc.sessionId === "control") return { enabled: false, description: "" };
    const list = pcs.map((pc) => `- ${pc.name}${pc.folders.length > 0 ? `: ${pc.folders.join(", ")}` : ""}`).join("\n");
    return {
      enabled: true,
      description: `Delegate a task to a paired remote PC. The task runs as a full, inspectable Pi session in one of the PC's folders, under that PC's own sandbox and approval rules. Use background mode for independent work and foreground mode when the result is needed now. A foreground call waits up to wait_timeout seconds (default 30 minutes), also while the PC is disconnected for a while; stopping it stops the remote run. A run that outlives its call keeps running and reports its result in this conversation on its own when it ends.\n\nPCs and their folders when this session started:\n${list}`,
    };
  }

  async call(proc: SessionProcess, raw: unknown): Promise<ToolAnswer> {
    const parsed = CallSchema.safeParse(raw);
    if (!parsed.success) throw new BridgeError("bad_request", "Invalid remote_task call.");
    const { toolCallId, params } = parsed.data;
    const args = TaskArgs.safeParse(params);
    if (!args.success) return { text: `Invalid remote_task arguments: ${args.error.issues[0]?.path.join(".") || "input"}`, isError: true };
    if (!this.deps.enabled()) return { text: "Orchestrator mode is off.", isError: true };
    const parentFile = proc.sessionFile;
    if (!parentFile) return { text: "This session has no file yet, so it cannot delegate a task.", isError: true };
    const { pc, folder, prompt, run_in_background: background, wait_timeout } = args.data;
    const description = args.data.description.trim();
    const controller = new AbortController();
    const open = this.calls.get(proc) ?? new Map<string, AbortController>();
    this.calls.set(proc, open);
    open.set(toolCallId, controller);

    let delegation: OpenDelegation | undefined;
    let started = () => {};
    const sessionStarted = new Promise<{ started: true }>((resolve) => (started = () => resolve({ started: true })));
    const running = this.deps.delegation.run(
      {
        pc,
        ...(folder ? { folder } : {}),
        prompt,
        name: description || "Remote task",
        onSession: (sessionId, where) => {
          this.deps.audit("task.delegated", { sessionId, parentSessionId: proc.sessionId });
          delegation = { sessionId, parentSessionId: proc.sessionId, parentFile, parentCwd: proc.cwd, ...where, description, startedAt: new Date().toISOString() };
          this.deps.store.add(delegation);
          started();
        },
      },
      controller.signal,
    );
    const waitS = wait_timeout === undefined ? DEFAULT_WAIT_S : Math.ceil(wait_timeout);
    let timer: NodeJS.Timeout | undefined;
    const second: Promise<First> = background ? sessionStarted : new Promise((resolve) => (timer = setTimeout(() => resolve({ waited: true }), waitS * 1000)));
    try {
      const first = await Promise.race([running.then((ended): First => ({ ended })), second]);
      if ("ended" in first) return await this.answer(proc, delegation, first.ended, description);
      // The run goes on without this call: it reports when it ends.
      const going = delegation;
      if (!going) return await this.answer(proc, delegation, await running, description);
      void running.then((result) => this.ended(going, result));
      return startedAnswer(going, description, "waited" in first ? waitS : undefined);
    } finally {
      clearTimeout(timer);
      if (open.get(toolCallId) === controller) open.delete(toolCallId);
    }
  }

  cancel(proc: SessionProcess, raw: unknown): Record<string, never> {
    const parsed = z.object({ toolCallId: z.string().max(200) }).safeParse(raw);
    if (parsed.success) this.calls.get(proc)?.get(parsed.data.toolCallId)?.abort();
    return {};
  }

  /** The call answers with the run's result: its usage is recorded, the run struck off. */
  private async answer(proc: SessionProcess, delegation: OpenDelegation | undefined, result: RemoteTaskResult, description: string): Promise<ToolAnswer> {
    if (result.sessionId) this.deps.audit("task.ended", { sessionId: result.sessionId, status: result.status });
    if (this.deps.reports.stopping && delegation) throw new BridgeError("unavailable", "Pi2Web is restarting; the remote task reports when it is back.");
    await recordUsage(proc, result, description);
    if (delegation) this.deps.store.remove(delegation.sessionId);
    return toolAnswer(result, description);
  }

  /** A run that outlived its call ended: its report goes to the session (unless the server is stopping: then after the next start). */
  private async ended(delegation: OpenDelegation, result: RemoteTaskResult): Promise<void> {
    if (this.deps.reports.stopping) return;
    if (result.sessionId) this.deps.audit("task.ended", { sessionId: result.sessionId, status: result.status });
    await this.deps.reports.report(delegation, result);
  }
}
