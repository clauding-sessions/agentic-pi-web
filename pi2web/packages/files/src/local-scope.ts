// The local file scope (S7, PLAN §8 E18): the folders of the sessions pi
// keeps and their projects, the folders pi runs in now, and the folders the
// user chose (a new session's folder, a worktree, an allowed link target).
// Single files elsewhere are readable by path, as pi could read them. The
// modules that need it (files, git) build it from the same parts.
import { isRemotePath } from "@pi2web/shared/remote-ids";
import { ChosenFolders } from "./chosen-folders.ts";
import { FileError } from "./paths.ts";
import { FileScope } from "./scope.ts";

export interface LocalScopeSources {
  stateDir: string;
  /** The session list (the last one is enough). */
  sessions(): Promise<readonly { cwd: string; projectRoot?: string | undefined }[]>;
  /** The folders pi runs in now: a session started a moment ago is not listed yet. */
  runningCwds(): readonly string[];
}

export function localFileScope(sources: LocalScopeSources): FileScope {
  const chosen = ChosenFolders.at(sources.stateDir);
  return new FileScope(
    async () => {
      const roots: string[] = [];
      for (const s of await sources.sessions().catch(() => [])) {
        if (s.cwd) roots.push(s.cwd);
        if (s.projectRoot) roots.push(s.projectRoot);
      }
      roots.push(...sources.runningCwds(), ...(await chosen.list()));
      // A remote PC's folder (T12.4) is never a root on this machine.
      return roots.filter((root) => !isRemotePath(root));
    },
    { readOutsideRoots: true },
  );
}

/** A refusal of this package as the status and short text a route answers with. */
export function fileErrorAnswer(error: unknown): { status: FileError["status"]; message: string } | undefined {
  return error instanceof FileError ? { status: error.status, message: error.message } : undefined;
}
