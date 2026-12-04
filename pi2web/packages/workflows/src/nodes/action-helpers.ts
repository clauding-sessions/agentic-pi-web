// Helpers the action nodes share: per-item errors, allowed folders, output limits.

import { realpathSync } from "node:fs";
import { isAbsolute } from "node:path";
import { WorkflowError } from "../errors.ts";
import type { ExecuteContext } from "../node-types.ts";

export const MAX_STREAM_BYTES = 1024 * 1024;

export function withItem<T>(itemIndex: number, run: () => Promise<T>): Promise<T> {
  return run().catch((error: unknown) => {
    if (error && typeof error === "object") (error as { itemIndex?: number }).itemIndex ??= itemIndex;
    throw error;
  });
}

export async function folder(ctx: ExecuteContext, value: unknown, label: string): Promise<string> {
  const path = String(value ?? "").trim();
  if (!path) throw new WorkflowError("invalid_parameter", `${label} is required`);
  if (!isAbsolute(path)) throw new WorkflowError("invalid_parameter", `${label} must be an absolute path`);
  await ctx.assertCwdAllowed(path);
  return realpathSync(path);
}

export function limitText(text: string): string {
  return Buffer.byteLength(text, "utf8") <= MAX_STREAM_BYTES ? text : `${Buffer.from(text, "utf8").subarray(0, MAX_STREAM_BYTES).toString("utf8")}\n… (cut at 1 MB)`;
}
