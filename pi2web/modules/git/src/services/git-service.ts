// The changes view, one file's diff and the worktrees of a project. Every
// folder must be in the file scope, as for /api/files; git runs hardened
// (packages/git, S5).
import { lstat } from "node:fs/promises";
import { dirname } from "node:path";
import { ChosenFolders, checkListableDirectory, checkedAbsolutePath, FileError, type FileScope } from "@pi2web/files";
import { addWorktree, findCurrentWorktreePath, getGitFileDiff, getGitStatus, listWorktrees, removeWorktree, type WorktreeInfo } from "@pi2web/git";
import { projectIdentityKey, resolveProject } from "@pi2web/session-files";

export interface WorktreeListing {
  projectRoot: string;
  projectKey: string;
  isGit: boolean;
  isTopLevel: boolean;
  currentWorktreePath: string | null;
  worktrees: WorktreeInfo[];
}

export class GitService {
  readonly #scope: FileScope;
  readonly #chosen: ChosenFolders;

  constructor(scope: FileScope, stateDir: string) {
    this.#scope = scope;
    this.#chosen = ChosenFolders.at(stateDir);
  }

  /** `signal`: a request the explorer replaced (it aborts the old fetch) stops its scan. */
  async status(cwd: string, signal?: AbortSignal) {
    await this.#checkFolder(cwd);
    return getGitStatus(cwd, signal);
  }

  async diff(cwd: string, path: string) {
    await this.#checkFolder(cwd);
    await this.#checkDiffPath(path);
    return getGitFileDiff(cwd, path);
  }

  async worktrees(cwd: string): Promise<WorktreeListing> {
    await this.#checkFolder(cwd);
    const project = await resolveProject(cwd);
    let worktrees: WorktreeInfo[] = [];
    let isGit = true;
    try {
      worktrees = await listWorktrees(cwd);
    } catch {
      isGit = false;
    }
    // Each is a git-verified worktree of this project: browsable before it has a session.
    await this.#chosen.addMissing(worktrees.map((w) => w.path));
    return {
      projectRoot: project.projectRoot,
      projectKey: projectIdentityKey(project.projectRoot),
      isGit,
      isTopLevel: project.isTopLevel,
      currentWorktreePath: findCurrentWorktreePath(worktrees, cwd),
      worktrees,
    };
  }

  async addWorktree(cwd: string, branch: string) {
    await this.#checkFolder(cwd);
    const created = await addWorktree(cwd, branch);
    await this.#chosen.add(created.path);
    return created;
  }

  async removeWorktree(cwd: string, path: string, force: boolean): Promise<void> {
    await this.#checkFolder(cwd);
    await removeWorktree(cwd, path, force);
  }

  async #checkFolder(cwd: string): Promise<void> {
    await checkListableDirectory(this.#scope, checkedAbsolutePath(cwd));
  }

  /** A diffed file may be gone (a deletion): its nearest existing entry decides, never past a dangling link. */
  async #checkDiffPath(filePath: string): Promise<void> {
    let candidate = checkedAbsolutePath(filePath);
    for (;;) {
      try {
        await lstat(candidate);
        if (await this.#scope.allows(candidate)) return;
        break;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") break;
      }
      if (dirname(candidate) === candidate) break;
      candidate = dirname(candidate);
    }
    throw new FileError(403, "Access denied");
  }
}
