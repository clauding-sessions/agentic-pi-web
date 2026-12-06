// What the chat derives from its session for display: the composer's history of sent prompts,
// tool results by call id, what may change in a session, and the keys that tell when the session's
// numbers changed (the top bar takes them only then).
import { isHiddenRelation } from "@/lib/sessions/session-family";
import type { SessionStatsInfo } from "@/lib/pi-types";
import type { AgentMessage, SessionInfo, ToolResultMessage } from "@/lib/types";

/** A user message's text, or null when it has none. */
export function userInputText(message: AgentMessage): string | null {
  if (message.role !== "user") return null;
  const text = typeof message.content === "string"
    ? message.content.trim()
    : message.content.filter((block) => block.type === "text").map((block) => block.text).join("\n").trim();
  return text.length > 0 ? text : null;
}

/** The composer's ↑ history: the distinct prompts sent, oldest first, at most `limit`. */
export function recentUserInputs(messages: readonly AgentMessage[], limit = 50): string[] {
  const seen = new Set<string>();
  const history: string[] = [];
  for (let index = messages.length - 1; index >= 0 && history.length < limit; index -= 1) {
    const text = userInputText(messages[index] as AgentMessage);
    if (!text || seen.has(text)) continue;
    seen.add(text);
    history.push(text);
  }
  return history.reverse();
}

/** The results of running tools, then those stored in the transcript, by tool call id. */
export function toolResultsById(active: ReadonlyMap<string, ToolResultMessage>, messages: readonly AgentMessage[]): Map<string, ToolResultMessage> {
  const map = new Map(active);
  for (const message of messages) if (message.role === "toolResult") map.set(message.toolCallId, message);
  return map;
}

/** A model's key in the per-model tables (its reasoning levels). */
export function modelKey(model: { provider: string; modelId: string }): string {
  return `${model.provider}:${model.modelId}`;
}

/**
 * Whether the composer offers the tool switches: in a new session and in one of the user's own,
 * not in a subagent's or side chat's, nor a workflow builder's, whose tools are fixed
 * ([agentic-fork] 10-builder.md §1).
 */
export function toolsEditable(session: SessionInfo | null, isNew: boolean): boolean {
  if (isNew) return true;
  if (!session || isHiddenRelation(session.relation)) return false;
  return !(session.relation?.kind === "workflow" && session.relation.builder);
}

/** Changes when any number the top bar shows changes; a new object with the same numbers does not. */
export function sessionStatsKey(stats: SessionStatsInfo | null): string | null {
  if (!stats) return null;
  return [
    stats.sessionId, stats.sessionFile ?? "", stats.sessionName ?? "",
    stats.userMessages, stats.assistantMessages, stats.toolCalls, stats.toolResults, stats.totalMessages,
    stats.tokens.input, stats.tokens.output, stats.tokens.cacheRead, stats.tokens.cacheWrite, stats.tokens.total,
    stats.cost ?? 0, stats.totalActiveMs ?? 0,
  ].join("|");
}

export interface ContextUsageView {
  percent: number | null;
  contextWindow: number;
  tokens: number | null;
}

export function contextUsageKey(usage: ContextUsageView | null): string | null {
  return usage ? `${usage.percent ?? "null"}|${usage.contextWindow}|${usage.tokens ?? "null"}` : null;
}
