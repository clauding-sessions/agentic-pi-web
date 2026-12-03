// Moving pi's leaf inside a session (Edit from here, continuing another
// branch): pi's RPC has no navigate_tree, its extension API gives
// navigateTree to commands only. The route prepares the move through the
// bridge, sends the bridge's command with the token as a prompt, and reads the
// outcome (packages/bridge/src/commands.ts, PLAN §8 E31).
import { BRIDGE_COMMAND } from "@pi2web/bridge";
import { BridgeActionError, fail, runBridgeAction } from "@pi2web/server";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import type { SessionAdapter } from "./session-adapter.ts";
import { EntryIdSchema } from "./schemas.ts";

export const NavigateTreeSchema = z.object({ type: z.literal("navigate_tree"), targetId: EntryIdSchema });

/** Moves pi's leaf to `targetId`; `{ cancelled: true }` when a `session_before_tree` handler said no. */
export async function navigateTree(adapter: SessionAdapter, targetId: string): Promise<{ cancelled: boolean }> {
  const proc = adapter.proc;
  // A run, a dialog or a `!` command appends to the leaf being moved.
  if (proc.busy || adapter.liveState().isBashRunning) fail(409, "Wait for the current response to finish before moving to another branch.");
  return adapter.exclusive(async () => {
    try {
      return await runBridgeAction(proc, { action: "navigate_tree", targetId });
    } catch (error) {
      if (!(error instanceof BridgeActionError)) throw error;
      throw new HTTPException(400, { res: Response.json({ error: error.message }, { status: 400 }) });
    }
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
