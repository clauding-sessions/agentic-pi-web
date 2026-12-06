// What the workflow engine may do with sessions, handed over from here (src/modules.ts; modules
// do not import each other): the Pi Session node (stats, transcript, export, rename, pin, archive),
// deleting the agent sessions of pruned executions, and where pi's session files are for the
// Pi Session trigger's view of sessions the CLI runs. Each operation answers `undefined` (or
// false) for a session that does not exist; the engine decides what that means.
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import type { ServerContext } from "@pi2web/server";
import { computeSessionStats, findSessionFile, readSessionFile, sessionsDirSync } from "@pi2web/session-files";
import { deleteSessions } from "./delete.ts";
import { renameSession } from "./rename.ts";
import { sessionToMarkdown, type SessionMarkdownResult } from "@pi2web/session-files/markdown";
import { sessionState } from "./shared-state.ts";

const EXPORT_TIMEOUT_MS = 120_000;
const MAX_EXPORT_BYTES = 64 * 1024 * 1024;
/** exportMarkdown's caps, as in Pi Web; getTranscript keeps the reference quote's. */
const FULL_TRANSCRIPT = { maxMessages: 10_000, maxChars: 10_000_000 };

export interface SessionOperations {
  /** pi's session folder, read once when the workflow service starts. */
  sessionsDir: string;
  /** Sessions the server opened in this process, or runs now: the Pi Session Trigger marks them as the server's. */
  isServerSession(sessionId: string): boolean;
  stats(sessionId: string): Promise<Record<string, unknown> | undefined>;
  markdown(sessionId: string, options: { full: boolean }): Promise<SessionMarkdownResult | undefined>;
  exportHtml(sessionId: string): Promise<{ html: string; fileName: string } | undefined>;
  rename(sessionId: string, name: string): Promise<boolean>;
  setUiState(sessionId: string, flag: { pinned: boolean } | { archived: boolean }): Promise<boolean>;
  /** Deletes the named sessions and the ones below them; running ones stay. Returns how many went. */
  deleteSessions(sessionIds: string[]): Promise<number>;
}

export function sessionOperations(ctx: ServerContext): SessionOperations {
  const { catalog, store } = sessionState(ctx);
  const served = new Set<string>();
  ctx.processes.onStart((proc) => served.add(proc.sessionId));
  const dir = () => sessionsDirSync(ctx.config);

  const fileOf = async (sessionId: string) => (await findSessionFile(dir(), sessionId)) ?? undefined;

  return {
    sessionsDir: dir(),
    isServerSession: (sessionId) => served.has(sessionId) || ctx.processes.get(sessionId) !== undefined,
    async stats(sessionId) {
      const file = await fileOf(sessionId);
      if (!file) return undefined;
      return { ...computeSessionStats((await readSessionFile(file.path)).entries) };
    },
    async markdown(sessionId, options) {
      const file = await fileOf(sessionId);
      if (!file) return undefined;
      const contents = await readSessionFile(file.path);
      return sessionToMarkdown(contents.entries, contents.leafId, options.full ? FULL_TRANSCRIPT : {});
    },
    async exportHtml(sessionId) {
      const file = await fileOf(sessionId);
      if (!file) return undefined;
      // pi runs in a private folder of its own, so no project's settings come into play.
      const work = await mkdtemp(join(tmpdir(), "pi2web-export-"));
      try {
        const output = join(work, "session.html");
        await ctx.processes.exportHtml(file.path, output, { cwd: work, timeoutMs: EXPORT_TIMEOUT_MS });
        const info = await stat(output);
        if (!info.isFile() || info.size > MAX_EXPORT_BYTES) throw new Error("pi did not write a usable export");
        return { html: await readFile(output, "utf8"), fileName: `${basename(file.path, ".jsonl")}.html` };
      } finally {
        await rm(work, { recursive: true, force: true });
      }
    },
    async rename(sessionId, name) {
      return renameSession(ctx, sessionId, name);
    },
    async setUiState(sessionId, flag) {
      if (!(await fileOf(sessionId)) && !ctx.processes.get(sessionId)) return false;
      await store.update({ action: "set", ids: [sessionId], ...flag });
      return true;
    },
    async deleteSessions(sessionIds) {
      const result = await deleteSessions(ctx, catalog, store, sessionIds, { keepRunning: true });
      return result.deleted.length;
    },
  };
}
