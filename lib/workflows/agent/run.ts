// [agentic-fork] One run of a Pi Agent node for one item (06-pi-agent.md §7): plan, worktree, session
// (new · persistent · forkTemplate), prompt, then fallback models and structured-output
// corrections in the same session, subagent costs, worktree cleanup and the output item.

import { WorkflowError } from "../errors";
import type { ExecuteContext } from "../node-types";
import type { Item, Usage } from "../types";
import type { WorkflowRunMetadata } from "./meta";
import { classifyProviderError, correctionPrompt, extractJson, structuredOutputInstruction, validateJsonSchema } from "./output";
import type { AgentPlan, ModelRef } from "./plan";
import { agentPersistence, getAgentSessionDriver, type AgentEventLike, type AgentSessionDriver, type AgentSessionLike } from "./session";
import { waitForProviderSlot } from "./rate-limit";

const SETTLE_STABLE_MS = 500;
const POLL_MS = 50;
const ABORT_WAIT_MS = 10_000;
const MAX_PROMPT_IMAGES = 8;
/** How often a node with a budget reads the usage of its running subagents (06 §5.2). */
const SUBAGENT_USAGE_POLL_MS = 2000;

export interface PiAgentOutput {
  text: string;
  structured?: unknown;
  sessionId: string;
  sessionPath: string;
  sessionUrl: string;
  agentProfile?: string;
  model: { provider: string; modelId: string; thinkingLevel?: string } | null;
  usedFallback?: { provider: string; modelId: string };
  stopReason: "stop" | "maxTurns" | "aborted" | "error";
  turns: number;
  toolCalls: number;
  tokens: Usage;
  costUsd: number | null;
  durationMs: number;
  writtenFiles?: { path: string; operation: "write" | "edit" }[];
  subagents?: { sessionId: string; profile: string; status: string; costUsd: number | null }[];
  worktreePath?: string;
  worktreeBranch?: string;
  worktreeRemoved?: boolean;
  worktreePatch?: string;
  memoryKey?: string;
  transcript?: unknown[];
  hints?: string[];
}

export interface AgentRunOptions {
  ctx: ExecuteContext;
  itemIndex: number;
  plan: AgentPlan;
  prompt: string;
  images: { type: "image"; data: string; mimeType: string }[];
  limits: { maxTurns: number; timeoutMs: number; maxCostUsd?: number; maxTokens?: number };
  /** How long the session stays open after the run (06 §3); undefined: Pi Web's idle timeout. */
  keepSessionAliveMs?: number;
  dialogPolicy: "cancel" | "fail";
  waitForSubagents: boolean;
  includeWrittenFiles: boolean;
  includeTranscript: "none" | "final" | "messages";
  sessionMode: "new" | "persistent" | "forkTemplate";
  memoryKey: string;
  templateSessionId?: string;
  keepSessionOnConfigChange: boolean;
  worktreeCleanup: "always" | "onSuccess" | "never";
}

interface Collected {
  turns: number;
  toolCalls: number;
  tokens: Usage;
  costUsd: number;
  costKnown: boolean;
  assistantMessages: { content: unknown[]; stopReason?: string; errorMessage?: string }[];
  toolResults: Map<string, unknown>;
  subagentSessions: Map<string, { profile: string; status: string }>;
  hints: string[];
}

function emptyCollected(): Collected {
  return {
    turns: 0,
    toolCalls: 0,
    tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    costUsd: 0,
    costKnown: false,
    assistantMessages: [],
    toolResults: new Map(),
    subagentSessions: new Map(),
    hints: [],
  };
}

function textOf(content: unknown[]): string {
  return content
    .filter((block): block is { type: "text"; text: string } => Boolean(block && typeof block === "object" && (block as { type?: unknown }).type === "text"))
    .map((block) => block.text)
    .join("");
}

async function waitUntil(predicate: () => boolean): Promise<void> {
  while (!predicate()) await new Promise((resolve) => setTimeout(resolve, POLL_MS));
}

/** Serialises runs of one persistent session key (06 §6). */
function persistentLock(key: string): Promise<() => void> {
  const scope = globalThis as { __piWebAgentSessionLocks?: Map<string, Promise<void>> };
  const locks = (scope.__piWebAgentSessionLocks ??= new Map());
  const previous = locks.get(key) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((resolve) => { release = resolve; });
  const chained = previous.then(() => current);
  locks.set(key, chained);
  return previous.then(() => () => {
    release();
    if (locks.get(key) === chained) locks.delete(key);
  });
}

function workflowSlug(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 32) || "workflow";
}

export async function runAgent(options: AgentRunOptions): Promise<Item> {
  const { ctx, itemIndex, plan } = options;
  const driver = getAgentSessionDriver();
  const startedAt = Date.now();
  const hints = [...plan.hints];

  if (plan.model && (await driver.checkModel?.(plan.model)) === false) {
    throw new WorkflowError("model_unavailable", `Model ${plan.model.provider}/${plan.model.modelId} is not available (unknown, or its provider has no credentials)`, { itemIndex });
  }

  // ---- worktree per run (06 §9)
  let cwd = plan.cwd;
  let worktree: { path: string; branch: string } | undefined;
  if (plan.isolation === "worktree") {
    if (!driver.createWorktree) throw new WorkflowError("worktree_failed", "Worktrees are not available here", { itemIndex });
    const branch = `pi-workflow/${workflowSlug(ctx.workflow.name)}/${ctx.execution.id.slice(0, 8)}-${workflowSlug(ctx.node.name)}${itemIndex ? `-${itemIndex}` : ""}`;
    try {
      worktree = await driver.createWorktree(plan.cwd, branch);
    } catch (error) {
      throw new WorkflowError("worktree_failed", `The worktree could not be created: ${error instanceof Error ? error.message : String(error)}`, { itemIndex });
    }
    cwd = worktree.path;
  }

  const meta: WorkflowRunMetadata = {
    version: 1,
    workflowId: ctx.workflow.id,
    workflowName: ctx.workflow.name,
    executionId: ctx.execution.id,
    nodeId: ctx.node.id,
    nodeName: ctx.node.name,
    runIndex: ctx.runIndex,
    itemIndex,
    ...(plan.profileName ? { agentProfile: plan.profileName } : {}),
    profileHash: plan.profileHash,
    createdAt: new Date(startedAt).toISOString(),
    ...(options.sessionMode === "persistent" ? { memoryKey: options.memoryKey } : {}),
    ...(worktree ? { worktreePath: worktree.path, worktreeBranch: worktree.branch } : {}),
    ...(plan.resourceSnapshot ? { resourceSnapshot: plan.resourceSnapshot } : {}),
    subagentPolicy: plan.subagentPolicy,
    ...(plan.workflowTools.length ? { workflowTools: plan.workflowTools } : {}),
  };
  const createInput = {
    cwd,
    title: `${ctx.workflow.name} · ${ctx.node.name}`,
    meta,
    ...(plan.model ? { model: { provider: plan.model.provider, modelId: plan.model.modelId } } : {}),
    ...(plan.model?.thinkingLevel ? { thinkingLevel: plan.model.thinkingLevel } : {}),
    ...(plan.toolNames !== undefined ? { toolNames: plan.toolNames } : {}),
  };

  // ---- the session (06 §6)
  let releaseLock: (() => void) | undefined;
  let session: AgentSessionLike;
  let reused = false;
  try {
    if (options.sessionMode === "persistent") {
      releaseLock = await persistentLock(`${ctx.workflow.id}\0${ctx.node.id}\0${options.memoryKey}`);
      const record = driver.persistent?.get(ctx.workflow.id, ctx.node.id, options.memoryKey);
      const sameConfig = record && (options.keepSessionOnConfigChange || record.profileHash === plan.profileHash);
      if (record && sameConfig && driver.openSession) {
        try {
          session = await driver.openSession(record.sessionId, record.sessionPath);
          reused = true;
        } catch {
          hints.push("The remembered session could not be reopened; a new one started");
          session = await driver.createSession(createInput);
        }
      } else {
        if (record && !sameConfig) hints.push(`The configuration changed; a new session replaces ${record.sessionId}`);
        session = await driver.createSession(createInput);
      }
      driver.persistent?.set(ctx.workflow.id, ctx.node.id, options.memoryKey, { sessionId: session.sessionId, sessionPath: session.sessionFile, profileHash: plan.profileHash });
    } else if (options.sessionMode === "forkTemplate") {
      if (!options.templateSessionId) throw new WorkflowError("invalid_parameter", "Choose the template session", { itemIndex });
      if (!driver.forkTemplate) throw new WorkflowError("invalid_parameter", "Template sessions are not available here", { itemIndex });
      session = await driver.forkTemplate(options.templateSessionId, createInput);
    } else {
      session = await driver.createSession(createInput);
    }
  } catch (error) {
    releaseLock?.();
    if (worktree) await driver.removeWorktree?.(plan.cwd, worktree.path, { force: true, savePatch: false }).catch(() => undefined);
    if (error instanceof WorkflowError) throw error;
    throw new WorkflowError("session_start_failed", `The agent session could not start: ${error instanceof Error ? error.message : String(error)}`, { cause: error, itemIndex });
  }

  try {
    return await driveSession({ options, driver, session, startedAt, hints, worktree, reused });
  } finally {
    releaseLock?.();
    if (options.keepSessionAliveMs !== undefined) void driver.releaseAfter?.(session.sessionId, options.keepSessionAliveMs).catch(() => undefined);
  }
}

interface DriveInput {
  options: AgentRunOptions;
  driver: AgentSessionDriver;
  session: AgentSessionLike;
  startedAt: number;
  hints: string[];
  worktree: { path: string; branch: string } | undefined;
  reused: boolean;
}

async function currentModel(session: AgentSessionLike): Promise<{ provider: string; modelId: string; thinkingLevel?: string } | undefined> {
  const state = await session.send({ type: "get_state" }).catch(() => undefined) as { model?: { provider: string; id: string }; thinkingLevel?: string } | undefined;
  return state?.model ? { provider: state.model.provider, modelId: state.model.id, ...(state.thinkingLevel ? { thinkingLevel: state.thinkingLevel } : {}) } : undefined;
}

async function driveSession(input: DriveInput): Promise<Item> {
  const { options, driver, session, startedAt, hints, worktree } = input;
  const { ctx, itemIndex, plan } = options;

  let actualModel = await currentModel(session);
  if (plan.model && !input.reused && (!actualModel || actualModel.provider !== plan.model.provider || actualModel.modelId !== plan.model.modelId)) {
    throw new WorkflowError("model_unavailable", `Model ${plan.model.provider}/${plan.model.modelId} is not available (not configured or not signed in)`, { itemIndex });
  }
  if (!actualModel) throw new WorkflowError("model_unavailable", "No model is available: configure a provider in Settings › Models", { itemIndex });

  const collected = emptyCollected();
  const record = (status: "running" | "success" | "error" | "canceled") => ctx.sendProgress({
    kind: "agent_run",
    itemIndex,
    sessionId: session.sessionId,
    sessionPath: session.sessionFile,
    status,
    provider: actualModel!.provider,
    modelId: actualModel!.modelId,
    costUsd: collected.costUsd,
    tokensInput: collected.tokens.input,
    tokensOutput: collected.tokens.output,
    startedAt: new Date(startedAt).toISOString(),
    ...(status !== "running" ? { stoppedAt: new Date().toISOString() } : {}),
  });
  ctx.sendProgress({ kind: "agent_session", itemIndex, sessionId: session.sessionId });
  record("running");

  let stopError: WorkflowError | undefined;
  let abortedAt = 0;
  const requestAbort = (error: WorkflowError) => {
    if (stopError) return;
    stopError = error;
    abortedAt = Date.now();
    void session.send({ type: "abort" }).catch(() => undefined);
    // A background subagent does not follow the parent's abort: stop the ones this run started.
    for (const childId of collected.subagentSessions.keys()) void driver.abortSession?.(childId).catch(() => undefined);
  };
  const noteSubagent = (details: { kind?: string; sessionId?: string; profile?: string; status?: string } | undefined) => {
    if (details?.kind === "pi-web-subagent" && typeof details.sessionId === "string") {
      collected.subagentSessions.set(details.sessionId, { profile: details.profile ?? "", status: details.status ?? "" });
    }
  };

  const onEvent = (event: AgentEventLike) => {
    switch (event.type) {
      case "message_update": {
        // Token deltas for a hosted chat that streams the answer (P6); nothing else reads them.
        const update = event.assistantMessageEvent as { type?: string; delta?: unknown } | undefined;
        if (update?.type === "text_delta" && typeof update.delta === "string" && update.delta) ctx.sendProgress({ kind: "agent_delta", itemIndex, delta: update.delta });
        return;
      }
      case "message_end": {
        const message = event.message as { role?: string; content?: unknown; usage?: { input?: number; output?: number; cacheRead?: number; cacheWrite?: number; cost?: { total?: number } }; stopReason?: string; errorMessage?: string; toolCallId?: string; toolName?: string; details?: unknown } | undefined;
        if (message?.role === "toolResult" && typeof message.toolCallId === "string") {
          collected.toolResults.set(message.toolCallId, message);
          noteSubagent(message.details as Parameters<typeof noteSubagent>[0]);
          return;
        }
        if (message?.role !== "assistant") return;
        const content = Array.isArray(message.content) ? message.content : [];
        collected.assistantMessages.push({ content, ...(message.stopReason ? { stopReason: message.stopReason } : {}), ...(message.errorMessage ? { errorMessage: message.errorMessage } : {}) });
        const usage = message.usage;
        if (usage) {
          const tokens: Usage = { input: usage.input ?? 0, output: usage.output ?? 0, cacheRead: usage.cacheRead ?? 0, cacheWrite: usage.cacheWrite ?? 0 };
          const cost = typeof usage.cost?.total === "number" ? usage.cost.total : 0;
          if (typeof usage.cost?.total === "number") collected.costKnown = true;
          collected.tokens = {
            input: collected.tokens.input + tokens.input,
            output: collected.tokens.output + tokens.output,
            cacheRead: collected.tokens.cacheRead + tokens.cacheRead,
            cacheWrite: collected.tokens.cacheWrite + tokens.cacheWrite,
          };
          collected.costUsd += cost;
          ctx.addCost({ costUsd: cost, tokens });
          checkBudget();
        }
        const text = textOf(content);
        if (text) ctx.sendProgress({ kind: "agent_text", itemIndex, text: text.slice(0, 2000) });
        return;
      }
      case "turn_end":
        collected.turns += 1;
        if (collected.turns >= options.limits.maxTurns) {
          requestAbort(new WorkflowError("max_turns_reached", `The agent reached its limit of ${options.limits.maxTurns} turns`));
        }
        return;
      case "tool_execution_update":
        // A subagent tool reports its child's session id while the child runs.
        noteSubagent((event.partialResult as { details?: Parameters<typeof noteSubagent>[0] } | undefined)?.details);
        return;
      case "tool_execution_start":
        collected.toolCalls += 1;
        if (typeof event.toolName === "string") ctx.sendProgress({ kind: "agent_tool", itemIndex, toolName: event.toolName, phase: "start" });
        return;
      case "extension_ui_request": {
        const method = event.method as string | undefined;
        const blocking = method === "select" || method === "confirm" || method === "input" || method === "editor" || (method === "custom" && event.closed !== true);
        const title = typeof event.title === "string" ? event.title : method ?? "dialog";
        if (!blocking) {
          if (method === "notify" && typeof event.message === "string" && collected.hints.length < 50) collected.hints.push(event.message);
          return;
        }
        const answer = () => {
          if (options.dialogPolicy === "fail") {
            requestAbort(new WorkflowError("dialog_requires_input", `An extension asked "${title}" and nobody can answer in a workflow`));
          } else {
            collected.hints.push(`Dialog "${title}" was cancelled`);
            void session.send({ type: "extension_ui_response", id: event.id, cancelled: true }).catch(() => undefined);
          }
        };
        // A page that has the session open gets up to 60 s to answer (06 §8).
        if (driver.isWatched?.(session.sessionId)) setTimeout(answer, 60_000).unref?.();
        else answer();
        return;
      }
      default:
        return;
    }
  };

  // Subagent sessions count toward this node's budget (06 §5.2); their usage is read from their files.
  let subagentCost = 0;
  let subagentTokens = 0;
  function checkBudget(): void {
    const totalTokens = collected.tokens.input + collected.tokens.output + collected.tokens.cacheRead + collected.tokens.cacheWrite + subagentTokens;
    if (options.limits.maxCostUsd !== undefined && collected.costUsd + subagentCost > options.limits.maxCostUsd) {
      requestAbort(new WorkflowError("budget_exceeded", `The node budget of $${options.limits.maxCostUsd} was exceeded`));
    } else if (options.limits.maxTokens !== undefined && totalTokens > options.limits.maxTokens) {
      requestAbort(new WorkflowError("budget_exceeded", `The node budget of ${options.limits.maxTokens} tokens was exceeded`));
    }
  }

  /** Sends one prompt and waits until the session (and, if asked, its subagents) settled. */
  const turn = async (message: string, images: AgentRunOptions["images"] = []): Promise<void> => {
    if (ctx.signal.aborted) onAbort();
    if (stopError) return;
    // Provider rate limit (Settings › Workflows): wait for a free slot of the session's provider.
    const limits = agentPersistence()?.providerRateLimits?.() ?? {};
    const provider = Object.keys(limits).length ? (await currentModel(session))?.provider : undefined;
    const perMinute = provider ? limits[provider] : undefined;
    if (provider && perMinute) {
      const waited = await waitForProviderSlot(provider, perMinute, ctx.signal).catch((error: unknown) => {
        if (!stopError) throw error;
        return 0;
      });
      if (waited > 0) hints.push(`Waited ${Math.round(waited / 1000)} s for the ${provider} rate limit`);
      if (stopError) return;
    }
    try {
      await session.send({ type: "prompt", message, ...(images.length ? { images } : {}) });
    } catch (error) {
      if (!stopError) throw new WorkflowError("agent_error", `The agent could not run: ${error instanceof Error ? error.message : String(error)}`, { itemIndex });
    }
    // Settled: not running and no unsettled subagent for SETTLE_STABLE_MS (a subagent's end
    // starts a new parent turn, 06 §7 step 9). After an abort, wait at most ABORT_WAIT_MS.
    let stableSince = 0;
    await waitUntil(() => {
      if (!session.isAlive()) return true;
      if (stopError && abortedAt && Date.now() - abortedAt > ABORT_WAIT_MS) return true;
      const busy = session.isRunning() || (!stopError && options.waitForSubagents && driver.hasUnsettledSubagents(session.sessionId));
      if (busy) {
        stableSince = 0;
        return false;
      }
      if (stopError) return true;
      stableSince ||= Date.now();
      return Date.now() - stableSince >= SETTLE_STABLE_MS;
    });
  };

  const unsubscribe = session.onEvent(onEvent);
  // With a budget, the running subagents' usage counts while they run, not only at the end.
  let polling = false;
  const usagePoll = (options.limits.maxCostUsd !== undefined || options.limits.maxTokens !== undefined) && driver.sessionUsage
    ? setInterval(() => {
      if (polling || stopError || collected.subagentSessions.size === 0) return;
      polling = true;
      void Promise.all([...collected.subagentSessions.keys()].map((childId) => driver.sessionUsage!(childId).catch(() => null)))
        .then((usages) => {
          let cost = 0;
          let tokens = 0;
          for (const usage of usages) {
            if (!usage) continue;
            cost += usage.costUsd;
            tokens += usage.tokens.input + usage.tokens.output + usage.tokens.cacheRead + usage.tokens.cacheWrite;
          }
          subagentCost = cost;
          subagentTokens = tokens;
          checkBudget();
        })
        .finally(() => {
          polling = false;
        });
    }, SUBAGENT_USAGE_POLL_MS)
    : undefined;
  usagePoll?.unref?.();
  function onAbort(): void {
    const reason: unknown = ctx.signal.reason;
    requestAbort(reason instanceof WorkflowError ? reason : new WorkflowError("canceled", "The execution was canceled"));
  }
  ctx.signal.addEventListener("abort", onAbort, { once: true });
  const timeout = setTimeout(() => requestAbort(new WorkflowError("agent_timeout", `The agent did not finish within ${Math.round(options.limits.timeoutMs / 1000)} s`)), options.limits.timeoutMs);

  let usedFallback: ModelRef | undefined;
  let structured: unknown;
  let lastText = "";
  try {
    const prompt = plan.outputParser ? `${options.prompt}\n${structuredOutputInstruction(plan.outputParser.schema)}` : options.prompt;
    await turn(prompt, options.images.slice(0, MAX_PROMPT_IMAGES));

    // Fallback models (06 §5.3): after pi's own retries, a matching provider error switches model.
    for (const fallback of plan.fallbacks) {
      const last = collected.assistantMessages[collected.assistantMessages.length - 1];
      if (stopError || last?.stopReason !== "error") break;
      const kind = classifyProviderError(last.errorMessage ?? "");
      if (!fallback.on.includes(kind)) continue;
      try {
        await session.send({ type: "set_model", provider: fallback.model.provider, modelId: fallback.model.modelId });
        if (fallback.model.thinkingLevel) await session.send({ type: "set_thinking_level", level: fallback.model.thinkingLevel }).catch(() => undefined);
      } catch (error) {
        hints.push(`Fallback ${fallback.model.provider}/${fallback.model.modelId} could not be selected: ${error instanceof Error ? error.message : String(error)}`);
        continue;
      }
      usedFallback = fallback.model;
      actualModel = await currentModel(session) ?? actualModel;
      hints.push(`Provider error (${kind}): switched to ${fallback.model.provider}/${fallback.model.modelId}`);
      const answered = collected.assistantMessages.some((message) => message.stopReason !== "error" && textOf(message.content).trim());
      await turn(answered ? "The previous attempt stopped with a provider error. Continue the task." : prompt, answered ? [] : options.images.slice(0, MAX_PROMPT_IMAGES));
    }

    // Structured output with corrections in the same session (06 §11).
    if (plan.outputParser && !stopError) {
      for (let attempt = 0; ; attempt += 1) {
        const last = collected.assistantMessages[collected.assistantMessages.length - 1];
        if (last?.stopReason === "error" || stopError) break;
        const text = (await session.send({ type: "get_last_assistant_text" }).catch(() => undefined) as { text?: string } | undefined)?.text ?? (last ? textOf(last.content) : "");
        lastText = text;
        const parsed = extractJson(text);
        const errors = parsed.error ? [parsed.error] : validateJsonSchema(parsed.value, plan.outputParser.schema);
        if (!errors.length) {
          structured = parsed.value;
          break;
        }
        if (attempt >= plan.outputParser.maxCorrections) {
          throw new WorkflowError("output_parse_failed", `The answer does not match the output schema: ${errors.slice(0, 5).join("; ")}`, { itemIndex, description: text.slice(0, 2000) });
        }
        hints.push(`Output correction ${attempt + 1}: ${errors.slice(0, 3).join("; ")}`);
        await turn(correctionPrompt(errors, plan.outputParser.schema));
      }
    }
  } finally {
    clearTimeout(timeout);
    if (usagePoll) clearInterval(usagePoll);
    ctx.signal.removeEventListener("abort", onAbort);
    unsubscribe();
  }

  // ---- subagent usage (06 §5.2): the final numbers, added to the execution's cost once
  subagentCost = 0;
  subagentTokens = 0;
  const subagents: NonNullable<PiAgentOutput["subagents"]> = [];
  for (const [sessionId, info] of collected.subagentSessions) {
    const usage = await driver.sessionUsage?.(sessionId).catch(() => null);
    if (usage) {
      subagentCost += usage.costUsd;
      subagentTokens += usage.tokens.input + usage.tokens.output + usage.tokens.cacheRead + usage.tokens.cacheWrite;
      ctx.addCost({ costUsd: usage.costUsd, tokens: { input: usage.tokens.input, output: usage.tokens.output, cacheRead: usage.tokens.cacheRead, cacheWrite: usage.tokens.cacheWrite } });
    }
    subagents.push({ sessionId, profile: info.profile, status: info.status, costUsd: usage ? usage.costUsd : null });
  }
  if (!stopError) checkBudget();

  for (const hint of [...hints, ...collected.hints]) ctx.addHint(hint);
  const failed = Boolean(stopError) || collected.assistantMessages[collected.assistantMessages.length - 1]?.stopReason === "error";

  // ---- worktree cleanup (06 §9)
  let worktreeRemoved: boolean | undefined;
  let worktreePatch: string | undefined;
  if (worktree && driver.removeWorktree) {
    const remove = options.worktreeCleanup === "always" || (options.worktreeCleanup === "onSuccess" && !failed);
    if (remove) {
      const result = await driver.removeWorktree(plan.cwd, worktree.path, { force: options.worktreeCleanup === "always", savePatch: options.worktreeCleanup === "always" });
      worktreeRemoved = result.removed;
      if (result.patch) worktreePatch = result.patch;
      if (!result.removed && result.error) ctx.addHint(`The worktree was kept: ${result.error}`, "warning");
    } else {
      worktreeRemoved = false;
    }
  }

  if (stopError) {
    record(stopError.code === "canceled" ? "canceled" : "error");
    stopError.itemIndex = itemIndex;
    throw stopError;
  }
  const last = collected.assistantMessages[collected.assistantMessages.length - 1];
  if (last?.stopReason === "error") {
    record("error");
    throw new WorkflowError("provider_error", last.errorMessage || "The model provider returned an error", { itemIndex });
  }
  const textResult = lastText || ((await session.send({ type: "get_last_assistant_text" }).catch(() => undefined) as { text?: string } | undefined)?.text ?? (last ? textOf(last.content) : ""));

  let writtenFiles: PiAgentOutput["writtenFiles"];
  if (options.includeWrittenFiles) {
    const { extractTurnWrittenFiles } = await import("../../turn-written-files");
    const files = new Map<string, { path: string; operation: "write" | "edit" }>();
    for (const message of collected.assistantMessages) {
      for (const raw of message.content) {
        const block = raw as { type?: string; id?: string; name?: string; arguments?: Record<string, unknown> };
        if (block?.type !== "toolCall" || typeof block.id !== "string" || typeof block.name !== "string") continue;
        // Pi Web's normalized block (lib/types.ts ToolCallContent), as the chat passes it.
        const normalized = { type: "toolCall" as const, toolCallId: block.id, toolName: block.name, input: block.arguments ?? {} };
        for (const file of extractTurnWrittenFiles([normalized], collected.toolResults as never, worktree?.path ?? plan.cwd)) {
          if (!files.has(file.filePath)) files.set(file.filePath, { path: file.filePath, operation: /edit/i.test(block.name) ? "edit" : "write" });
        }
      }
    }
    writtenFiles = [...files.values()];
  }
  let transcript: unknown[] | undefined;
  if (options.includeTranscript === "messages") transcript = await driver.sessionMessages?.(session.sessionId).catch(() => []) ?? [];
  if (options.includeTranscript === "final") transcript = last ? [{ role: "assistant", content: last.content }] : [];

  record("success");
  const output: PiAgentOutput = {
    text: textResult,
    ...(structured !== undefined ? { structured } : {}),
    sessionId: session.sessionId,
    sessionPath: session.sessionFile,
    sessionUrl: `/?session=${encodeURIComponent(session.sessionId)}`,
    ...(plan.profileName ? { agentProfile: plan.profileName } : {}),
    model: actualModel,
    ...(usedFallback ? { usedFallback: { provider: usedFallback.provider, modelId: usedFallback.modelId } } : {}),
    stopReason: "stop",
    turns: collected.turns,
    toolCalls: collected.toolCalls,
    tokens: collected.tokens,
    costUsd: collected.costKnown ? collected.costUsd + subagentCost : null,
    durationMs: Date.now() - startedAt,
    ...(writtenFiles ? { writtenFiles } : {}),
    ...(subagents.length ? { subagents } : {}),
    ...(worktree ? { worktreePath: worktree.path, worktreeBranch: worktree.branch, worktreeRemoved: worktreeRemoved ?? false } : {}),
    ...(worktreePatch ? { worktreePatch } : {}),
    ...(options.sessionMode === "persistent" || plan.memory ? { memoryKey: options.memoryKey } : {}),
    ...(transcript ? { transcript } : {}),
    ...(hints.length || collected.hints.length ? { hints: [...hints, ...collected.hints] } : {}),
  };
  return { json: output as unknown as Record<string, unknown>, pairedItem: { item: itemIndex } };
}
