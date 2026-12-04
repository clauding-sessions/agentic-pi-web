// The tools of a workflow's agents (Pi Web's builtin:workflow-tools and
// builtin:workflow-builder): a Pi Agent node's sub-workflows, or the builder
// session's tools. The server decides from the session's own file which a
// session gets and defines them (name, schema, description); a call here is
// one request to it, and its answer is the tool's result. A call that needs
// the person's consent first (a real test run) comes back as a question; the
// answer goes back to the server, which runs or refuses.
import { BridgeError, type Peer } from "./channel.ts";
import type { ExtensionApi, ExtensionContext, ToolResult } from "./pi-api.ts";
import { MAX_WORKFLOW_TOOLS, TO_SERVER, type WorkflowToolDef } from "./protocol.ts";

const MAX_ANSWER_TEXT = 1024 * 1024;
const MAX_TIMEOUT_MS = 2_147_483_647;
const NAME = /^[A-Za-z_][A-Za-z0-9_-]{0,63}$/;
/** Time for the person to answer a question, beyond the call's own. */
const CONFIRM_MS = 24 * 60 * 60 * 1000;

function parseTools(value: unknown): WorkflowToolDef[] {
  const tools = (value as { tools?: unknown } | undefined)?.tools;
  if (!Array.isArray(tools) || tools.length > MAX_WORKFLOW_TOOLS) return [];
  return tools.filter((tool): tool is WorkflowToolDef => {
    const t = tool as Partial<WorkflowToolDef> | undefined;
    return typeof t?.name === "string" && NAME.test(t.name) && typeof t.label === "string" && typeof t.description === "string"
      && typeof t.parameters === "object" && t.parameters !== null && !Array.isArray(t.parameters)
      && typeof t.timeoutMs === "number" && t.timeoutMs > 0;
  });
}

const failure = (text: string): ToolResult => ({ content: [{ type: "text", text }], details: undefined, isError: true });

function toResult(value: unknown): ToolResult | { confirm: { title: string; message: string }; token: string } {
  const a = value as { text?: unknown; details?: unknown; isError?: unknown; confirm?: { title?: unknown; message?: unknown }; token?: unknown } | undefined;
  if (a?.confirm && typeof a.confirm.title === "string" && typeof a.confirm.message === "string" && typeof a.token === "string") {
    return { confirm: { title: a.confirm.title.slice(0, 200), message: a.confirm.message.slice(0, 2000) }, token: a.token };
  }
  if (typeof a?.text !== "string" || a.text.length > MAX_ANSWER_TEXT) return failure("Pi2Web sent an unexpected answer.");
  const details = typeof a.details === "object" && a.details !== null && !Array.isArray(a.details) ? a.details : undefined;
  return { content: [{ type: "text", text: a.text }], details, ...(a.isError === true ? { isError: true } : {}) };
}

/** Asks the server for this session's workflow tools and registers them; returns their names. */
export async function registerWorkflowTools(pi: ExtensionApi, peer: Peer): Promise<string[]> {
  let tools: WorkflowToolDef[];
  try {
    tools = parseTools(await peer.request(TO_SERVER.workflowTools));
  } catch {
    return [];
  }
  for (const tool of tools) {
    const timeoutMs = Math.min(tool.timeoutMs, MAX_TIMEOUT_MS);
    pi.registerTool({
      name: tool.name,
      label: tool.label,
      description: tool.description,
      exposure: "model-only",
      parameters: tool.parameters,
      execute: async (toolCallId, params, signal, _onUpdate, ctx?: ExtensionContext) => {
        const cancel = () => void peer.request(TO_SERVER.workflowCancel, { toolCallId }).catch(() => undefined);
        signal?.addEventListener("abort", cancel, { once: true });
        try {
          if (signal?.aborted) return failure("The call was stopped.");
          let answer = toResult(await peer.request(TO_SERVER.workflowCall, { tool: tool.name, toolCallId, params }, timeoutMs));
          if ("confirm" in answer) {
            const confirmed = ctx?.hasUI === true ? await ctx.ui.confirm(answer.confirm.title, answer.confirm.message, signal ? { signal } : undefined) : false;
            if (signal?.aborted) return failure("The call was stopped.");
            answer = toResult(await peer.request(TO_SERVER.workflowConfirm, { token: answer.token, confirmed }, Math.min(timeoutMs + CONFIRM_MS, MAX_TIMEOUT_MS)));
            // One question per call: a second one is no answer.
            if ("confirm" in answer) return failure("Pi2Web sent an unexpected answer.");
          }
          return answer;
        } catch (error) {
          return failure(error instanceof BridgeError && error.code !== "internal" ? error.message : "The tool call failed.");
        } finally {
          signal?.removeEventListener("abort", cancel);
        }
      },
    });
  }
  return tools.map((tool) => tool.name);
}
