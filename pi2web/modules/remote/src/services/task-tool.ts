// The server's side of the bridge's `remote_task` (packages/bridge/src/
// remote-tools.ts, T12.5): which sessions get it, one call as one delegated
// run, Stop as its stop. Whatever pi sends is untrusted: the arguments are
// checked here, and the PC and folder by the delegation and again by the
// runner (its allowed folders, its sandbox and approvals).
import { BridgeError } from "@pi2web/bridge/channel";
import { TO_BRIDGE, type RemoteToolConfig, type ToolAnswer } from "@pi2web/bridge";
import type { RemoteTaskResult, SessionProcess } from "@pi2web/server";
import { z } from "zod";
import type { RemoteDelegation } from "./delegation.ts";

const CallSchema = z.object({ toolCallId: z.string().min(1).max(200), params: z.unknown() });
const TaskArgs = z.object({
  pc: z.string().trim().min(1).max(200),
  folder: z.string().trim().max(4096).optional(),
  prompt: z.string().min(1).max(200_000),
  description: z.string().max(500),
});

export const REMOTE_TASK_DETAILS = "pi2web-remote-task";

export interface TaskToolDeps {
  delegation: RemoteDelegation;
  /** Orchestrator mode is on. */
  enabled(): boolean;
  audit(event: string, fields: Record<string, string | null>): void;
}

export class RemoteTaskTool {
  private readonly deps: TaskToolDeps;
  /** Open calls by process and tool call id: Stop in the session stops them. */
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
      description: `Delegate a task to a paired remote PC. The task runs as a full, inspectable Pi session in one of the PC's folders, under that PC's own sandbox and approval rules, and this call waits for its answer, also while the PC is disconnected for a while. Stopping this call stops the remote run.\n\nPCs and their folders when this session started:\n${list}`,
    };
  }

  async call(proc: SessionProcess, raw: unknown): Promise<ToolAnswer> {
    const parsed = CallSchema.safeParse(raw);
    if (!parsed.success) throw new BridgeError("bad_request", "Invalid remote_task call.");
    const { toolCallId, params } = parsed.data;
    const args = TaskArgs.safeParse(params);
    if (!args.success) return { text: `Invalid remote_task arguments: ${args.error.issues[0]?.path.join(".") || "input"}`, isError: true };
    if (!this.deps.enabled()) return { text: "Orchestrator mode is off.", isError: true };
    const controller = new AbortController();
    const open = this.calls.get(proc) ?? new Map<string, AbortController>();
    this.calls.set(proc, open);
    open.set(toolCallId, controller);
    const { pc, folder, prompt, description } = args.data;
    try {
      const result = await this.deps.delegation.run(
        {
          pc,
          ...(folder ? { folder } : {}),
          prompt,
          name: description.trim() || "Remote task",
          onSession: (sessionId) => this.deps.audit("task.delegated", { sessionId, parentSessionId: proc.sessionId }),
        },
        controller.signal,
      );
      if (result.sessionId) this.deps.audit("task.ended", { sessionId: result.sessionId, status: result.status });
      await recordUsage(proc, result, description.trim());
      return toolAnswer(result, description.trim());
    } finally {
      if (open.get(toolCallId) === controller) open.delete(toolCallId);
    }
  }

  cancel(proc: SessionProcess, raw: unknown): Record<string, never> {
    const parsed = z.object({ toolCallId: z.string().max(200) }).safeParse(raw);
    if (parsed.success) this.calls.get(proc)?.get(parsed.data.toolCallId)?.abort();
    return {};
  }
}

/** The task's usage on the PC, in this session's totals (pi's appendUsage, T12.5/9); a failure only costs the record. */
async function recordUsage(proc: SessionProcess, result: RemoteTaskResult, description: string): Promise<void> {
  if (!result.usage?.length || !proc.bridge) return;
  const run = ["Remote task", result.sessionId, "on", result.pc].filter(Boolean).join(" ");
  const note = `${run}${description ? `: ${description}` : ""}`.slice(0, 500);
  await proc.bridge.request(TO_BRIDGE.usageAppend, { kind: "remote-task", records: result.usage.slice(0, 50), note }, z.object({}).loose()).catch(() => undefined);
}

/** What the model reads (it always names the session) and what the page draws (the card's link to the session). */
export function toolAnswer(result: RemoteTaskResult, description: string): ToolAnswer {
  const where = `${result.pc}${result.folder ? ` (${result.folder})` : ""}`;
  const session = result.sessionId ? ` Session ID: ${result.sessionId}.` : "";
  const output = result.result?.trim();
  let text: string;
  if (result.status === "completed") text = output ? `Remote task on ${where} completed.${session}\n\n${output}` : `Remote task on ${where} completed without text output.${session}`;
  else if (result.status === "aborted") text = `Remote task on ${where} was stopped.${session}${result.error ? ` ${result.error}` : ""}${output ? `\n\nPartial output:\n\n${output}` : ""}`;
  else text = `Remote task on ${where} failed: ${result.error ?? "Unknown error"}${session}${output ? `\n\nPartial output:\n\n${output}` : ""}`;
  const details = result.sessionId
    ? { kind: REMOTE_TASK_DETAILS, sessionId: result.sessionId, pc: result.pc, ...(result.folder ? { folder: result.folder } : {}), description, status: result.status }
    : undefined;
  return { text, ...(details ? { details } : {}), ...(result.status === "failed" ? { isError: true } : {}) };
}
