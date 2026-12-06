// Delegation to a remote PC (T12.5, PLAN §7.9): a task becomes a new session
// in one of the PC's allowed folders, opened through the process manager like
// any remote session, so it shows in the sidebar under the PC and can be
// watched, answered and stopped there. The run is followed to pi's
// `agent_settled`; the session's stream keeps the records of a disconnect and
// hands them over after the reconnect, so a run that ends while the PC is away
// still reports here. A stop is sent at once; a PC out of reach gets it after
// its reconnect, and the caller is answered without waiting for that.
import { abort, prompt, RpcCommandError } from "@pi2web/pi-rpc";
import { ProcessError, type ProcessManager, type RemotePc, type RemoteTaskInput, type RemoteTaskResult, type RemoteTasks, type SessionProcess } from "@pi2web/server";
import { isRecord } from "@pi2web/shared/is-record";
import { remotePath } from "@pi2web/shared/remote-ids";
import { runOutcome } from "@pi2web/shared/run-outcome";
import { runUsage } from "@pi2web/shared/run-usage";
import type { RemoteConnections } from "./connections.ts";

/** After a stop, how long a reachable PC gets to end the run before the caller is answered anyway. */
const STOP_WAIT_MS = 10_000;
const SETUP_TIMEOUT_MS = 30_000;

export interface DelegationDeps {
  connections: RemoteConnections;
  processes: ProcessManager;
  /** Paired devices that are not revoked. */
  devices(): { id: string; name: string }[];
}

type Target = { pc: RemotePc; folder: string } | { error: string };

export class RemoteDelegation implements RemoteTasks {
  private readonly deps: DelegationDeps;

  constructor(deps: DelegationDeps) {
    this.deps = deps;
  }

  pcs(): RemotePc[] {
    return this.deps.devices().map(({ id, name }) => ({
      id,
      name,
      online: this.deps.connections.online(id),
      folders: [...(this.deps.connections.control(id).status?.folders ?? [])],
    }));
  }

  /** The PC and folder a task names; a refusal names what there is instead. */
  target(pcName: string, folderName: string | undefined): Target {
    const pcs = this.pcs();
    const wanted = pcName.trim().toLowerCase();
    const matches = pcs.filter((pc) => pc.id === pcName.trim() || pc.name.toLowerCase() === wanted);
    if (matches.length !== 1) {
      const names = pcs.map((pc) => (pcs.filter((other) => other.name === pc.name).length > 1 ? `${pc.name} (${pc.id})` : pc.name));
      const known = names.length > 0 ? `Paired PCs: ${names.join(", ")}.` : "No remote PC is paired.";
      return { error: matches.length > 1 ? `More than one PC is named ${pcName}; use its id. ${known}` : `No paired PC is named ${pcName}. ${known}` };
    }
    const pc = matches[0] as RemotePc;
    if (!pc.online) return { error: `${pc.name} is not connected, so the task was not started. Try again once it is back.` };
    const folders = pc.folders.length > 0 ? `Its folders: ${pc.folders.join(", ")}.` : "It reported no allowed folders.";
    const folder = folderName?.trim().replace(/(.)\/+$/, "$1");
    if (folder) {
      const inside = pc.folders.some((allowed) => folder === allowed || folder.startsWith(allowed === "/" ? "/" : `${allowed}/`));
      return inside ? { pc, folder } : { error: `${folder} is not one of ${pc.name}'s allowed folders. ${folders}` };
    }
    if (pc.folders.length === 1) return { pc, folder: pc.folders[0] as string };
    return { error: `${pc.name} has ${pc.folders.length === 0 ? "no" : "more than one"} allowed folder; name the folder. ${folders}` };
  }

  async run(input: RemoteTaskInput, signal?: AbortSignal): Promise<RemoteTaskResult> {
    const target = this.target(input.pc, input.folder);
    if ("error" in target) return { status: "failed", pc: input.pc, error: target.error };
    const { pc, folder } = target;
    const base = { pc: pc.name, folder };
    if (signal?.aborted) return { ...base, status: "aborted", error: "The task was stopped before it started." };
    let proc: SessionProcess;
    try {
      proc = await this.deps.processes.open({ cwd: remotePath(pc.id, folder) });
    } catch (error) {
      return { ...base, status: "failed", error: error instanceof ProcessError ? error.message : `${pc.name} did not start a session.` };
    }
    const done = { ...base, sessionId: proc.sessionId };
    input.onSession?.(proc.sessionId, base);
    try {
      await setUp(proc, input);
    } catch (error) {
      return { ...done, status: "failed", error: error instanceof RpcCommandError ? `${pc.name}'s pi refused the session's settings: ${error.message}` : `${pc.name}'s pi did not take the session's settings.` };
    }
    return { ...done, ...(await follow(proc, input.prompt, pc.name, signal)) };
  }
}

async function setUp(proc: SessionProcess, input: RemoteTaskInput): Promise<void> {
  const options = { timeoutMs: SETUP_TIMEOUT_MS };
  if (input.model) await proc.client.request({ type: "set_model", provider: input.model.provider, modelId: input.model.modelId }, options);
  if (input.thinkingLevel) await proc.client.request({ type: "set_thinking_level", level: input.thinkingLevel }, options);
  const name = input.name?.trim().slice(0, 200);
  if (name) await proc.client.request({ type: "set_session_name", name }, options);
}

type Outcome = Pick<RemoteTaskResult, "status" | "result" | "error" | "usage">;

/** Sends the task and follows the run to `agent_settled`, however long the PC is away meanwhile. */
async function follow(proc: SessionProcess, task: string, pcName: string, signal: AbortSignal | undefined): Promise<Outcome> {
  const messages: Record<string, unknown>[] = [];
  let settle = () => {};
  const settled = new Promise<"settled">((resolve) => (settle = () => resolve("settled")));
  const off = proc.client.onEvent((event) => {
    const message = (event as { message?: unknown }).message;
    if (event.type === "message_end" && isRecord(message) && message.role === "assistant") messages.push(message);
    else if (event.type === "agent_settled") settle();
  });
  const exited = proc.client.exited.then(() => "exited" as const);
  let stopped: (value: "stopped") => void = () => {};
  const stop = new Promise<"stopped">((resolve) => (stopped = resolve));
  const onAbort = () => {
    void abort(proc.client).catch(() => undefined);
    stopped("stopped");
  };
  signal?.addEventListener("abort", onAbort, { once: true });
  const outcome = (): Outcome => runOutcome(messages, `The task on ${pcName}`);
  // What the run cost on the PC, whichever way it ended (T12.5/9).
  const withUsage = (result: Outcome): Outcome => {
    const usage = runUsage(messages);
    return usage.length > 0 ? { ...result, usage } : result;
  };
  try {
    if (signal?.aborted) return { status: "aborted", error: "The task was stopped before it started." };
    // A task is never run as a command or a prompt template; the answer may come after a reconnect.
    const started = await Promise.race([prompt(proc.client, { message: task.startsWith("/") ? `Task: ${task}` : task }, { timeoutMs: 0 }), stop, exited]);
    if (started === "handled") return { status: "failed", error: "The task did not start a run." };
    const ended = started === "stopped" || started === "exited" ? started : await Promise.race([settled, stop, exited]);
    if (ended === "exited") return withUsage({ ...outcome(), status: "failed", error: `The session's pi on ${pcName} stopped.` });
    if (ended === "stopped") return withUsage(await stoppedOutcome(proc, pcName, settled, outcome));
    return withUsage(messages.length === 0 && signal?.aborted ? { status: "aborted" } : outcome());
  } catch (error) {
    if (signal?.aborted) return { status: "aborted" };
    return { status: "failed", error: error instanceof RpcCommandError ? `${pcName}'s pi refused the task: ${error.message}` : `${pcName} could not take the task.` };
  } finally {
    off();
    signal?.removeEventListener("abort", onAbort);
  }
}

/** A stop: a reachable PC ends the run within a while; one out of reach gets the stop after its reconnect. */
async function stoppedOutcome(proc: SessionProcess, pcName: string, settled: Promise<unknown>, outcome: () => Outcome): Promise<Outcome> {
  const reachable = proc.remote?.connected === true;
  if (reachable) {
    let timer: NodeJS.Timeout | undefined;
    const ended = await Promise.race([settled.then(() => true), new Promise<boolean>((resolve) => (timer = setTimeout(() => resolve(false), STOP_WAIT_MS)))]);
    clearTimeout(timer);
    if (ended) {
      const { result } = outcome();
      return { status: "aborted", ...(result ? { result } : {}) };
    }
  }
  return {
    status: "aborted",
    error: reachable ? `The stop was sent; ${pcName} has not ended the run yet.` : `${pcName} is not connected; the stop reaches it when it reconnects.`,
  };
}
