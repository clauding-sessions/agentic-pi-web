// How pi runs a session that belongs to another one, read from its own file
// every time it opens: a side chat keeps only the tools its entry names
// (never more than SIDE_TOOLS) and connects no MCP server; a subagent runs
// with the resources its metadata recorded when it was created (prompt,
// tools, skills, extensions, MCP). pi's `--tools` allow-list keeps every other
// tool out, an extension's included. A plain session pinned to Chat only
// (T7.4) starts without tools, extensions, skills, templates, themes or MCP;
// its bridge gives its runs the context files alone as their prompt. A
// workflow agent runs with the resources its node chose, a workflow's builder
// with `read` and the builder tools (T9.3, @pi2web/shared/workflow-session).
import { createReadStream } from "node:fs";
import { createInterface } from "node:readline";
import { SIDE_FALLBACK_TOOLS, SIDE_META_TYPE, SIDE_TOOLS } from "@pi2web/shared/side-chat";
import { parseSubagentSnapshot, SUBAGENT_META_TYPE, subagentLaunch, type SubagentResolved, type SubagentResolver, type SubagentResourceSnapshot } from "@pi2web/shared/subagent";
import { builderLaunch, parseWorkflowBuilder, parseWorkflowRun, WORKFLOW_BUILDER_META_TYPE, WORKFLOW_RUN_META_TYPE, workflowRunLaunch, type WorkflowSessionInfo } from "@pi2web/shared/workflow-session";
import { CLEARED, parseToolSelection, TOOL_SELECTION_TYPE } from "@pi2web/bridge/tool-selection";
import { ProcessError } from "./process-errors.ts";

export type RelationKind = "side" | "subagent" | "chat-only" | "workflow" | "builder";

export interface SessionRelation {
  kind: RelationKind;
  /** pi's arguments for the session, after the session's own. */
  args: string[];
  /** Variables for this pi only (the bridge's MCP servers). */
  env?: Record<string, string>;
  /** Prompt texts pi is given as files (process-manager writes them): never read as a path or an option. */
  systemPrompt?: string;
  appendSystemPrompt?: string[];
  /** A workflow agent's or builder's entry: what the bridge may give the session (its sub-workflow tools, subagents, builder tools). */
  workflow?: WorkflowSessionInfo;
}

const TOOL_NAME = /^[\w-]{1,64}$/;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** pi's options for a Chat-only session: nothing but the model and the context files. */
export const CHAT_ONLY_RELATION: SessionRelation = {
  kind: "chat-only",
  args: ["--no-tools", "--no-extensions", "--no-skills", "--no-prompt-templates", "--no-themes", "--no-mcp"],
};

/** The relation the file's entries give; undefined for a plain session or a file that cannot be read (pi reports that). */
export async function sessionRelation(sessionFile: string, resolver?: SubagentResolver): Promise<SessionRelation | undefined> {
  const found = await findEntries(sessionFile, [SIDE_META_TYPE, SUBAGENT_META_TYPE, WORKFLOW_RUN_META_TYPE, WORKFLOW_BUILDER_META_TYPE, TOOL_SELECTION_TYPE]).catch(() => []);
  // A side chat copies its parent's entries: its own entry decides, and is the stricter one.
  const own = found.find((entry) => entry.customType === SIDE_META_TYPE) ?? found.find((entry) => entry.customType !== TOOL_SELECTION_TYPE);
  // The newest valid selection decides, as in the bridge (tool-selection.ts); a side chat copies its parent's.
  const pin = found.map((entry) => entry.customType === TOOL_SELECTION_TYPE ? parseToolSelection(entry.data) : undefined).filter((s) => s !== undefined).at(-1);
  const chatOnly = pin !== undefined && pin !== CLEARED && pin.length === 0;
  if (own?.customType === SIDE_META_TYPE) {
    const args = sideArgs(own);
    return { kind: "side", args: chatOnly ? CHAT_ONLY_RELATION.args : args };
  }
  if (own?.customType === SUBAGENT_META_TYPE) return { kind: "subagent", ...(await subagentArgs(own, resolver)) };
  if (own?.customType === WORKFLOW_BUILDER_META_TYPE) return builderRelation(own);
  // The first workflow-run entry defines the session; later runs of a persistent session keep it.
  if (own) return workflowRelation(own, chatOnly, resolver);
  return chatOnly ? CHAT_ONLY_RELATION : undefined;
}

/** What a snapshot's lists name, found in the session's folder through pi's resolver at every start. */
async function resolveLists(snapshot: SubagentResourceSnapshot, resolver: SubagentResolver): Promise<SubagentResolved> {
  const named = snapshot.loadExtensions && snapshot.extensions !== undefined;
  const [builtins, extensionPaths, skillsText] = await Promise.all([
    resolver.builtins(),
    named && snapshot.extensions ? resolver.extensionPaths(snapshot.extensions) : undefined,
    snapshot.loadSkills && snapshot.skills ? resolver.skillsText(snapshot.skills) : undefined,
  ]);
  return { builtins, ...(extensionPaths ? { extensionPaths } : {}), ...(skillsText !== undefined ? { skillsText } : {}) };
}

/**
 * A subagent's launch from its metadata; a damaged entry is refused, never opened with the full tools.
 * Its `extensions:` and `skills:` lists are found by name in its folder each time it starts.
 */
export async function subagentArgs(entry: unknown, resolver?: SubagentResolver): Promise<Omit<SessionRelation, "kind">> {
  const data = isRecord(entry) ? entry.data : undefined;
  const snapshot = isRecord(data) && data.version === 1 && typeof data.parentSessionId === "string" ? parseSubagentSnapshot(data.resourceSnapshot) : undefined;
  if (!snapshot) throw new ProcessError("This subagent's metadata cannot be read.", 409);
  return subagentLaunch(snapshot, resolver ? await resolveLists(snapshot, resolver) : undefined);
}

/**
 * A workflow agent's launch from its entry; a damaged snapshot is refused, never opened with the full tools.
 * A Chat-only pin (a node without tools) keeps its options. Its named skills and extensions are found like a subagent's (T9.3/3).
 */
export async function workflowRelation(entry: unknown, chatOnly = false, resolver?: SubagentResolver): Promise<SessionRelation> {
  const run = parseWorkflowRun(isRecord(entry) ? entry.data : undefined);
  if (!run) throw new ProcessError("This workflow agent's metadata cannot be read.", 409);
  if (chatOnly && !run.snapshot) return { ...CHAT_ONLY_RELATION, kind: "workflow", workflow: run.info };
  const resolved = run.snapshot && resolver ? await resolveLists(run.snapshot, resolver) : resolver ? { builtins: await resolver.builtins() } : undefined;
  return { kind: "workflow", ...workflowRunLaunch(run, resolved), workflow: run.info };
}

/** A builder session's launch; an entry that does not read is refused. */
export function builderRelation(entry: unknown): SessionRelation {
  const workflowId = parseWorkflowBuilder(isRecord(entry) ? entry.data : undefined);
  if (!workflowId) throw new ProcessError("This builder session's metadata cannot be read.", 409);
  return { kind: "builder", ...builderLaunch(), workflow: { kind: "builder", workflowId } };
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

/** The custom entries of `customTypes`, in file order, reading only lines that name one. */
async function findEntries(file: string, customTypes: readonly string[]): Promise<Record<string, unknown>[]> {
  const needles = customTypes.map((type) => JSON.stringify(type));
  const lines = createInterface({ input: createReadStream(file, { encoding: "utf8" }), crlfDelay: Infinity });
  const found: Record<string, unknown>[] = [];
  try {
    for await (const line of lines) {
      if (!needles.some((needle) => line.includes(needle))) continue;
      let entry: unknown;
      try {
        entry = JSON.parse(line);
      } catch {
        continue;
      }
      if (isRecord(entry) && entry.type === "custom" && typeof entry.customType === "string" && customTypes.includes(entry.customType)) found.push(entry);
    }
  } finally {
    lines.close();
  }
  return found;
}
