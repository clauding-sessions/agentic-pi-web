// Moving pi's leaf inside a session (Edit from here, continuing another
// branch): pi's RPC has no navigate_tree, its extension API gives
// navigateTree to commands only. The route prepares the move through the
// bridge, sends the bridge's command with the token as a prompt, and reads the
// outcome (packages/bridge/src/commands.ts, PLAN §8 E31).
import { BRIDGE_COMMAND, TO_BRIDGE } from "@pi2web/bridge";
import { fail } from "@pi2web/server";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import type { SessionAdapter } from "./session-adapter.ts";
import { EntryIdSchema } from "./schemas.ts";

export const NavigateTreeSchema = z.object({ type: z.literal("navigate_tree"), targetId: EntryIdSchema });

const Prepared = z.object({ token: z.string().regex(/^[0-9a-f]{32}$/) });
const Outcome = z.discriminatedUnion("status", [
  z.object({ status: z.literal("done"), result: z.object({ cancelled: z.boolean() }) }),
  z.object({ status: z.literal("failed"), message: z.string().max(300) }),
  z.object({ status: z.literal("unknown") }),
]);
/** A pi that starts again (reload, crash) brings its bridge back within this. */
const CONNECT_WAIT_MS = 5_000;

/** Moves pi's leaf to `targetId`; `{ cancelled: true }` when a `session_before_tree` handler said no. */
export async function navigateTree(adapter: SessionAdapter, targetId: string): Promise<{ cancelled: boolean }> {
  const proc = adapter.proc;
  // A run, a dialog or a `!` command appends to the leaf being moved.
  if (proc.busy || adapter.liveState().isBashRunning) fail(409, "Wait for the current response to finish before moving to another branch.");
  const bridge = proc.bridge && (await proc.bridge.waitConnected(CONNECT_WAIT_MS)) ? proc.bridge : undefined;
  if (!bridge) fail(503, "Moving to another branch needs pi's bridge, which is not connected.");
  return adapter.exclusive(async () => {
    const { token } = await bridge.request(TO_BRIDGE.prepareCommand, { action: "navigate_tree", targetId }, Prepared);
    // pi answers a command's prompt once the command returned; a `session_before_tree` handler may ask the user first.
    await proc.client.request({ type: "prompt", message: `/${BRIDGE_COMMAND} ${token}` }, { timeoutMs: 0 });
    const outcome = await bridge.request(TO_BRIDGE.commandOutcome, { token }, Outcome);
    if (outcome.status === "done") return outcome.result;
    const message = outcome.status === "failed" && outcome.message ? outcome.message : "pi could not move to that entry.";
    throw new HTTPException(400, { res: Response.json({ error: message }, { status: 400 }) });
  }, "moved to another branch");
}

/** The bridge's command is the server's, not the user's: not listed, not sent from the composer. */
export function withoutBridgeCommand(data: unknown): unknown {
  const commands = (data as { commands?: unknown } | null)?.commands;
  if (!Array.isArray(commands)) return data;
  return { ...(data as object), commands: commands.filter((command: { name?: unknown } | null) => command?.name !== BRIDGE_COMMAND) };
}

export function isBridgeCommand(message: unknown): boolean {
  return typeof message === "string" && (message.trim() === `/${BRIDGE_COMMAND}` || message.trimStart().startsWith(`/${BRIDGE_COMMAND} `));
}
