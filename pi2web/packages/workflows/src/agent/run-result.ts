// The end of one agent run (06-pi-agent.md §7, §9): hints, worktree cleanup, the run's error,
// or its output item (text, structured output, usage, written files, transcript).

import { WorkflowError } from "../errors.ts";
import type { Item } from "../types.ts";
import type { ModelRef } from "./plan.ts";
import { type RunMonitor, textOf } from "./run-monitor.ts";
import type { AgentRunOptions, PiAgentOutput } from "./run-types.ts";
import type { AgentSessionDriver, AgentSessionLike } from "./session.ts";
import { writtenFiles as extractWrittenFiles, type ToolCallBlock } from "./written-files.ts";

/** Everything the run produced. */
export interface FinishRunInput {
  options: AgentRunOptions;
  driver: AgentSessionDriver;
  session: AgentSessionLike;
  monitor: RunMonitor;
  startedAt: number;
  hints: string[];
  worktree: { path: string; branch: string } | undefined;
  /** The model the run ended with. */
  model: PiAgentOutput["model"];
  usedFallback: ModelRef | undefined;
  structured: unknown;
  /** The last answer the structured-output check read, if any. */
  lastText: string;
  subagents: NonNullable<PiAgentOutput["subagents"]>;
}

/** Throws the run's error, or answers its output item. */
export async function finishRun(input: FinishRunInput): Promise<Item> {
  const { options, driver, session, monitor, startedAt, hints, worktree, model, usedFallback, structured, lastText, subagents } = input;
  const { ctx, itemIndex, plan } = options;
  const { collected } = monitor;
  const stopError = monitor.stopError;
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
    monitor.record(stopError.code === "canceled" ? "canceled" : "error");
    stopError.itemIndex = itemIndex;
    throw stopError;
  }
  const last = collected.assistantMessages[collected.assistantMessages.length - 1];
  if (last?.stopReason === "error") {
    monitor.record("error");
    throw new WorkflowError("provider_error", last.errorMessage || "The model provider returned an error", { itemIndex });
  }
  const textResult = lastText || ((await session.send({ type: "get_last_assistant_text" }).catch(() => undefined) as { text?: string } | undefined)?.text ?? (last ? textOf(last.content) : ""));

  let writtenFiles: PiAgentOutput["writtenFiles"];
  if (options.includeWrittenFiles) {
    writtenFiles = extractWrittenFiles(collected.assistantMessages.flatMap((message) => message.content as ToolCallBlock[]), collected.toolResults, worktree?.path ?? plan.cwd);
  }
  let transcript: unknown[] | undefined;
  if (options.includeTranscript === "messages") transcript = await driver.sessionMessages?.(session.sessionId).catch(() => []) ?? [];
  if (options.includeTranscript === "final") transcript = last ? [{ role: "assistant", content: last.content }] : [];

  monitor.record("success");
  const output: PiAgentOutput = {
    text: textResult,
    ...(structured !== undefined ? { structured } : {}),
    sessionId: session.sessionId,
    sessionPath: session.sessionFile,
    sessionUrl: `/?session=${encodeURIComponent(session.sessionId)}`,
    ...(plan.profileName ? { agentProfile: plan.profileName } : {}),
    model,
    ...(usedFallback ? { usedFallback: { provider: usedFallback.provider, modelId: usedFallback.modelId } } : {}),
    stopReason: "stop",
    turns: collected.turns,
    toolCalls: collected.toolCalls,
    tokens: collected.tokens,
    costUsd: monitor.totalCostUsd,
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
