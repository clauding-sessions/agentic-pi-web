// The subagent tools (Pi Web's lib/subagent-extension.ts): `Agent`,
// `get_subagent_result` and `steer_subagent`. The server starts and follows
// the children (modules/subagents); a call here is one request to it, and its
// answer is the tool's result. Registered only when the server says so for
// this session: the Settings switch is on and the session is no child or side
// chat. The tools are model-only: a codemode script cannot start a child.
import { BridgeError, type Peer } from "./channel.ts";
import type { ExtensionApi, ToolResult } from "./pi-api.ts";
import { TO_SERVER } from "./protocol.ts";
import { MAX_INPUT_BYTES, MAX_INPUT_FILES } from "./subagent-prepare.ts";
import type { SubagentToolAnswer, SubagentToolConfig, SubagentUsage } from "./subagent-protocol.ts";

/** Seconds a foreground run or a result wait lasts by default (Pi Web's SUBAGENT_WAIT_TIMEOUT_MS). */
export const DEFAULT_WAIT_SECONDS = 1800;
/** Node's timers hold at most a signed 32-bit millisecond delay. */
export const MAX_WAIT_SECONDS = Math.floor(2_147_483_647 / 1000);
const MAX_TIMER_MS = 2_147_483_647;
/** Time beyond the wait for the server to start the child and answer. */
const ANSWER_MARGIN_MS = 120_000;
const MAX_ANSWER_TEXT = 1024 * 1024;

const waitTimeout = {
  type: "integer",
  minimum: 1,
  maximum: MAX_WAIT_SECONDS,
  description: "Seconds to wait for completion. Default: 1800 (30 minutes). Use a longer budget for long tasks. Applies only to a foreground Agent or get_subagent_result with wait: true; expiry returns status without cancelling the child.",
};

const agentParameters = (subagentTypeDescription: string) => ({
  type: "object",
  properties: {
    subagent_type: { type: "string", description: subagentTypeDescription },
    prompt: { type: "string", description: "The complete task for the subagent." },
    resume: { type: "string", description: "Existing session ID to continue with its current profile, model, thinking, and context. Omit new-session options." },
    input_files: {
      type: "array",
      items: { type: "string" },
      maxItems: MAX_INPUT_FILES,
      description: `UTF-8 text files under the session cwd to include with the task. Together they may fill about a tenth of the subagent model's context window, at most ${MAX_INPUT_BYTES / 1024} KB. Pass fewer or smaller files, or name the paths in prompt if the subagent can read them.`,
    },
    description: { type: "string", description: "Short activity label shown in the UI." },
    run_in_background: { type: "boolean", description: "Return immediately and notify this session when complete." },
    wait_timeout: waitTimeout,
    model: { type: "string", description: 'Optional provider/modelId override. Append ":<level>" (off, minimal, low, medium, high, xhigh, max) to also set the thinking level for this run, e.g. "provider/model:high".' },
  },
  required: ["prompt", "description"],
});

function parseConfig(value: unknown): SubagentToolConfig | undefined {
  const v = value as Partial<SubagentToolConfig> | undefined;
  if (typeof v?.enabled !== "boolean" || typeof v.agentDescription !== "string" || typeof v.subagentTypeDescription !== "string") return undefined;
  return v as SubagentToolConfig;
}

function toResult(value: unknown): ToolResult {
  const a = value as Partial<SubagentToolAnswer> | undefined;
  if (typeof a?.text !== "string" || a.text.length > MAX_ANSWER_TEXT) return { content: [{ type: "text", text: "Pi2Web sent an unexpected answer." }], details: undefined, isError: true };
  const details = typeof a.details === "object" && a.details !== null && !Array.isArray(a.details) ? a.details : undefined;
  return { content: [{ type: "text", text: a.text }], details, ...(a.isError === true ? { isError: true } : {}) };
}

function waitMs(params: unknown): number {
  const seconds = (params as { wait_timeout?: unknown } | undefined)?.wait_timeout;
  const budget = typeof seconds === "number" && Number.isInteger(seconds) && seconds >= 1 ? Math.min(seconds, MAX_WAIT_SECONDS) : DEFAULT_WAIT_SECONDS;
  return Math.min(MAX_TIMER_MS, budget * 1000 + ANSWER_MARGIN_MS);
}

/** Asks the server whether this session gets the tools, and registers them. */
export async function registerSubagentTools(pi: ExtensionApi, peer: Peer): Promise<boolean> {
  let config: SubagentToolConfig | undefined;
  try {
    config = parseConfig(await peer.request(TO_SERVER.subagentTools));
  } catch {
    return false;
  }
  if (!config?.enabled) return false;

  const call = async (tool: string, toolCallId: string, params: unknown, signal: AbortSignal | undefined, timeoutMs: number): Promise<ToolResult> => {
    const cancel = () => void peer.request(TO_SERVER.subagentCancel, { toolCallId }).catch(() => undefined);
    signal?.addEventListener("abort", cancel, { once: true });
    try {
      if (signal?.aborted) cancel();
      return toResult(await peer.request(TO_SERVER.subagentCall, { tool, toolCallId, params }, timeoutMs));
    } catch (error) {
      const text = error instanceof BridgeError && error.code !== "internal" ? error.message : "The subagent call failed.";
      return { content: [{ type: "text", text }], details: undefined, isError: true };
    } finally {
      signal?.removeEventListener("abort", cancel);
    }
  };

  pi.registerTool({
    name: "Agent",
    label: "Agent",
    description: config.agentDescription,
    promptSnippet: "Delegate a focused task to an inspectable subagent session",
    promptGuidelines: [
      "Use Agent for a focused task that benefits from an isolated context.",
      "Use multiple background Agent calls in the same response for independent parallel work.",
      "Do not duplicate work already delegated to a running subagent.",
    ],
    exposure: "model-only",
    executionMode: "parallel",
    parameters: agentParameters(config.subagentTypeDescription),
    execute: (toolCallId, params, signal) => call("Agent", toolCallId, params, signal, waitMs(params)),
  });
  pi.registerTool({
    name: "get_subagent_result",
    label: "Get agent result",
    description: "Retrieve a subagent session's latest result, such as a report no longer in the conversation. A background run's report arrives on its own when it completes.",
    exposure: "model-only",
    parameters: {
      type: "object",
      properties: {
        agent_id: { type: "string", description: "Subagent session ID." },
        wait: { type: "boolean", description: "Wait for completion within the wait_timeout budget (default 30 minutes). If still active, return status without cancelling the child." },
        wait_timeout: waitTimeout,
      },
      required: ["agent_id"],
    },
    execute: (toolCallId, params, signal) => call("get_subagent_result", toolCallId, params, signal, waitMs(params)),
  });
  pi.registerTool({
    name: "steer_subagent",
    label: "Steer agent",
    description: "Send a steering message to a currently running subagent session.",
    exposure: "model-only",
    parameters: {
      type: "object",
      properties: {
        agent_id: { type: "string", description: "Subagent session ID." },
        message: { type: "string", description: "Instruction to inject after the current tool execution." },
      },
      required: ["agent_id", "message"],
    },
    execute: (toolCallId, params, signal) => call("steer_subagent", toolCallId, params, signal, 30_000),
  });
  return true;
}

const ENTRY_TYPE = /^pi-web:subagent(-status|-result)?$/;

/** A child's lifecycle entries, written by its own pi (`appendEntry`); `name` renames it. */
export function appendSubagentEntries(pi: ExtensionApi, params: unknown): Record<string, never> {
  const p = params as { entries?: unknown; name?: unknown } | undefined;
  const entries = Array.isArray(p?.entries) ? (p.entries as { customType?: unknown; data?: unknown }[]) : undefined;
  const valid = entries !== undefined && entries.length <= 8 && entries.every((e) => typeof e?.customType === "string" && ENTRY_TYPE.test(e.customType) && typeof e.data === "object" && e.data !== null);
  if (!valid || (p?.name !== undefined && (typeof p.name !== "string" || !p.name.trim() || p.name.length > 200))) throw new BridgeError("bad_request", "Invalid subagent entries.");
  if (typeof p?.name === "string") pi.setSessionName(p.name.trim());
  for (const entry of entries) pi.appendEntry(entry.customType as string, entry.data);
  return {};
}

const MAX_USAGE_RECORDS = 50;
const numbers = (value: unknown, keys: readonly string[]) =>
  typeof value === "object" && value !== null && keys.every((key) => { const n = (value as Record<string, unknown>)[key]; return typeof n === "number" && Number.isFinite(n) && n >= 0; });

/**
 * A child run's model usage, recorded in the parent with pi's `appendUsage` (T12.5/9): pi's
 * session totals and footer count it, the model never reads it. `note` names the child.
 */
export function appendSubagentUsage(pi: ExtensionApi, params: unknown): Record<string, never> {
  const p = params as { records?: unknown; note?: unknown } | undefined;
  const records = Array.isArray(p?.records) ? (p.records as Partial<SubagentUsage>[]) : undefined;
  const valid = records !== undefined && records.length <= MAX_USAGE_RECORDS && typeof p?.note === "string" && p.note.length <= 500 &&
    records.every((r) => typeof r?.provider === "string" && r.provider.length > 0 && r.provider.length <= 200 && typeof r.model === "string" && r.model.length > 0 && r.model.length <= 300 &&
      numbers(r.usage, ["input", "output", "cacheRead", "cacheWrite", "totalTokens"]) && numbers(r.usage?.cost, ["input", "output", "cacheRead", "cacheWrite", "total"]));
  if (!valid) throw new BridgeError("bad_request", "Invalid subagent usage.");
  for (const record of records as SubagentUsage[]) pi.appendUsage({ kind: "subagent", provider: record.provider, model: record.model, usage: record.usage, note: p.note as string });
  return {};
}
