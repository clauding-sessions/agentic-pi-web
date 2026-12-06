// The server's side of the bridge's subagent tools (packages/bridge/src/
// subagents.ts): one request per tool call, its answer the tool's result.
// Whatever pi sends is untrusted: the parent is the process whose bridge
// asks, and a call reaches only that session's own children.
import { stat } from "node:fs/promises";
import { BridgeError } from "@pi2web/bridge/channel";
import { readSubagentSettings, TrustStore } from "@pi2web/pi-config";
import { getState } from "@pi2web/pi-rpc";
import type { ServerContext, SessionProcess } from "@pi2web/server";
import { findSessionFile, SessionCatalog, sessionsDir } from "@pi2web/session-files";
import { TO_BRIDGE, type SubagentToolAnswer, type SubagentToolConfig } from "@pi2web/bridge";
import { allowedSubagentProfiles, type SubagentPolicy } from "@pi2web/shared/workflow-session";
import { z } from "zod";
import { createChildFile, readChildFile, type SubagentMetadata } from "./child-file.ts";
import { createChildWorktree, removeChildWorktree } from "./isolation.ts";
import { LegacyExtensionCheck, legacyNotice } from "./legacy.ts";
import { profileSource } from "./profile-service.ts";
import { isThinkingLevel, listProfiles, type SubagentProfile } from "./profiles.ts";
import { backgroundText, finalText, notFoundText, runDetails, TERMINAL, waitTimeoutText, type RunInfo } from "./run-text.ts";
import { newChildId, type Run, type SubagentRuns } from "./runs.ts";
import { agentDescription, childTask, launchOf, launchRefusal, modelArgs, typeDescription, type ParentShare } from "./tool-setup.ts";

const DEFAULT_WAIT_S = 1800;
const MAX_WAIT_S = Math.floor(2_147_483_647 / 1000);
const Id = z.string().trim().min(1).max(200);
const WaitTimeout = z.number().int().min(1).max(MAX_WAIT_S).optional();

const CallSchema = z.object({ tool: z.enum(["Agent", "get_subagent_result", "steer_subagent"]), toolCallId: z.string().min(1).max(200), params: z.unknown() });
const AgentArgs = z.object({
  subagent_type: z.string().max(128).optional(),
  prompt: z.string().min(1).max(200_000),
  resume: z.string().max(200).optional(),
  description: z.string().max(500),
  run_in_background: z.boolean().optional(),
  wait_timeout: WaitTimeout,
  model: z.string().max(300).regex(/^[^-\s][^\s]*$/).optional(),
  input_files: z.array(z.string().max(4_096)).max(8).optional(),
  isolation: z.string().max(50).optional(),
});
const ResultArgs = z.object({ agent_id: Id, wait: z.boolean().optional(), wait_timeout: WaitTimeout });
const SandboxStatus = z.object({ enabled: z.boolean(), network: z.boolean() });
const PrepareAnswer = z.object({
  files: z.array(z.object({ path: z.string().max(4_096), content: z.string() })).max(8),
  context: z.string().max(100_000).optional(),
  codemode: z.boolean(),
});
const SteerArgs = z.object({ agent_id: Id, message: z.string().min(1).max(100_000) });

const error = (text: string): SubagentToolAnswer => ({ text, isError: true });
const answer = (run: RunInfo): SubagentToolAnswer => ({ text: finalText(run), details: runDetails(run), ...(run.status === "failed" ? { isError: true } : {}) });

export class SubagentTools {
  private readonly ctx: ServerContext;
  private readonly runs: SubagentRuns;
  /** Open calls by process and tool call id: Stop in the parent cancels them. */
  private readonly calls = new WeakMap<SessionProcess, Map<string, AbortController>>();

  private readonly legacy: LegacyExtensionCheck;

  constructor(ctx: ServerContext, runs: SubagentRuns) {
    this.ctx = ctx;
    this.runs = runs;
    this.legacy = new LegacyExtensionCheck(ctx.processes);
  }

  /**
   * Whether a session gets the tools: the Settings switch is on, and it is no child, side chat, builder or control
   * process. A workflow agent gets them when its node allows subagents, and sees only the profiles it allows.
   */
  async config(proc: SessionProcess): Promise<SubagentToolConfig> {
    const settings = await readSubagentSettings(this.ctx.config.piAgentDir).catch(() => undefined);
    const policy = policyOf(proc);
    const allowedHere = proc.relation === undefined || (policy !== undefined && policy.mode !== "none");
    if (!settings?.builtInEnabled || !allowedHere || proc.sessionId === "control") return { enabled: false, agentDescription: "", subagentTypeDescription: "" };
    const [profiles, legacy] = await Promise.all([this.enabledProfiles(proc), this.trusted(proc.cwd).then((trusted) => this.legacy.find(proc.cwd, trusted))]);
    return { enabled: true, agentDescription: agentDescription(profiles), subagentTypeDescription: typeDescription(profiles), ...(legacy ? { notice: legacyNotice(legacy) } : {}) };
  }

  /** The enabled profiles this session may start: a workflow agent's node narrows them. */
  private async enabledProfiles(proc: SessionProcess): Promise<SubagentProfile[]> {
    const profiles = (await this.profiles(proc.cwd)).filter((p) => p.enabled);
    const policy = policyOf(proc);
    return policy ? allowedSubagentProfiles(profiles, policy) : profiles;
  }

  async call(proc: SessionProcess, raw: unknown): Promise<SubagentToolAnswer> {
    const parsed = CallSchema.safeParse(raw);
    if (!parsed.success) throw new BridgeError("bad_request", "Invalid subagent call.");
    const { tool, toolCallId, params } = parsed.data;
    const controller = new AbortController();
    const open = this.calls.get(proc) ?? new Map<string, AbortController>();
    this.calls.set(proc, open);
    open.set(toolCallId, controller);
    try {
      if (tool === "Agent") return await this.agent(proc, toolCallId, params, controller.signal);
      if (tool === "get_subagent_result") return await this.result(proc, params, controller.signal);
      return await this.steer(proc, params);
    } finally {
      if (open.get(toolCallId) === controller) open.delete(toolCallId);
    }
  }

  cancel(proc: SessionProcess, raw: unknown): Record<string, never> {
    const toolCallId = z.object({ toolCallId: z.string().max(200) }).safeParse(raw);
    if (toolCallId.success) this.calls.get(proc)?.get(toolCallId.data.toolCallId)?.abort();
    return {};
  }

  private trusted(cwd: string): Promise<boolean> {
    return new TrustStore(this.ctx.config.piAgentDir).status(cwd, this.ctx.config.home).then((s) => s.trusted, () => false);
  }

  private async profiles(cwd: string): Promise<SubagentProfile[]> {
    return listProfiles(await profileSource(this.ctx.config.piAgentDir), cwd, await this.trusted(cwd));
  }

  private async agent(proc: SessionProcess, toolCallId: string, raw: unknown, signal: AbortSignal): Promise<SubagentToolAnswer> {
    const parsed = AgentArgs.safeParse(raw);
    if (!parsed.success) return error(`Invalid Agent arguments: ${parsed.error.issues[0]?.path.join(".") || "input"}`);
    const args = parsed.data;
    const settings = await readSubagentSettings(this.ctx.config.piAgentDir).catch(() => undefined);
    if (!settings?.builtInEnabled) return error("Subagents are switched off in Settings.");
    const parentFile = proc.sessionFile;
    if (!parentFile) return error("This session has no file yet, so it cannot start a subagent.");
    const resume = args.resume?.trim();
    // A child of a sandboxed session runs in the same sandbox; unknown counts as sandboxed.
    const sandbox = await this.sandboxOf(proc);
    if (!sandbox) return error("The sandbox state of this session could not be read, so no subagent was started.");
    let run: Run;
    if (resume) {
      const creationOptions = [args.model?.trim() && "model", args.input_files?.length && "input_files", args.isolation?.trim() && "isolation"].filter(Boolean);
      if (creationOptions.length > 0) return error(`${creationOptions.join(", ")} only apply to new subagents. Omit them to resume the existing session, or start a new subagent.`);
      const child = await this.findChild(proc, resume);
      if (!child) return error(notFoundText(resume, await this.candidates(proc.sessionId)));
      if (policyOf(proc) && !(await this.enabledProfiles(proc)).some((p) => p.name === child.meta.profile)) return error(notAllowedText(child.meta.profile, await this.enabledProfiles(proc)));
      if (this.runs.live(resume) || this.ctx.processes.get(resume)?.busy) return error(`Subagent ${resume} is still running. Steer it with steer_subagent or wait for its result.`);
      if (!(await stat(child.cwd).then((s) => s.isDirectory(), () => false))) return error(`Subagent ${resume} cannot be resumed: its folder no longer exists. Start a new subagent instead.`);
      if (sandbox.enabled && !(child.sandbox?.enabled && (sandbox.network || !child.sandbox.network))) return error(`Subagent ${resume} was started outside this session's sandbox and cannot be resumed in it. Start a new subagent instead.`);
      const description = args.description.trim();
      // Every run counts its turns from zero, a resume included, under the profile's current limit.
      const maxTurns = policyOf(proc)?.overrides[child.meta.profile]?.maxTurns ?? (await this.profiles(proc.cwd)).find((p) => p.name === child.meta.profile)?.maxTurns;
      run = this.runs.launch({
        info: { sessionId: resume, sessionPath: child.path, parentSessionId: proc.sessionId, parentToolCallId: toolCallId, profile: child.meta.profile, description: description || child.meta.description, task: args.prompt, runInBackground: args.run_in_background ?? child.meta.runInBackground, status: "queued", createdAt: new Date().toISOString(), resumed: true, ...worktreeOf(child.meta) },
        cwd: child.cwd,
        parentCwd: proc.cwd,
        parentFile,
        ...(description && description !== child.meta.description ? { name: description } : {}),
        ...(maxTurns ? { maxTurns } : {}),
      });
    } else {
      const profiles = await this.enabledProfiles(proc);
      const named = args.subagent_type?.trim();
      const found = named ? profiles.find((p) => p.name.toLowerCase() === named.toLowerCase()) : profiles.find((p) => p.name === "general-purpose");
      const available = profiles.map((p) => p.name).join(", ") || "none";
      if (!found) return error(named ? `Unknown subagent type: ${named}. Available types: ${available}.` : `subagent_type is required: general-purpose is not enabled. Available types: ${available}.`);
      // A workflow agent's node may set the model, thinking and background mode per profile (06 §5.2); its model beats the call's.
      const override = policyOf(proc)?.overrides[found.name];
      const thinking = override?.thinking;
      const profile = { ...found, ...(isThinkingLevel(thinking) ? { thinking } : {}), ...(override?.maxTurns ? { maxTurns: override.maxTurns } : {}), ...(override?.isolation ? { isolation: override.isolation } : {}) };
      if (override?.model) args.model = override.model;
      if (override?.runInBackground !== undefined) args.run_in_background = override.runInBackground;
      // A profile's `off` beats the call; a node's override decides for the profile (Pi Web alike).
      const isolated = profile.isolation !== "off" && (override?.isolation === "worktree" || args.isolation?.trim() === "worktree" || profile.isolation === "worktree");
      const refusal = launchRefusal(profile);
      if (refusal) return error(refusal);
      const share = await this.share(proc, profile, args);
      if (typeof share === "string") return error(share);
      const state = await getState(proc.client, { timeoutMs: 5_000 }).catch(() => undefined);
      const sessionId = newChildId();
      const createdAt = new Date().toISOString();
      const description = args.description.trim() || profile.displayName;
      const runInBackground = args.run_in_background ?? profile.runInBackground;
      const worktree = isolated ? await createChildWorktree(proc.cwd) : undefined;
      if (typeof worktree === "string") return error(worktree);
      const placed = worktree ? { worktreePath: worktree.path, worktreeBranch: worktree.branch } : {};
      const meta = { version: 1 as const, parentSessionId: proc.sessionId, parentSessionPath: parentFile, parentToolCallId: toolCallId, profile: profile.name, description, task: args.prompt, runInBackground, createdAt, resourceSnapshot: launchOf(profile, share), ...placed };
      let sessionPath: string;
      try {
        sessionPath = await createChildFile(sessionId, worktree?.path ?? proc.cwd, parentFile, description, meta, sandbox);
      } catch {
        if (worktree) await removeChildWorktree(proc.cwd, worktree.path);
        return error("The subagent's session file could not be written.");
      }
      run = this.runs.launch({
        info: { sessionId, sessionPath, parentSessionId: proc.sessionId, parentToolCallId: toolCallId, profile: profile.name, description, task: args.prompt, runInBackground, status: "queued", createdAt, ...placed },
        cwd: worktree?.path ?? proc.cwd,
        parentCwd: proc.cwd,
        ...(worktree ? { removeWorktree: worktree.path } : {}),
        parentFile,
        firstArgs: modelArgs(args.model, profile, state),
        ...(profile.maxTurns ? { maxTurns: profile.maxTurns } : {}),
        prompt: childTask(args.prompt, profile, share),
      });
    }
    if (run.info.runInBackground) return { text: backgroundText(run.info), details: runDetails(run.info) };
    // Stop in the parent stops a foreground child; once its wait expired, the child is on its own.
    const onCancel = () => run.stop();
    signal.addEventListener("abort", onCancel, { once: true });
    const timeoutMs = (args.wait_timeout ?? DEFAULT_WAIT_S) * 1000;
    const done = await within(run.completion, timeoutMs);
    signal.removeEventListener("abort", onCancel);
    if (done) return answer(done);
    run.report = true;
    return { text: `${waitTimeoutText(run.info, timeoutMs)} Its completion report will arrive automatically.`, details: runDetails(run.info) };
  }

  private async result(proc: SessionProcess, raw: unknown, signal: AbortSignal): Promise<SubagentToolAnswer> {
    const parsed = ResultArgs.safeParse(raw);
    if (!parsed.success) return error(`Invalid get_subagent_result arguments: ${parsed.error.issues[0]?.path.join(".") || "input"}`);
    const { agent_id: id, wait, wait_timeout } = parsed.data;
    let info = await this.lookup(proc, id);
    if (!info) return error(notFoundText(id, await this.candidates(proc.sessionId)));
    const live = this.runs.live(id);
    if (wait && live && !TERMINAL.has(info.status)) {
      const timeoutMs = (wait_timeout ?? DEFAULT_WAIT_S) * 1000;
      const done = await within(live.completion, timeoutMs, signal);
      if (!done) return { text: waitTimeoutText(live.info, timeoutMs), details: runDetails(live.info) };
      info = done;
    }
    await this.runs.markConsumed(info, proc);
    return answer(info);
  }

  private async steer(proc: SessionProcess, raw: unknown): Promise<SubagentToolAnswer> {
    const parsed = SteerArgs.safeParse(raw);
    if (!parsed.success) return error(`Invalid steer_subagent arguments: ${parsed.error.issues[0]?.path.join(".") || "input"}`);
    const { agent_id: id, message } = parsed.data;
    const live = this.runs.live(id);
    const child = live?.info.parentSessionId === proc.sessionId ? this.ctx.processes.get(id) : undefined;
    if (!live || live.info.status !== "running" || !child) return error(`Subagent ${id} is not running.`);
    try {
      await child.client.request({ type: "steer", message });
    } catch {
      return error(`Subagent ${id} did not take the message.`);
    }
    return { text: `Steering message sent to ${id}.` };
  }

  /** A run of this parent: live, else read from the child's file (a run nothing finishes any more reads `interrupted`). */
  private async lookup(proc: SessionProcess, id: string): Promise<RunInfo | undefined> {
    const live = this.runs.live(id);
    if (live) return live.info.parentSessionId === proc.sessionId ? live.info : undefined;
    const child = await this.findChild(proc, id);
    if (!child) return undefined;
    const { meta, result } = child;
    return {
      sessionId: id,
      sessionPath: child.path,
      parentSessionId: meta.parentSessionId,
      parentToolCallId: meta.parentToolCallId,
      profile: meta.profile,
      description: meta.description,
      task: meta.task,
      runInBackground: meta.runInBackground,
      createdAt: meta.createdAt,
      status: result?.status ?? "interrupted",
      ...(result?.completedAt ? { completedAt: result.completedAt } : {}),
      ...(result?.result ? { result: result.result } : {}),
      ...(result?.error ? { error: result.error } : {}),
      ...worktreeOf(meta),
      ...(result?.worktreeCleanupError ? { worktreeCleanupError: result.worktreeCleanupError } : {}),
      ...(typeof result?.worktreeExists === "boolean" ? { worktreeExists: result.worktreeExists } : {}),
    };
  }

  /**
   * What a new child takes from its parent, read by the parent's bridge where its files are: `input_files`
   * (sized for the child's model), the parent's context for `inherit_context`, whether the parent runs Code
   * mode for `codemode: inherit`. A text is the refusal the parent's model reads.
   */
  private async share(proc: SessionProcess, profile: SubagentProfile, args: z.infer<typeof AgentArgs>): Promise<ParentShare | string> {
    const inputFiles = args.input_files ?? [];
    if (inputFiles.length === 0 && !profile.inheritContext && profile.codemode !== "inherit") return { codemode: false, files: [] };
    const model = args.model?.trim() || profile.model;
    const request = { ...(inputFiles.length > 0 ? { inputFiles } : {}), ...(model ? { model } : {}), ...(profile.inheritContext ? { inheritContext: true } : {}) };
    if (!proc.bridge) return "This session's bridge is not connected, so the subagent cannot take anything from it.";
    return proc.bridge.request(TO_BRIDGE.subagentPrepare, request, PrepareAnswer).catch((e: unknown) =>
      e instanceof BridgeError && e.code === "bad_request" ? e.message : "This session could not hand its files or context to the subagent.",
    );
  }

  /** The parent's sandbox as its bridge reports it; undefined when it cannot be read. */
  private async sandboxOf(proc: SessionProcess): Promise<{ enabled: boolean; network: boolean } | undefined> {
    const status = await proc.bridge?.request(TO_BRIDGE.sandboxGet, undefined, SandboxStatus).catch(() => undefined);
    return status && { enabled: status.enabled, network: status.network };
  }

  private async findChild(proc: SessionProcess, id: string) {
    if (!/^[\w-]{1,128}$/.test(id)) return undefined;
    const found = await findSessionFile(await sessionsDir(this.ctx.config), id).catch(() => undefined);
    if (!found) return undefined;
    const { meta, result, sandbox } = await readChildFile(found.path).catch(() => ({ meta: undefined, result: undefined, sandbox: undefined }));
    if (meta?.parentSessionId !== proc.sessionId) return undefined;
    return { path: found.path, cwd: found.cwd, meta, result, sandbox };
  }

  private async candidates(parentId: string): Promise<{ id: string; description: string }[]> {
    const sessions = await SessionCatalog.shared(this.ctx.config).list({ allowStale: true }).catch(() => []);
    return sessions
      .filter((s) => s.relation?.kind === "subagent" && s.relation.parentSessionId === parentId)
      .sort((a, b) => b.created.localeCompare(a.created))
      .slice(0, 10)
      .map((s) => ({ id: s.id, description: s.relation?.kind === "subagent" ? s.relation.description : "" }));
  }
}

/** An isolated child's worktree, as its metadata names it. */
function worktreeOf(meta: SubagentMetadata): Pick<RunInfo, "worktreePath" | "worktreeBranch"> {
  return typeof meta.worktreePath === "string" && typeof meta.worktreeBranch === "string" ? { worktreePath: meta.worktreePath, worktreeBranch: meta.worktreeBranch } : {};
}

/** A workflow agent's subagent policy (its file's entry, read by the server when pi started); undefined for any other session. */
function policyOf(proc: SessionProcess): SubagentPolicy | undefined {
  return proc.workflow?.kind === "workflow" ? proc.workflow.policy : undefined;
}

function notAllowedText(profile: string, allowed: readonly SubagentProfile[]): string {
  return `This workflow agent may not start "${profile}". ${allowed.length > 0 ? `Allowed: ${allowed.map((p) => p.name).join(", ")}.` : "It may start no subagents."}`;
}

/** The promise's value, or undefined once `timeoutMs` passed or `signal` aborted. */
async function within<T>(promise: Promise<T>, timeoutMs: number, signal?: AbortSignal): Promise<T | undefined> {
  let timer: NodeJS.Timeout | undefined;
  let onAbort = () => {};
  try {
    return await Promise.race([
      promise,
      new Promise<undefined>((resolve) => {
        timer = setTimeout(() => resolve(undefined), timeoutMs);
        onAbort = () => resolve(undefined);
        signal?.addEventListener("abort", onAbort, { once: true });
      }),
    ]);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
  }
}
