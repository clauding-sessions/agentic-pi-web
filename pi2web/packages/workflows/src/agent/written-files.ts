// The files an agent node's run wrote (06 §8 output.includeWrittenFiles): pi's `write` and `edit`
// and the same operations under an MCP server's decorated names, when their result was no error.
// Paths are resolved against the folder the agent worked in.

import { homedir } from "node:os";
import { isAbsolute, resolve } from "node:path";

export interface WrittenFile {
  path: string;
  operation: "write" | "edit";
}

function kind(toolName: string): WrittenFile["operation"] | undefined {
  const name = toolName.toLowerCase();
  if (name === "write" || name.startsWith("write_") || name.endsWith(".write") || name.endsWith("_write")) return "write";
  if (name === "edit" || name.startsWith("edit_") || name.endsWith(".edit") || name.endsWith("_edit") || name.includes("str_replace") || name.includes("replace_editor")) return "edit";
  return undefined;
}

function toolPath(input: Record<string, unknown> | undefined): string | undefined {
  const value = input?.file_path ?? input?.path;
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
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
    const operation = kind(call.name);
    const raw = toolPath(call.arguments);
    const result = results.get(call.id) as { isError?: boolean } | undefined;
    if (!operation || !raw || !result || result.isError) continue;
    const expanded = raw === "~" ? homedir() : raw.startsWith("~/") ? resolve(homedir(), raw.slice(2)) : raw;
    const path = isAbsolute(expanded) ? resolve(expanded) : resolve(cwd, expanded);
    if (!files.has(path)) files.set(path, { path, operation });
  }
  return [...files.values()];
}
