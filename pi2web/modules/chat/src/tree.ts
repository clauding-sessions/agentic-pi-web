// `navigate_tree` (T7.2): moving pi's leaf inside a session, for "Edit from
// here" and for continuing another branch. RPC has no such command; pi gives
// `navigateTree` to extension commands, so it runs inside the bridge's hidden
// command (BridgeCommands). Refused while the session works, as pi refuses it
// mid-run; page commands wait while pi moves.
import { BridgeError } from "@pi2web/bridge";
import { fail, type BridgeHub } from "@pi2web/server";
import { z } from "zod";
import type { SessionAdapter } from "./session-adapter.ts";
import { EntryIdSchema } from "./schemas.ts";

export const NavigateTreeSchema = z.object({ type: z.literal("navigate_tree"), targetId: EntryIdSchema, summarize: z.boolean().optional() });

/** The bridge's command never shows in the palette, and the page cannot send it. */
const BRIDGE_COMMAND = /^p2w-bridge(?::\d+)?$/;
const TYPED_BRIDGE_COMMAND = /^\s*\/p2w-bridge(?::\d+)?(?:\s|$)/;

export function hidesBridgeCommand(data: unknown): unknown {
  if (typeof data !== "object" || data === null || !Array.isArray((data as { commands?: unknown }).commands)) return data;
  const commands = (data as { commands: { name?: unknown }[] }).commands.filter((c) => typeof c.name !== "string" || !BRIDGE_COMMAND.test(c.name));
  return { ...data, commands };
}

export function isBridgeCommandText(message: unknown): boolean {
  return typeof message === "string" && TYPED_BRIDGE_COMMAND.test(message);
}

/** Moves pi's leaf to `targetId`; `{ cancelled: true }` when a `session_before_tree` handler said no. */
export async function navigateTree(adapter: SessionAdapter, hub: BridgeHub | undefined, command: z.infer<typeof NavigateTreeSchema>): Promise<{ cancelled: boolean }> {
  const proc = adapter.proc;
  if (proc.busy || adapter.liveState().isBashRunning) fail(409, "Wait for the current response to finish before switching branches.");
  const slot = proc.bridge;
  if (!hub || !slot) fail(503, "Moving in the session tree needs Pi2Web's bridge extension.");
  try {
    const result = await adapter.exclusive(() =>
      hub.commands.run(slot, (message) => proc.client.request({ type: "prompt", message }, { timeoutMs: 30_000 }), "navigate_tree", {
        targetId: command.targetId,
        summarize: command.summarize === true,
      }, 10 * 60_000),
    );
    return { cancelled: typeof result === "object" && result !== null && (result as { cancelled?: unknown }).cancelled === true };
  } catch (error) {
    // pi's refusal (an unknown entry, a run that started meanwhile) is meant for the user.
    if (error instanceof BridgeError) fail(409, error.message);
    throw error;
  }
}
