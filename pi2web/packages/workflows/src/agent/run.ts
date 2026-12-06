// One run of a Pi Agent node for one item (06-pi-agent.md §7): the session is opened
// (run-session.ts), the prompt sent, then fallback models and structured-output corrections in
// the same session while RunMonitor (run-monitor.ts) follows its events and limits; run-result.ts
// cleans up and builds the output item.

import { WorkflowError } from "../errors.ts";
import type { Item } from "../types.ts";
import { classifyProviderError, correctionPrompt, extractJson, structuredOutputInstruction, validateJsonSchema } from "./output.ts";
import type { ModelRef } from "./plan.ts";
import { agentPersistence, getAgentSessionDriver, type AgentSessionDriver, type AgentSessionLike } from "./session.ts";
import { waitForProviderSlot } from "./rate-limit.ts";
import { RunMonitor, textOf } from "./run-monitor.ts";
import { finishRun } from "./run-result.ts";
import { openRunSession } from "./run-session.ts";
import type { AgentRunOptions } from "./run-types.ts";

const SETTLE_STABLE_MS = 500;
const POLL_MS = 50;
const ABORT_WAIT_MS = 10_000;
const MAX_PROMPT_IMAGES = 8;

async function waitUntil(predicate: () => boolean): Promise<void> {
  while (!predicate()) await new Promise((resolve) => setTimeout(resolve, POLL_MS));
}

export async function runAgent(options: AgentRunOptions): Promise<Item> {
  const { itemIndex, plan } = options;
  const driver = getAgentSessionDriver();
  const startedAt = Date.now();
  const hints = [...plan.hints];

  if (plan.model && (await driver.checkModel?.(plan.model)) === false) {
    throw new WorkflowError("model_unavailable", `Model ${plan.model.provider}/${plan.model.modelId} is not available (unknown, or its provider has no credentials)`, { itemIndex });
  }

  const { session, worktree, reused, releaseLock } = await openRunSession(options, driver, startedAt, hints);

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

  const monitor = new RunMonitor({ ctx, itemIndex, session, driver, limits: options.limits, dialogPolicy: options.dialogPolicy, model: actualModel, startedAt });
  const { collected } = monitor;
  ctx.sendProgress({ kind: "agent_session", itemIndex, sessionId: session.sessionId });
  monitor.record("running");

  /** Sends one prompt and waits until the session (and, if asked, its subagents) settled. */
  const turn = async (message: string, images: AgentRunOptions["images"] = []): Promise<void> => {
    if (ctx.signal.aborted) monitor.abortFromSignal();
    if (monitor.stopError) return;
    // Provider rate limit (Settings › Workflows): wait for a free slot of the session's provider.
    const limits = agentPersistence()?.providerRateLimits?.() ?? {};
    const provider = Object.keys(limits).length ? (await currentModel(session))?.provider : undefined;
    const perMinute = provider ? limits[provider] : undefined;
    if (provider && perMinute) {
      const waited = await waitForProviderSlot(provider, perMinute, ctx.signal).catch((error: unknown) => {
        if (!monitor.stopError) throw error;
        return 0;
      });
      if (waited > 0) hints.push(`Waited ${Math.round(waited / 1000)} s for the ${provider} rate limit`);
      if (monitor.stopError) return;
    }
    try {
      await session.send({ type: "prompt", message, ...(images.length ? { images } : {}) });
    } catch (error) {
      if (!monitor.stopError) throw new WorkflowError("agent_error", `The agent could not run: ${error instanceof Error ? error.message : String(error)}`, { itemIndex });
    }
    // Settled: not running and no unsettled subagent for SETTLE_STABLE_MS (a subagent's end
    // starts a new parent turn, 06 §7 step 9). After an abort, wait at most ABORT_WAIT_MS.
    let stableSince = 0;
    await waitUntil(() => {
      if (!session.isAlive()) return true;
      if (monitor.stopError && monitor.abortedAt && Date.now() - monitor.abortedAt > ABORT_WAIT_MS) return true;
      const busy = session.isRunning() || (!monitor.stopError && options.waitForSubagents && driver.hasUnsettledSubagents(session.sessionId));
      if (busy) {
        stableSince = 0;
        return false;
      }
      if (monitor.stopError) return true;
      stableSince ||= Date.now();
      return Date.now() - stableSince >= SETTLE_STABLE_MS;
    });
  };

  const unsubscribe = session.onEvent((event) => monitor.handle(event));
  const stopPolling = monitor.pollSubagentUsage();
  ctx.signal.addEventListener("abort", monitor.abortFromSignal, { once: true });
  // The time limit counts from the run's start: waiting for a free agent process uses it up (T9.3/6).
  const remaining = Math.max(0, startedAt + options.limits.timeoutMs - Date.now());
  const timeout = setTimeout(() => monitor.requestAbort(new WorkflowError("agent_timeout", `The agent did not finish within ${Math.round(options.limits.timeoutMs / 1000)} s`)), remaining);

  let usedFallback: ModelRef | undefined;
  let structured: unknown;
  let lastText = "";
  try {
    const prompt = plan.outputParser ? `${options.prompt}\n${structuredOutputInstruction(plan.outputParser.schema)}` : options.prompt;
    await turn(prompt, options.images.slice(0, MAX_PROMPT_IMAGES));

    // Fallback models (06 §5.3): after pi's own retries, a matching provider error switches model.
    for (const fallback of plan.fallbacks) {
      const last = collected.assistantMessages[collected.assistantMessages.length - 1];
      if (monitor.stopError || last?.stopReason !== "error") break;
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
    if (plan.outputParser && !monitor.stopError) {
      for (let attempt = 0; ; attempt += 1) {
        const last = collected.assistantMessages[collected.assistantMessages.length - 1];
        if (last?.stopReason === "error" || monitor.stopError) break;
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
    stopPolling();
    ctx.signal.removeEventListener("abort", monitor.abortFromSignal);
    unsubscribe();
  }

  const subagents = await monitor.settleSubagents();
  return finishRun({ options, driver, session, monitor, startedAt, hints, worktree, model: actualModel, usedFallback, structured, lastText, subagents });
}
