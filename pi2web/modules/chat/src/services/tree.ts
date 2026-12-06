// Moving pi's leaf inside a session (Edit from here, continuing another
// branch): pi's RPC has no navigate_tree, its extension API gives
// navigateTree to commands only. The route prepares the move through the
// bridge, sends the bridge's command with the token as a prompt, and reads the
// outcome (packages/bridge/src/commands.ts, PLAN §8 E31). A remote session's
// move is prepared and read by its bridge on the PC (`remote`, T12.4/6).
import { BRIDGE_COMMAND } from "@pi2web/bridge";
import { ServiceError, BridgeActionError, runBridgeAction, type BridgeActionChannel } from "@pi2web/server";
import type { SessionAdapter } from "./session-adapter.ts";

/**
 * Moves pi's leaf to `targetId`, with `summarize` after pi summarized the branch left behind into the new one;
 * `{ cancelled: true }` when a `session_before_tree` handler said no.
 */
export async function navigateTree(adapter: SessionAdapter, targetId: string, summarize = false, remote?: BridgeActionChannel): Promise<{ cancelled: boolean }> {
  const proc = adapter.proc;
  // A run, a dialog or a `!` command appends to the leaf being moved.
  if (proc.busy || adapter.liveState().isBashRunning) throw new ServiceError("conflict", "Wait for the current response to finish before moving to another branch.");
  return adapter.exclusive(async () => {
    try {
      return await runBridgeAction(proc, { action: "navigate_tree", targetId, ...(summarize ? { summarize } : {}) }, remote);
    } catch (error) {
      if (!(error instanceof BridgeActionError)) throw error;
      throw new ServiceError("invalid", error.message);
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
