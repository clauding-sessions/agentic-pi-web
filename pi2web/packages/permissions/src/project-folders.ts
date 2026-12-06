// The folders a session's project rules look at (T7.4/1): its own and, in a
// linked worktree, its repository's main folder. Asked for every tool call,
// so each folder's answer is kept a minute (a folder can become a worktree).
import { projectFolders } from "@pi2web/git";

const MAX_CACHED = 200;
const TTL_MS = 60_000;

export class ProjectFolderCache {
  private readonly cached = new Map<string, { at: number; folders: Promise<string[]> }>();
  private readonly find: (cwd: string) => Promise<string[]>;

  constructor(find: (cwd: string) => Promise<string[]> = projectFolders) {
    this.find = find;
  }

  /** The session folder and, in a linked worktree, its main checkout; the folder alone when git cannot tell. */
  get(cwd: string): Promise<string[]> {
    const now = Date.now();
    const cached = this.cached.get(cwd);
    if (cached && now - cached.at < TTL_MS) return cached.folders;
    if (this.cached.size >= MAX_CACHED) this.cached.clear();
    const folders = this.find(cwd).catch(() => [cwd]);
    this.cached.set(cwd, { at: now, folders });
    return folders;
  }
}
