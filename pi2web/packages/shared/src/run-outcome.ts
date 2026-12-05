// A delegated run's outcome from the assistant messages pi appended during it
// (Pi Web's subagent result rule): used for subagents and for tasks on a
// remote PC (T12.5), so both report a run the same way.

export interface RunOutcome {
  status: "completed" | "failed" | "aborted";
  result?: string;
  error?: string;
}

interface AssistantMessage {
  content?: unknown;
  stopReason?: unknown;
  errorMessage?: unknown;
}

const textOf = (message: AssistantMessage) =>
  Array.isArray(message.content)
    ? message.content.filter((part): part is { type: "text"; text: string } => part?.type === "text" && typeof part.text === "string").map((part) => part.text).join("")
    : "";
const hasToolCalls = (message: AssistantMessage) => Array.isArray(message.content) && message.content.some((part) => part?.type === "toolCall");

/**
 * Every message that ended its turn without tool calls, joined, plus the last one however it
 * ended; the last one's stop reason decides the status. `who` names the agent in the failure text.
 */
export function runOutcome(messages: readonly AssistantMessage[], who = "The subagent"): RunOutcome {
  const last = messages.at(-1);
  if (!last) return { status: "failed", error: `${who} ended without an answer.` };
  const texts = messages.filter((m, i) => i === messages.length - 1 || !hasToolCalls(m)).map(textOf).filter((t) => t.trim());
  const result = texts.join("\n\n");
  const withResult = result ? { result } : {};
  if (last.stopReason === "aborted") return { status: "aborted", ...withResult };
  if (last.stopReason === "error") return { status: "failed", error: typeof last.errorMessage === "string" && last.errorMessage ? last.errorMessage.slice(0, 2_000) : "The model request failed.", ...withResult };
  return { status: "completed", ...withResult };
}
