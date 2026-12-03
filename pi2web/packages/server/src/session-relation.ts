// How pi runs a session that belongs to another one, read from its own file
// every time it opens: a side chat keeps only the tools its entry names
// (never more than SIDE_TOOLS) and connects no MCP server. pi's `--tools`
// allow-list keeps every other tool out, an extension's included.
import { createReadStream } from "node:fs";
import { createInterface } from "node:readline";
import { SIDE_FALLBACK_TOOLS, SIDE_META_TYPE, SIDE_TOOLS } from "@pi2web/shared/side-chat";
import { ProcessError } from "./process-errors.ts";

export type RelationKind = "side";

export interface SessionRelation {
  kind: RelationKind;
  /** pi's arguments for the session, after the session's own. */
  args: string[];
}

const TOOL_NAME = /^[\w-]{1,64}$/;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** The relation the file's entries give; undefined for a plain session or a file that cannot be read (pi reports that). */
export async function sessionRelation(sessionFile: string): Promise<SessionRelation | undefined> {
  const side = await findEntry(sessionFile, SIDE_META_TYPE).catch(() => undefined);
  if (side === undefined) return undefined;
  return { kind: "side", args: sideArgs(side) };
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

/** The first custom entry of `customType`, reading only lines that name it. */
async function findEntry(file: string, customType: string): Promise<unknown> {
  const needle = JSON.stringify(customType);
  const lines = createInterface({ input: createReadStream(file, { encoding: "utf8" }), crlfDelay: Infinity });
  try {
    for await (const line of lines) {
      if (!line.includes(needle)) continue;
      let entry: unknown;
      try {
        entry = JSON.parse(line);
      } catch {
        continue;
      }
      if (isRecord(entry) && entry.type === "custom" && entry.customType === customType) return entry;
    }
  } finally {
    lines.close();
  }
  return undefined;
}
