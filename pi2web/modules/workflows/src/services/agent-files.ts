// The session files of workflow agents (T9.3). The server writes a new
// agent's file before its pi starts, as it writes a subagent's: pi saves a new
// session only once a message exists, and every start reads the resources from
// the file (session-relation.ts). The workflow-run entry comes right after the
// header, where the session list's bounded head read finds it. pi appends to
// the file from then on; Pi2Web only reads it afterwards.
import { randomBytes } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import type { Config } from "@pi2web/server";
import { CURRENT_SESSION_VERSION, readSessionFile, readSessionHeader, sessionsDir, sliceActiveBranch, type SessionEntry } from "@pi2web/session-files";
import { PRESET_TOOLS, TOOL_SELECTION_TYPE } from "@pi2web/bridge/tool-selection";
import { SIDE_META_TYPE } from "@pi2web/shared/side-chat";
import { SUBAGENT_META_TYPE } from "@pi2web/shared/subagent";
import { WORKFLOW_BUILDER_META_TYPE, WORKFLOW_RUN_META_TYPE } from "@pi2web/shared/workflow-session";

const entryId = () => randomBytes(4).toString("hex");
const SESSION_ID = /^[\w-]{1,128}$/;
/** Entries that would make a copy something else than a workflow agent (or widen its tools). */
const RELATION_TYPES: ReadonlySet<string> = new Set([SIDE_META_TYPE, SUBAGENT_META_TYPE, WORKFLOW_RUN_META_TYPE, WORKFLOW_BUILDER_META_TYPE, TOOL_SELECTION_TYPE]);

export interface NewSessionFile {
  sessionId: string;
  cwd: string;
  /** The session's name (session_info). */
  title: string;
  /** The custom entry that says what the session is (workflow-run, workflow-builder). */
  meta: { customType: string; data: unknown };
  /** A workflow agent without a snapshot: its built-in tools (a tool-selection pin; `[]` is Chat only). */
  toolNames?: readonly string[];
  /** Entries copied after the meta entry (a template session's branch), chained under it. */
  copied?: readonly SessionEntry[];
}

/** pi's folder for a cwd's sessions (`--<path with dashes>--`), under pi's session directory. */
export async function sessionFolder(config: Config, cwd: string): Promise<string> {
  const safe = `--${resolve(cwd).replace(/^[/\\]/, "").replace(/[/\\:]/g, "-")}--`;
  return join(await sessionsDir(config), safe);
}

/** Writes the file (never over an existing one, `0600`) and answers its path. */
export async function writeSessionFile(config: Config, input: NewSessionFile): Promise<string> {
  if (!SESSION_ID.test(input.sessionId)) throw new Error("invalid session id");
  const timestamp = new Date().toISOString();
  const dir = await sessionFolder(config, input.cwd);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const file = join(dir, `${timestamp.replace(/[:.]/g, "-")}_${input.sessionId}.jsonl`);
  const metaId = entryId();
  const lines: Record<string, unknown>[] = [
    { type: "session", version: CURRENT_SESSION_VERSION, id: input.sessionId, timestamp, cwd: resolve(input.cwd) },
    { type: "custom", customType: input.meta.customType, data: input.meta.data, id: metaId, parentId: null, timestamp },
  ];
  let parentId = metaId;
  for (const entry of input.copied ?? []) {
    lines.push({ ...entry, parentId });
    parentId = entry.id;
  }
  const push = (entry: Record<string, unknown>) => {
    const id = entryId();
    lines.push({ ...entry, id, parentId, timestamp });
    parentId = id;
  };
  push({ type: "session_info", name: input.title.slice(0, 200) });
  if (input.toolNames) push({ type: "custom", customType: TOOL_SELECTION_TYPE, data: { version: 1, tools: input.toolNames.filter((name) => PRESET_TOOLS.includes(name)) } });
  await writeFile(file, lines.map((line) => JSON.stringify(line)).join("\n") + "\n", { mode: 0o600, flag: "wx" });
  return file;
}

/**
 * A template session's active branch, ready to copy: every entry on it but those that say what the
 * template is (a side chat's, subagent's, workflow's entries, a tool pin), whose children move up.
 */
export async function templateBranch(path: string): Promise<SessionEntry[]> {
  const { entries, leafId } = await readSessionFile(path);
  const branch = sliceActiveBranch(entries, leafId, Number.MAX_SAFE_INTEGER);
  const kept: SessionEntry[] = [];
  for (const entry of branch) {
    const customType = typeof entry.customType === "string" ? entry.customType : "";
    if ((entry.type === "custom" && RELATION_TYPES.has(customType)) || entry.type === "session_info") continue;
    kept.push(entry);
  }
  // The copy is a chain: each kept entry under the one before it (writeSessionFile chains them).
  return kept;
}

/** The messages on the session's active branch (output.includeTranscript). */
export async function branchMessages(path: string): Promise<unknown[]> {
  const { entries, leafId } = await readSessionFile(path);
  return sliceActiveBranch(entries, leafId, Number.MAX_SAFE_INTEGER).flatMap((entry) => (entry.type === "message" && entry.message ? [entry.message] : []));
}

/** A path the workflow database names, if it is a session file in pi's session directory with this id; its cwd. */
export async function checkedSessionFile(config: Config, sessionId: string, path: string): Promise<{ path: string; cwd: string } | undefined> {
  if (!SESSION_ID.test(sessionId) || typeof path !== "string" || !path.endsWith(".jsonl")) return undefined;
  const root = resolve(await sessionsDir(config));
  const resolved = resolve(path);
  if (!resolved.startsWith(root + sep)) return undefined;
  const header = await readSessionHeader(resolved);
  return header?.id === sessionId && typeof header.cwd === "string" ? { path: resolved, cwd: header.cwd } : undefined;
}
