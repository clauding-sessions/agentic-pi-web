// A subagent's run inside its own pi (T14.6): the server hands the task over
// here instead of RPC `prompt`, so it reaches the model as the user's words,
// never as a command or a prompt template (pi's `sendUserMessage`, T7.3/8). A
// profile's `max_turns` holds the run (Pi Web's turn limiter, lib/subagent-
// runtime.ts `installTurnLimiter`, MIT, Copyright (c) 2026 agegr): at the limit
// one wrap-up turn is steered in, and every tool call after it is blocked so
// pi ends the run. When it settled, the outcome is read from the entries the
// run appended as pi projects them for the model (`context_edit`, T7.3/11),
// with the model usage the parent records (`appendUsage`, T12.5/9).
import { runMessages, runOutcome } from "@pi2web/shared/run-outcome";
import { BridgeError } from "./channel.ts";
import type { ExtensionApi, ExtensionContext } from "./pi-api.ts";
import type { SubagentRunOutcome, SubagentUsage } from "./subagent-protocol.ts";

const MAX_TASK = 2 * 1024 * 1024;
const MAX_TURNS = 10_000;
export const TURN_LIMIT_INSTRUCTION = "You have reached your turn limit. Wrap up immediately and provide your final answer now.";
const TURN_LIMIT_TYPE = "pi-web:subagent-turn-limit";

interface RunState {
  from: number;
  maxTurns?: number;
  turns: number;
  /** Tool calls were refused after the wrap-up turn: the run ended at its limit. */
  limitReached: boolean;
}

interface UsageLike {
  input?: unknown;
  output?: unknown;
  cacheRead?: unknown;
  cacheWrite?: unknown;
  totalTokens?: unknown;
  cost?: { input?: unknown; output?: unknown; cacheRead?: unknown; cacheWrite?: unknown; total?: unknown };
}

const num = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : 0);

export class ChildRun {
  private readonly pi: ExtensionApi;
  private run: RunState | undefined;

  constructor(pi: ExtensionApi) {
    this.pi = pi;
  }

  /** `{ task, maxTurns? }`: starts the run with the task as the user's message. */
  start(params: unknown, ctx: ExtensionContext): Record<string, never> {
    const p = params as { task?: unknown; maxTurns?: unknown } | undefined;
    const valid = typeof p?.task === "string" && p.task.trim() !== "" && p.task.length <= MAX_TASK &&
      (p.maxTurns === undefined || (Number.isInteger(p.maxTurns) && (p.maxTurns as number) >= 1 && (p.maxTurns as number) <= MAX_TURNS));
    if (!valid) throw new BridgeError("bad_request", "Invalid subagent run.");
    if (!ctx.isIdle()) throw new BridgeError("busy", "The subagent is still running.");
    this.run = { from: ctx.sessionManager.getEntries().length, turns: 0, limitReached: false, ...(typeof p.maxTurns === "number" ? { maxTurns: p.maxTurns } : {}) };
    this.pi.sendUserMessage(p.task as string);
    return {};
  }

  /** After each turn: at the limit, a turn that would go on gets the wrap-up instruction. */
  turnEnd(event: { toolResults?: readonly unknown[] }, ctx: ExtensionContext): void {
    const run = this.run;
    if (!run?.maxTurns) return;
    run.turns += 1;
    const goesOn = (event.toolResults?.length ?? 0) > 0 || ctx.hasPendingMessages();
    if (run.turns === run.maxTurns && goesOn) {
      this.pi.sendMessage({ customType: TURN_LIMIT_TYPE, content: TURN_LIMIT_INSTRUCTION, display: true }, { deliverAs: "steer" });
    }
  }

  /** This pi is a child whose run used its turns: no report is steered into it (one would start a turn past the limit). */
  atLimit(): boolean {
    const run = this.run;
    return run?.maxTurns !== undefined && run.turns >= run.maxTurns;
  }

  /** In the wrap-up turn and after it, tools are refused and pi ends the run after the batch. */
  toolCallBlock(): { block: true; reason: string; terminate: true } | undefined {
    const run = this.run;
    if (!run?.maxTurns || run.turns < run.maxTurns) return undefined;
    run.limitReached = true;
    return { block: true, reason: `Subagent reached its turn limit (${run.maxTurns}).`, terminate: true };
  }

  /** The settled run's outcome and usage; undefined when no run was started here. */
  outcome(ctx: ExtensionContext): SubagentRunOutcome | undefined {
    const run = this.run;
    if (!run) return undefined;
    this.run = undefined;
    const entries = ctx.sessionManager.getEntries().slice(run.from);
    const outcome = runOutcome(runMessages(entries));
    const usage = runUsage(entries);
    if (run.limitReached && outcome.status === "completed") {
      return { ...outcome, status: "failed", error: `Subagent reached its turn limit (${run.maxTurns}) without completing the task.`, usage };
    }
    return { ...outcome, usage };
  }
}

/** The run's model usage, summed per provider and model (pi's own per-model key). */
export function runUsage(entries: readonly unknown[]): SubagentUsage[] {
  const totals = new Map<string, SubagentUsage>();
  for (const entry of entries as readonly { type?: unknown; message?: { role?: unknown; provider?: unknown; model?: unknown; responseModel?: unknown; usage?: UsageLike } }[]) {
    const message = entry?.type === "message" ? entry.message : undefined;
    if (message?.role !== "assistant" || typeof message.provider !== "string" || !message.usage) continue;
    const model = typeof message.responseModel === "string" ? message.responseModel : typeof message.model === "string" ? message.model : "";
    if (!model) continue;
    const key = `${message.provider}/${model}`;
    const sum = totals.get(key) ?? { provider: message.provider, model, usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } };
    const u = message.usage;
    sum.usage.input += num(u.input);
    sum.usage.output += num(u.output);
    sum.usage.cacheRead += num(u.cacheRead);
    sum.usage.cacheWrite += num(u.cacheWrite);
    sum.usage.totalTokens += num(u.totalTokens);
    sum.usage.cost.input += num(u.cost?.input);
    sum.usage.cost.output += num(u.cost?.output);
    sum.usage.cost.cacheRead += num(u.cost?.cacheRead);
    sum.usage.cost.cacheWrite += num(u.cost?.cacheWrite);
    sum.usage.cost.total += num(u.cost?.total);
    totals.set(key, sum);
  }
  return [...totals.values()];
}
