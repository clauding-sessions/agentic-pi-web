// A delegated run's outcome from the assistant messages pi appended during it
// (Pi Web's subagent result rule, lib/subagent-runtime.ts `runResultText`, MIT,
// Copyright (c) 2026 agegr): used for subagents and for tasks on a remote PC
// (T12.5), so both report a run the same way.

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

const isEmptyAbort = (message: AssistantMessage | undefined) => message?.stopReason === "aborted" && Array.isArray(message.content) && message.content.length === 0;

/**
 * Every message that ended its turn without tool calls, joined, plus the last one however it
 * ended (a request stopped before any output is passed over, as pi's getLastAssistantText()
 * does); the last message's stop reason decides the status. `who` names the agent in the failure text.
 */
export function runOutcome(messages: readonly AssistantMessage[], who = "The subagent"): RunOutcome {
  const last = messages.at(-1);
  if (!last) return { status: "failed", error: `${who} ended without an answer.` };
  let lastText = messages.length - 1;
  while (lastText > 0 && isEmptyAbort(messages[lastText])) lastText -= 1;
  const texts = messages.filter((m, i) => i === lastText || (i < lastText && !hasToolCalls(m) && m.stopReason !== "error" && m.stopReason !== "aborted")).map(textOf).filter((t) => t.trim());
  const result = texts.join("\n\n");
  const withResult = result ? { result } : {};
  if (last.stopReason === "aborted") return { status: "aborted", ...withResult };
  if (last.stopReason === "error") return { status: "failed", error: typeof last.errorMessage === "string" && last.errorMessage ? last.errorMessage.slice(0, 2_000) : "The model request failed.", ...withResult };
  return { status: "completed", ...withResult };
}

interface RunEntry {
  type?: unknown;
  id?: unknown;
  targetId?: unknown;
  replacement?: { content?: unknown } | null;
  message?: AssistantMessage & { role?: unknown };
}

/**
 * A run's assistant messages from the entries it appended, as pi projects them for the model
 * (T7.3/11): a `context_edit` without a replacement drops its target (pi's recovery omits a
 * failed or truncated draft before its retry), one with a replacement rewrites its content, the
 * latest edit winning. An edit always follows its target, so the run's own entries hold them all.
 */
export function runMessages(entries: readonly unknown[]): AssistantMessage[] {
  const run = entries as readonly RunEntry[];
  const edits = new Map<unknown, RunEntry["replacement"]>();
  for (const entry of run) if (entry?.type === "context_edit") edits.set(entry.targetId, entry.replacement);
  return run.flatMap((entry): AssistantMessage[] => {
    if (entry?.type !== "message" || entry.message?.role !== "assistant") return [];
    if (!edits.has(entry.id)) return [entry.message];
    const replacement = edits.get(entry.id);
    if (!replacement) return [];
    const content = typeof replacement.content === "string" ? [{ type: "text", text: replacement.content }] : replacement.content;
    return [{ ...entry.message, content }];
  });
}
