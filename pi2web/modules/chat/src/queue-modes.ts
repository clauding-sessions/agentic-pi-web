// pi's `steeringMode` and `followUpMode` (the TUI's /settings "Steering mode"
// and "Follow-up mode"): how many queued steers or follow-ups a turn takes.
// Read from pi's global settings.json; changed through pi itself: RPC's
// set_steering_mode / set_follow_up_mode apply the mode to that session and
// save it to the global settings under pi's own lock, as the TUI does. Every
// open session gets the change at once, as Pi Web applied it.
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fail, type ServerContext, type SessionProcess } from "@pi2web/server";
import { z } from "zod";

const QueueMode = z.enum(["one-at-a-time", "all"]);
type QueueMode = z.infer<typeof QueueMode>;
export interface QueueModes {
  steeringMode: QueueMode;
  followUpMode: QueueMode;
}

export const QueueModesSchema = z
  .object({ steeringMode: QueueMode.optional(), followUpMode: QueueMode.optional() })
  .refine((update) => update.steeringMode !== undefined || update.followUpMode !== undefined, "Nothing to change");

const mode = (value: unknown): QueueMode => (value === "all" ? "all" : "one-at-a-time");

/** The global modes; pi's defaults when there is no settings file. */
export async function readQueueModes(agentDir: string): Promise<QueueModes> {
  let text: string;
  try {
    text = (await readFile(join(agentDir, "settings.json"), "utf8")).replace(/^\uFEFF/, "");
  } catch {
    return { steeringMode: "one-at-a-time", followUpMode: "one-at-a-time" };
  }
  let settings: unknown = {};
  try {
    if (text.trim()) settings = JSON.parse(text);
  } catch {
    // pi refuses to write a broken file too; the user repairs it by hand.
    fail(500, "pi's settings.json is not valid JSON");
  }
  const s = typeof settings === "object" && settings !== null ? (settings as Record<string, unknown>) : {};
  // pi reads an older file's `queueMode` as `steeringMode`.
  return { steeringMode: mode("steeringMode" in s ? s.steeringMode : s.queueMode), followUpMode: mode(s.followUpMode) };
}

/** Saves the modes through pi and applies them to every open session. */
export async function applyQueueModes(
  ctx: ServerContext,
  update: Partial<QueueModes>,
): Promise<QueueModes> {
  const current = await readQueueModes(ctx.config.piAgentDir);
  // The control process saves it; a session that ends meanwhile reads it when it starts again.
  await setModes(await ctx.processes.control(), update);
  await Promise.allSettled(ctx.processes.sessions().map((proc) => setModes(proc, update)));
  return { ...current, ...update };
}

async function setModes(proc: SessionProcess, update: Partial<QueueModes>): Promise<void> {
  if (update.steeringMode) await proc.client.request({ type: "set_steering_mode", mode: update.steeringMode });
  if (update.followUpMode) await proc.client.request({ type: "set_follow_up_mode", mode: update.followUpMode });
}
