// A session action pi gives only to commands (navigateTree), run in a
// session's pi through the bridge's command (packages/bridge/src/commands.ts,
// PLAN §8 E31): prepared over the channel, started with the token as a prompt,
// its outcome read over the channel once pi has answered the prompt.
import { BRIDGE_COMMAND, TO_BRIDGE, type BridgeAction } from "@pi2web/bridge";
import { z } from "zod";
import { ProcessError } from "./process-errors.ts";
import type { SessionProcess } from "./session-process.ts";

const Prepared = z.object({ token: z.string().regex(/^[0-9a-f]{32}$/) });
const Outcome = z.discriminatedUnion("status", [
  z.object({ status: z.literal("done"), result: z.object({ cancelled: z.boolean() }) }),
  z.object({ status: z.literal("failed"), message: z.string().max(300) }),
  z.object({ status: z.literal("unknown") }),
]);
/** A pi that starts again (reload, crash) brings its bridge back within this. */
const CONNECT_WAIT_MS = 5_000;

/** pi refused or failed the action; `message` is pi's own, meant for the user. */
export class BridgeActionError extends Error {}

/** Runs `action` in the session's pi; `{ cancelled: true }` when an extension's hook said no. */
export async function runBridgeAction(proc: SessionProcess, action: BridgeAction): Promise<{ cancelled: boolean }> {
  const bridge = proc.bridge && (await proc.bridge.waitConnected(CONNECT_WAIT_MS)) ? proc.bridge : undefined;
  if (!bridge) throw new ProcessError("This needs pi's bridge, which is not connected.", 503);
  const { token } = await bridge.request(TO_BRIDGE.prepareCommand, action, Prepared);
  // pi answers a command's prompt once the command returned; an extension's hook may ask the user first.
  await proc.client.request({ type: "prompt", message: `/${BRIDGE_COMMAND} ${token}` }, { timeoutMs: 0 });
  const outcome = await bridge.request(TO_BRIDGE.commandOutcome, { token }, Outcome);
  if (outcome.status === "done") return outcome.result;
  throw new BridgeActionError(outcome.status === "failed" && outcome.message ? outcome.message : "pi could not do that.");
}
