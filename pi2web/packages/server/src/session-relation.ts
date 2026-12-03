// How pi runs a session that belongs to another one, read from its own file
// every time it opens: a side chat keeps only the tools its entry names
// (never more than SIDE_TOOLS) and connects no MCP server; a subagent runs
// with the resources its metadata recorded when it was created (prompt,
// tools, skills, extensions, MCP). pi's `--tools` allow-list keeps every other
// tool out, an extension's included.
import { createReadStream } from "node:fs";
import { createInterface } from "node:readline";
import { SIDE_FALLBACK_TOOLS, SIDE_META_TYPE, SIDE_TOOLS } from "@pi2web/shared/side-chat";
import { parseSubagentSnapshot, SUBAGENT_META_TYPE, subagentLaunch } from "@pi2web/shared/subagent";
import { ProcessError } from "./process-errors.ts";

export type RelationKind = "side" | "subagent";

export interface SessionRelation {
  kind: RelationKind;
  /** pi's arguments for the session, after the session's own. */
  args: string[];
  /** Prompt texts pi is given as files (process-manager writes them): never read as a path or an option. */
  systemPrompt?: string;
  appendSystemPrompt?: string[];
}

const TOOL_NAME = /^[\w-]{1,64}$/;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** The relation the file's entries give; undefined for a plain session or a file that cannot be read (pi reports that). */
export async function sessionRelation(sessionFile: string): Promise<SessionRelation | undefined> {
  const found = await findEntry(sessionFile, [SIDE_META_TYPE, SUBAGENT_META_TYPE]).catch(() => undefined);
  if (found === undefined) return undefined;
  if (found.customType === SIDE_META_TYPE) return { kind: "side", args: sideArgs(found) };
  return { kind: "subagent", ...subagentArgs(found) };
}

/** A subagent's launch from its metadata; a damaged entry is refused, never opened with the full tools. */
export function subagentArgs(entry: unknown): Omit<SessionRelation, "kind"> {
  const data = isRecord(entry) ? entry.data : undefined;
  const snapshot = isRecord(data) && data.version === 1 && typeof data.parentSessionId === "string" ? parseSubagentSnapshot(data.resourceSnapshot) : undefined;
  if (!snapshot) throw new ProcessError("This subagent's metadata cannot be read.", 409);
  return subagentLaunch(snapshot);
}

/** A side chat's arguments; a damaged entry is refused, never opened with the full tools. */
export function sideArgs(entry: unknown): string[] {
  const data = isRecord(entry) ? entry.data : undefined;
  if (!isRecord(data) || data.version !== 1 || typeof data.parentSessionId !== "string") {
    throw new ProcessError("This side chat's metadata cannot be read.", 409);
  }
  const listed = data.tools;
  if (listed !== undefined && (!Array.isArray(listed) || !listed.every((name) => typeof name === "string" && TOOL_NAME.test(name)))) {
    throw new ProcessError("This side chat's metadata cannot be read.", 409);
  }
  const tools = ((listed as string[] | undefined) ?? SIDE_FALLBACK_TOOLS).filter((name) => SIDE_TOOLS.includes(name));
  return [...(tools.length > 0 ? ["--tools", tools.join(",")] : ["--no-tools"]), "--no-mcp"];
}

/** The first custom entry of one of `customTypes`, reading only lines that name one. */
async function findEntry(file: string, customTypes: readonly string[]): Promise<Record<string, unknown> | undefined> {
  const needles = customTypes.map((type) => JSON.stringify(type));
  const lines = createInterface({ input: createReadStream(file, { encoding: "utf8" }), crlfDelay: Infinity });
  try {
    for await (const line of lines) {
      if (!needles.some((needle) => line.includes(needle))) continue;
      let entry: unknown;
      try {
        entry = JSON.parse(line);
      } catch {
        continue;
      }
      if (isRecord(entry) && entry.type === "custom" && typeof entry.customType === "string" && customTypes.includes(entry.customType)) return entry;
    }
  } finally {
    lines.close();
  }
  return undefined;
}
