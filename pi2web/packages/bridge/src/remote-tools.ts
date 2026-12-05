// `remote_task` (T12.5, PLAN §7.1): hands a task to a paired remote PC and
// waits for its answer. The server runs it as a session on that PC (modules/
// remote); a call here is one request to it, answered when the remote run
// ends, which may be after a long disconnect, so the wait has no deadline of
// its own. Stop in this session stops the remote run. Registered only when the
// server says so: orchestrator mode is on, a PC is paired, and this is a
// session of its own (no subagent, side chat or workflow agent).
import { BridgeError, type Peer } from "./channel.ts";
import type { ExtensionApi, ToolResult } from "./pi-api.ts";
import { TO_SERVER, type RemoteToolConfig } from "./protocol.ts";

export const REMOTE_TASK_TOOL = "remote_task";
const MAX_ANSWER_TEXT = 1024 * 1024;
/** Node's longest timer: the call waits as long as the remote run takes. */
const WAIT_MS = 2_147_483_647;

const failure = (text: string): ToolResult => ({ content: [{ type: "text", text }], details: undefined, isError: true });

function toResult(value: unknown): ToolResult {
  const a = value as { text?: unknown; details?: unknown; isError?: unknown } | undefined;
  if (typeof a?.text !== "string" || a.text.length > MAX_ANSWER_TEXT) return failure("Pi2Web sent an unexpected answer.");
  const details = typeof a.details === "object" && a.details !== null && !Array.isArray(a.details) ? a.details : undefined;
  return { content: [{ type: "text", text: a.text }], details, ...(a.isError === true ? { isError: true } : {}) };
}

function parseConfig(value: unknown): RemoteToolConfig | undefined {
  const v = value as Partial<RemoteToolConfig> | undefined;
  return typeof v?.enabled === "boolean" && typeof v.description === "string" ? (v as RemoteToolConfig) : undefined;
}

/** Asks the server whether this session gets `remote_task`, and registers it. */
export async function registerRemoteTools(pi: ExtensionApi, peer: Peer): Promise<boolean> {
  let config: RemoteToolConfig | undefined;
  try {
    config = parseConfig(await peer.request(TO_SERVER.remoteTools));
  } catch {
    return false;
  }
  if (!config?.enabled) return false;
  pi.registerTool({
    name: REMOTE_TASK_TOOL,
    label: "Remote task",
    description: config.description,
    promptSnippet: "Delegate a task to a paired remote PC and wait for its answer",
    promptGuidelines: [
      "Use remote_task for work that must happen on another PC: its files, tools or hardware.",
      "The remote agent sees only the prompt: include every detail the task needs.",
      "Several remote_task calls in one response run at the same time.",
    ],
    exposure: "model-only",
    executionMode: "parallel",
    parameters: {
      type: "object",
      properties: {
        pc: { type: "string", description: "The remote PC's name, as listed." },
        folder: { type: "string", description: "One of the PC's folders, or a folder inside one. May be left out when the PC has one folder." },
        prompt: { type: "string", description: "The complete task for the remote agent." },
        description: { type: "string", description: "Short label for the session shown in the UI." },
      },
      required: ["pc", "prompt", "description"],
    },
    execute: async (toolCallId, params, signal) => {
      const cancel = () => void peer.request(TO_SERVER.remoteCancel, { toolCallId }).catch(() => undefined);
      signal?.addEventListener("abort", cancel, { once: true });
      try {
        if (signal?.aborted) return failure("The call was stopped.");
        return toResult(await peer.request(TO_SERVER.remoteCall, { toolCallId, params }, WAIT_MS));
      } catch (error) {
        return failure(error instanceof BridgeError && error.code !== "internal" ? error.message : "The remote task failed.");
      } finally {
        signal?.removeEventListener("abort", cancel);
      }
    },
  });
  return true;
}
