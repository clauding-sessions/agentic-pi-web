// The control methods on one running session (protocol 1.5, session-methods.ts
// of the protocol), each turned into the request its bridge answers inside pi.
// The answer is checked against the method's result before it goes back.
import { TO_BRIDGE } from "@pi2web/bridge";
import type { BridgeLink } from "@pi2web/bridge/host";
import { SESSION_METHODS, type MethodParams, type MethodResult, type SessionMethod } from "@pi2web/remote-protocol";
import { z } from "zod";
import { RequestError } from "./control-error.ts";

const TITLE_TIMEOUT_MS = 100_000;

export async function answerSessionMethod<M extends SessionMethod>(bridge: BridgeLink | undefined, method: M, params: MethodParams<M>): Promise<MethodResult<M>> {
  if (!bridge || !(await bridge.waitConnected(5_000))) throw new RequestError("failed", "The session's bridge is not connected.");
  let answer: unknown;
  try {
    switch (method) {
      case "session.title": {
        const { message } = params as MethodParams<"session.title">;
        answer = await bridge.request(TO_BRIDGE.sessionTitle, { message }, z.unknown(), TITLE_TIMEOUT_MS);
        break;
      }
    }
  } catch (error) {
    throw new RequestError("failed", error instanceof Error ? error.message.slice(0, 300) : "The session did not answer.");
  }
  const parsed = SESSION_METHODS[method].result.safeParse(answer);
  if (!parsed.success) throw new RequestError("failed", "The session gave an invalid answer.");
  return parsed.data as MethodResult<M>;
}
