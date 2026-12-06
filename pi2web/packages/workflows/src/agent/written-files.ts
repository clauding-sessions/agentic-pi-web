// The files an agent node's run wrote (06 §8 output.includeWrittenFiles): pi's `write` and `edit`,
// the same operations under an MCP server's decorated names, and `apply_patch` (T9.1/2), when
// their result was no error. The tool names and the patch rule are the chat's
// (`@pi2web/shared/tool-names`, `@pi2web/shared/apply-patch-paths`). Paths are resolved against
// the folder the agent worked in.

import { homedir } from "node:os";
import { isAbsolute, resolve } from "node:path";
import { applyPatchWrittenPaths } from "@pi2web/shared/apply-patch-paths";
import { isApplyPatchToolName, isEditToolName, isWriteToolName } from "@pi2web/shared/tool-names";

export interface WrittenFile {
  path: string;
  /** `write` for an apply_patch call too, as in Pi Web. */
  operation: "write" | "edit";
}

function toolPath(input: Record<string, unknown> | undefined): string | undefined {
  const value = input?.file_path ?? input?.path;
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

/** The paths one call wrote, as the tool named them, with its operation. */
function callPaths(call: ToolCallBlock & { name: string }, result: { details?: unknown }): { paths: string[]; operation: WrittenFile["operation"] } | undefined {
  if (isApplyPatchToolName(call.name)) return { paths: applyPatchWrittenPaths(call.arguments, result.details), operation: "write" };
  const operation = isWriteToolName(call.name) ? "write" : isEditToolName(call.name) ? "edit" : undefined;
  const path = toolPath(call.arguments);
  return operation && path ? { paths: [path], operation } : undefined;
}

export interface ToolCallBlock {
  type?: string;
  id?: string;
  name?: string;
  arguments?: Record<string, unknown>;
}

export function writtenFiles(calls: readonly ToolCallBlock[], results: ReadonlyMap<string, unknown>, cwd: string): WrittenFile[] {
  const files = new Map<string, WrittenFile>();
  for (const call of calls) {
    if (call.type !== "toolCall" || typeof call.id !== "string" || typeof call.name !== "string") continue;
    const result = results.get(call.id) as { isError?: boolean; details?: unknown } | undefined;
    if (!result || result.isError) continue;
    const written = callPaths({ ...call, name: call.name }, result);
    if (!written) continue;
    for (const raw of written.paths) {
      const trimmed = raw.trim();
      if (!trimmed) continue;
      const expanded = trimmed === "~" ? homedir() : trimmed.startsWith("~/") ? resolve(homedir(), trimmed.slice(2)) : trimmed;
      const path = isAbsolute(expanded) ? resolve(expanded) : resolve(cwd, expanded);
      if (!files.has(path)) files.set(path, { path, operation: written.operation });
    }
  }
  return [...files.values()];
}
