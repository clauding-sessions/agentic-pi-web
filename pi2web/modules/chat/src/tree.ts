// Moving pi's leaf inside a session (T7.2: "Edit from here", continuing
// another branch): RPC has no navigate_tree, pi's extension commands have
// `ctx.navigateTree()`. The bridge arms the move and answers a prompt line
// with a one-time nonce; pi runs it as the bridge's command; the bridge then
// tells the outcome (packages/bridge/src/tree.ts, docs/bridge.md).
import { prompt } from "@pi2web/pi-rpc";
import { fail, TREE_COMMAND_LINE } from "@pi2web/server";
import { TREE_COMMAND } from "@pi2web/bridge";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import type { SessionAdapter } from "./session-adapter.ts";
import { EntryIdSchema } from "./schemas.ts";

/** pi's own navigate_tree shape, as Pi Web's server took it. */
export const NavigateTreeSchema = z.object({
  type: z.literal("navigate_tree"),
  targetId: EntryIdSchema,
  summarize: z.boolean().optional(),
  customInstructions: z.string().max(10_000).optional(),
  replaceInstructions: z.boolean().optional(),
  label: z.string().max(200).optional(),
});

export async function navigateTree(adapter: SessionAdapter, command: z.infer<typeof NavigateTreeSchema>): Promise<{ cancelled: boolean }> {
  const proc = adapter.proc;
  // pi refuses too, but a `!` command it does not know of would run beside the move.
  if (proc.busy || adapter.liveState().isBashRunning) fail(409, "Wait for the current response to finish before navigating the session tree.");
  const bridge = proc.bridge;
  if (!bridge?.connected) fail(503, "Moving within the session tree needs Pi2Web's bridge extension, which pi did not load.");
  const { type: _type, ...navigation } = command;
  const { command: line } = await bridge.request("tree_arm", navigation);
  const nonce = TREE_COMMAND_LINE.exec(line)?.[1];
  if (!nonce) fail(502, "The bridge sent an invalid tree command.");
  // An extension's `session_before_tree` may ask the user, a summary needs the model: no deadline.
  const disposition = await prompt(proc.client, { message: line }, { timeoutMs: 0 });
  if (disposition !== "handled") fail(502, "pi did not run the tree command.");
  const outcome = await bridge.request("tree_outcome", { nonce });
  // pi's refusal ("Entry … not found") is meant for the user.
  if ("error" in outcome) throw new HTTPException(400, { res: Response.json({ error: outcome.error }, { status: 400 }) });
  return { cancelled: outcome.cancelled };
}

/** The bridge's own commands stay out of the composer's command list. */
export function withoutBridgeCommands(data: unknown): unknown {
  if (typeof data !== "object" || data === null || !Array.isArray((data as { commands?: unknown }).commands)) return data;
  const commands = (data as { commands: unknown[] }).commands.filter((command) => (command as { name?: unknown } | null)?.name !== TREE_COMMAND);
  return { ...data, commands };
}
