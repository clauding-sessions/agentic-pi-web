// A child's session file. It is written before its pi starts, as Pi Web
// wrote it at dispatch: pi saves a new session only once a message exists, so
// a queued run, or one whose pi could not start, would otherwise leave no
// trace. The header links the parent (`parentSession`, as pi's newSession
// writes it); the entries are a name, the metadata with the resources the
// child runs with, and its status. pi appends to it from then on. While no
// pi has the file open, the server records a result line itself.
import { randomBytes } from "node:crypto";
import { createReadStream } from "node:fs";
import { appendFile, mkdir, open, writeFile } from "node:fs/promises";
import { createInterface } from "node:readline";
import { dirname, join } from "node:path";
import { CURRENT_SESSION_VERSION } from "@pi2web/session-files";
import { isRecord } from "@pi2web/shared/is-record";
import { SUBAGENT_META_TYPE, SUBAGENT_RESULT_TYPE, SUBAGENT_STATUS_TYPE, type SubagentResourceSnapshot } from "@pi2web/shared/subagent";
import { parseSandboxSetting, SANDBOX_TYPE, sandboxEntryData, type SandboxSetting } from "@pi2web/sandbox/setting";

export interface SubagentMetadata {
  version: 1;
  parentSessionId: string;
  parentSessionPath: string;
  parentToolCallId: string;
  profile: string;
  description: string;
  task: string;
  runInBackground: boolean;
  createdAt: string;
  resourceSnapshot: SubagentResourceSnapshot;
  /** An isolated child's worktree and its branch (T7.3/4). */
  worktreePath?: string;
  worktreeBranch?: string;
}

export interface ResultData {
  version: 1;
  status: "completed" | "failed" | "aborted";
  completedAt: string;
  result?: string;
  error?: string;
  worktreeCleanupError?: string;
  worktreeExists?: boolean;
}

const entryId = () => randomBytes(4).toString("hex");

/** Writes the child's file next to its parent's; answers its path. A sandboxed parent's child starts in the same sandbox (T8.1). */
export async function createChildFile(sessionId: string, cwd: string, parentFile: string, name: string, meta: SubagentMetadata, sandbox?: SandboxSetting): Promise<string> {
  const timestamp = meta.createdAt;
  const dir = dirname(parentFile);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const file = join(dir, `${timestamp.replace(/[:.]/g, "-")}_${sessionId}.jsonl`);
  const ids = [entryId(), entryId(), entryId()];
  const lines: Record<string, unknown>[] = [
    { type: "session", version: CURRENT_SESSION_VERSION, id: sessionId, timestamp, cwd, parentSession: parentFile },
    { type: "session_info", id: ids[0], parentId: null, timestamp, name },
    { type: "custom", customType: SUBAGENT_META_TYPE, data: meta, id: ids[1], parentId: ids[0], timestamp },
    { type: "custom", customType: SUBAGENT_STATUS_TYPE, data: { version: 1, status: "queued" }, id: ids[2], parentId: ids[1], timestamp },
  ];
  if (sandbox?.enabled) lines.push({ type: "custom", customType: SANDBOX_TYPE, data: sandboxEntryData(sandbox), id: entryId(), parentId: ids[2], timestamp });
  await writeFile(file, lines.map((line) => JSON.stringify(line)).join("\n") + "\n", { mode: 0o600, flag: "wx" });
  return file;
}

/** The id of the file's last entry, read from its end. */
async function lastEntryId(file: string): Promise<string | null> {
  const handle = await open(file, "r");
  try {
    const size = (await handle.stat()).size;
    const length = Math.min(size, 1024 * 1024);
    const buffer = Buffer.alloc(length);
    await handle.read(buffer, 0, length, size - length);
    const lines = buffer.toString("utf8").split("\n").filter((line) => line.trim());
    for (let i = lines.length - 1; i >= 0; i--) {
      try {
        const entry = JSON.parse(lines[i] as string) as unknown;
        if (isRecord(entry) && entry.type !== "session" && typeof entry.id === "string") return entry.id;
      } catch {
        // a partial first line of the window
      }
    }
    return null;
  } finally {
    await handle.close();
  }
}

/** Appends a result while no pi has the file open (a queued run stopped, a child whose pi did not start). */
export async function appendResultLine(file: string, data: ResultData): Promise<void> {
  const parentId = await lastEntryId(file);
  const entry = { type: "custom", customType: SUBAGENT_RESULT_TYPE, data, id: entryId(), parentId, timestamp: new Date().toISOString() };
  await appendFile(file, `${JSON.stringify(entry)}\n`);
}

/** The child's metadata and its latest result entry, reading only lines that name them. */
export async function readChildFile(file: string): Promise<{ meta?: SubagentMetadata; result?: ResultData; sandbox?: SandboxSetting }> {
  const found: { meta?: SubagentMetadata; result?: ResultData; sandbox?: SandboxSetting } = {};
  const lines = createInterface({ input: createReadStream(file, { encoding: "utf8" }), crlfDelay: Infinity });
  try {
    for await (const line of lines) {
      if (!line.includes('"pi-web:subagent') && !line.includes(`"${SANDBOX_TYPE}"`)) continue;
      let entry: unknown;
      try {
        entry = JSON.parse(line);
      } catch {
        continue;
      }
      if (!isRecord(entry) || entry.type !== "custom" || !isRecord(entry.data)) continue;
      if (entry.customType === SUBAGENT_META_TYPE && !found.meta && entry.data.version === 1) found.meta = entry.data as unknown as SubagentMetadata;
      else if (entry.customType === SUBAGENT_RESULT_TYPE) found.result = entry.data as unknown as ResultData;
      else if (entry.customType === SANDBOX_TYPE) found.sandbox = parseSandboxSetting(entry.data) ?? found.sandbox;
    }
  } finally {
    lines.close();
  }
  return found;
}
