// Follows one agent run's session (06-pi-agent.md §7): turns, tool calls, usage and cost,
// subagents and dialogs; aborts the run on its limits and reports its progress.

import { WorkflowError } from "../errors.ts";
import type { ExecuteContext } from "../node-types.ts";
import type { Usage } from "../types.ts";
import type { AgentRunOptions, PiAgentOutput } from "./run-types.ts";
import type { AgentEventLike, AgentSessionDriver, AgentSessionLike } from "./session.ts";

/** How often a node with a budget reads the usage of its running subagents (06 §5.2). */
export const SUBAGENT_USAGE_POLL_MS = 2000;

export interface Collected {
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

export function emptyCollected(): Collected {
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

export function textOf(content: unknown[]): string {
  return content
    .filter((block): block is { type: "text"; text: string } => Boolean(block && typeof block === "object" && (block as { type?: unknown }).type === "text"))
    .map((block) => block.text)
    .join("");
}

/** What the monitor needs of its run. */
export interface RunMonitorInput {
  ctx: ExecuteContext;
  itemIndex: number;
  session: AgentSessionLike;
  driver: AgentSessionDriver;
  limits: AgentRunOptions["limits"];
  dialogPolicy: AgentRunOptions["dialogPolicy"];
  /** The model the run started with, as its progress reports it. */
  model: { provider: string; modelId: string };
  startedAt: number;
}

type SubagentDetails = { kind?: string; sessionId?: string; profile?: string; status?: string } | undefined;

export class RunMonitor {
  readonly collected: Collected = emptyCollected();
  /** Why the run was aborted, once it was. */
  stopError: WorkflowError | undefined;
  /** When the abort was sent. */
  abortedAt = 0;
  /** Subagent sessions count toward this node's budget (06 §5.2); their usage is read from their files. */
  private subagentCost = 0;
  private subagentTokens = 0;
  private readonly input: RunMonitorInput;

  constructor(input: RunMonitorInput) {
    this.input = input;
  }

  /** Reports the run's state (`agent_run` progress). */
  record(status: "running" | "success" | "error" | "canceled"): void {
    const { ctx, itemIndex, session, model, startedAt } = this.input;
    const { collected } = this;
    ctx.sendProgress({
      kind: "agent_run",
      itemIndex,
      sessionId: session.sessionId,
      sessionPath: session.sessionFile,
      status,
      provider: model.provider,
      modelId: model.modelId,
      costUsd: collected.costUsd,
      tokensInput: collected.tokens.input,
      tokensOutput: collected.tokens.output,
      startedAt: new Date(startedAt).toISOString(),
      ...(status !== "running" ? { stoppedAt: new Date().toISOString() } : {}),
    });
  }

  /** Stops the run (the first reason wins): the session and the subagents it started. */
  requestAbort(error: WorkflowError): void {
    if (this.stopError) return;
    this.stopError = error;
    this.abortedAt = Date.now();
    void this.input.session.send({ type: "abort" }).catch(() => undefined);
    // A background subagent does not follow the parent's abort: stop the ones this run started.
    for (const childId of this.collected.subagentSessions.keys()) void this.input.driver.abortSession?.(childId).catch(() => undefined);
  }

  /** Aborts with the execution's reason; a listener for the execution's signal. */
  readonly abortFromSignal = (): void => {
    const reason: unknown = this.input.ctx.signal.reason;
    this.requestAbort(reason instanceof WorkflowError ? reason : new WorkflowError("canceled", "The execution was canceled"));
  };

  private noteSubagent(details: SubagentDetails): void {
    if (details?.kind === "pi-web-subagent" && typeof details.sessionId === "string") {
      this.collected.subagentSessions.set(details.sessionId, { profile: details.profile ?? "", status: details.status ?? "" });
    }
  }

  /** One session event. */
  handle(event: AgentEventLike): void {
    const { ctx, itemIndex, session, driver, limits, dialogPolicy } = this.input;
    const { collected } = this;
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
          this.noteSubagent(message.details as SubagentDetails);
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
          this.checkBudget();
        }
        const text = textOf(content);
        if (text) ctx.sendProgress({ kind: "agent_text", itemIndex, text: text.slice(0, 2000) });
        return;
      }
      case "turn_end":
        collected.turns += 1;
        if (collected.turns >= limits.maxTurns) {
          this.requestAbort(new WorkflowError("max_turns_reached", `The agent reached its limit of ${limits.maxTurns} turns`));
        }
        return;
      case "tool_execution_update":
        // A subagent tool reports its child's session id while the child runs.
        this.noteSubagent((event.partialResult as { details?: SubagentDetails } | undefined)?.details);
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
          if (dialogPolicy === "fail") {
            this.requestAbort(new WorkflowError("dialog_requires_input", `An extension asked "${title}" and nobody can answer in a workflow`));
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
  }

  /** Aborts the run once its cost or tokens, subagents included, exceed the node's budget. */
  checkBudget(): void {
    const { limits } = this.input;
    const { collected } = this;
    const totalTokens = collected.tokens.input + collected.tokens.output + collected.tokens.cacheRead + collected.tokens.cacheWrite + this.subagentTokens;
    if (limits.maxCostUsd !== undefined && collected.costUsd + this.subagentCost > limits.maxCostUsd) {
      this.requestAbort(new WorkflowError("budget_exceeded", `The node budget of $${limits.maxCostUsd} was exceeded`));
    } else if (limits.maxTokens !== undefined && totalTokens > limits.maxTokens) {
      this.requestAbort(new WorkflowError("budget_exceeded", `The node budget of ${limits.maxTokens} tokens was exceeded`));
    }
  }

  /** With a budget, the running subagents' usage counts while they run, not only at the end; answers the stop. */
  pollSubagentUsage(): () => void {
    const { limits, driver } = this.input;
    if ((limits.maxCostUsd === undefined && limits.maxTokens === undefined) || !driver.sessionUsage) return () => {};
    let polling = false;
    const timer = setInterval(() => {
      if (polling || this.stopError || this.collected.subagentSessions.size === 0) return;
      polling = true;
      void Promise.all([...this.collected.subagentSessions.keys()].map((childId) => driver.sessionUsage?.(childId).catch(() => null) ?? null))
        .then((usages) => {
          let cost = 0;
          let tokens = 0;
          for (const usage of usages) {
            if (!usage) continue;
            cost += usage.costUsd;
            tokens += usage.tokens.input + usage.tokens.output + usage.tokens.cacheRead + usage.tokens.cacheWrite;
          }
          this.subagentCost = cost;
          this.subagentTokens = tokens;
          this.checkBudget();
        })
        .finally(() => {
          polling = false;
        });
    }, SUBAGENT_USAGE_POLL_MS);
    timer.unref?.();
    return () => clearInterval(timer);
  }

  /** The subagents' final usage (06 §5.2), added to the execution's cost once; the budget is checked again. */
  async settleSubagents(): Promise<NonNullable<PiAgentOutput["subagents"]>> {
    const { ctx, driver } = this.input;
    this.subagentCost = 0;
    this.subagentTokens = 0;
    const subagents: NonNullable<PiAgentOutput["subagents"]> = [];
    for (const [sessionId, info] of this.collected.subagentSessions) {
      const usage = await driver.sessionUsage?.(sessionId).catch(() => null);
      if (usage) {
        this.subagentCost += usage.costUsd;
        this.subagentTokens += usage.tokens.input + usage.tokens.output + usage.tokens.cacheRead + usage.tokens.cacheWrite;
        ctx.addCost({ costUsd: usage.costUsd, tokens: { input: usage.tokens.input, output: usage.tokens.output, cacheRead: usage.tokens.cacheRead, cacheWrite: usage.tokens.cacheWrite } });
      }
      subagents.push({ sessionId, profile: info.profile, status: info.status, costUsd: usage ? usage.costUsd : null });
    }
    if (!this.stopError) this.checkBudget();
    return subagents;
  }

  /** The run's cost with its subagents'; null when the provider reports none. */
  get totalCostUsd(): number | null {
    return this.collected.costKnown ? this.collected.costUsd + this.subagentCost : null;
  }
}
