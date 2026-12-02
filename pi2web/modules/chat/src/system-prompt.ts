// pi's current system prompt, which RPC does not report: asked through the
// session's bridge (ctx.getSystemPrompt()). Without an answer the state simply
// carries none, as before the bridge.
import type { SessionProcess } from "@pi2web/server";
import { z } from "zod";

const SystemPromptSchema = z.object({ systemPrompt: z.string() });

export async function systemPromptOf(proc: SessionProcess): Promise<string | undefined> {
  if (!proc.bridge) return undefined;
  try {
    return (await proc.bridge.request("system_prompt", undefined, SystemPromptSchema, { timeoutMs: 3_000 })).systemPrompt;
  } catch {
    return undefined;
  }
}
