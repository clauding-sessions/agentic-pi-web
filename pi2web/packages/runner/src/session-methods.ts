// The control methods on one running session (protocol 1.5, session-methods.ts
// of the protocol), each turned into the request its bridge answers inside pi.
// The bridge applies the PC's rules (a required sandbox, the grant list); the
// answer is shaped and checked against the method's result before it goes back.
import { TO_BRIDGE } from "@pi2web/bridge";
import type { BridgeLink } from "@pi2web/bridge/host";
import { SESSION_METHODS, SESSION_TOOLS, TOOL_DESCRIPTION_CHARS, type MethodParams, type MethodResult, type SessionMethod } from "@pi2web/remote-protocol";
import { z } from "zod";
import { RequestError } from "./control-error.ts";

const TITLE_TIMEOUT_MS = 100_000;
/** The first sandbox start runs a probe. */
const SANDBOX_TIMEOUT_MS = 20_000;

const ToolList = z.array(z.looseObject({ name: z.string(), description: z.string(), active: z.boolean() }));
/** The bridge's status without the session's own folders, which stay on the PC. */
const sandboxAnswer = (answer: unknown) => {
  const { folders: _folders, ...status } = (answer ?? {}) as Record<string, unknown>;
  return status;
};

export async function answerSessionMethod<M extends SessionMethod>(bridge: BridgeLink | undefined, method: M, params: MethodParams<M>): Promise<MethodResult<M>> {
  if (!bridge || !(await bridge.waitConnected(5_000))) throw new RequestError("failed", "The session's bridge is not connected.");
  const ask = (name: string, body: unknown, timeoutMs?: number) => bridge.request(name, body, z.unknown(), timeoutMs);
  let answer: unknown;
  try {
    switch (method) {
      case "session.title": {
        const { message } = params as MethodParams<"session.title">;
        answer = await ask(TO_BRIDGE.sessionTitle, { message }, TITLE_TIMEOUT_MS);
        break;
      }
      case "session.tools.get": {
        const tools = ToolList.parse(await ask(TO_BRIDGE.toolsGet, undefined));
        answer = { tools: tools.slice(0, SESSION_TOOLS).map((tool) => ({ name: tool.name, description: tool.description.slice(0, TOOL_DESCRIPTION_CHARS), active: tool.active })) };
        break;
      }
      case "session.tools.set": {
        const { toolNames } = params as MethodParams<"session.tools.set">;
        await ask(TO_BRIDGE.toolsSet, toolNames === undefined ? {} : { toolNames });
        answer = {};
        break;
      }
      case "session.sandbox.get":
        answer = sandboxAnswer(await ask(TO_BRIDGE.sandboxGet, undefined));
        break;
      case "session.sandbox.set": {
        const { enabled, network } = params as MethodParams<"session.sandbox.set">;
        answer = sandboxAnswer(await ask(TO_BRIDGE.sandboxSet, { enabled, network }, SANDBOX_TIMEOUT_MS));
        break;
      }
    }
  } catch (error) {
    // The bridge's refusals (a sandbox the PC requires, an unknown tool) are short texts meant for the user.
    throw new RequestError("failed", error instanceof Error ? error.message.slice(0, 300) : "The session did not answer.");
  }
  const parsed = SESSION_METHODS[method].result.safeParse(answer);
  if (!parsed.success) throw new RequestError("failed", "The session gave an invalid answer.");
  return parsed.data as MethodResult<M>;
}
