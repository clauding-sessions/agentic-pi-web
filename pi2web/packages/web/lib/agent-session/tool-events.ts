// What a running tool call's events change while the run goes: the phase line
// (lib/agent-session/chat-phase-label.ts) and the live results of shells and codemode scripts.
import type { AgentPhase } from "@/lib/agent-session/chat-phase-label";
import { CODEMODE_TOOL_NAME } from "@/lib/tools/codemode-view";
import type { ToolResultMessage } from "@/lib/types";

/** A call started: it joins the running ones, once. */
export function withToolStarted(prev: AgentPhase, id: string, name: string): AgentPhase {
  const tools = prev?.kind === "running_tools" ? [...prev.tools] : [];
  if (!tools.some((t) => t.id === id)) tools.push({ id, name });
  return { kind: "running_tools", tools };
}

/** A call reported progress: it moves to the end, the call the phase line names. */
export function withToolProgress(prev: AgentPhase, id: string, name: string, progress: string | null): AgentPhase {
  const tools = prev?.kind === "running_tools" ? [...prev.tools] : [];
  const existing = tools.find((tool) => tool.id === id);
  const updated = {
    id,
    name: name || existing?.name || "tool",
    progress: progress ?? existing?.progress,
  };
  return {
    kind: "running_tools",
    tools: [...tools.filter((tool) => tool.id !== id), updated],
  };
}

/** A call ended: once none runs, the model is next. */
export function withToolEnded(prev: AgentPhase, id: string): AgentPhase {
  if (prev?.kind !== "running_tools") return prev;
  const tools = prev.tools.filter((t) => t.id !== id);
  if (tools.length === 0) return { kind: "waiting_model" };
  return { kind: "running_tools", tools };
}

/** Live output for shells; for codemode, the calls its script has made so far. None for any other update. */
export function liveToolResult(id: string, name: string, partialResult: Partial<ToolResultMessage> | undefined): ToolResultMessage | undefined {
  const content = partialResult?.content;
  if ((name !== "bash" && name !== "powershell" && name !== CODEMODE_TOOL_NAME) || !Array.isArray(content)) return undefined;
  return {
    role: "toolResult",
    toolCallId: id,
    toolName: name,
    content,
    isError: partialResult?.isError,
    details: partialResult?.details,
  };
}

/** The running calls' results with `id`'s set to `result`, or without it when there is none; the same map when nothing changes. */
export function withToolResult(
  prev: Map<string, ToolResultMessage>,
  id: string,
  result: ToolResultMessage | undefined,
): Map<string, ToolResultMessage> {
  if (!result && !prev.has(id)) return prev;
  const next = new Map(prev);
  if (result) next.set(id, result);
  else next.delete(id);
  return next;
}
