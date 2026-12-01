// The project's files as git sees them, for the composer's `@` index: tracked
// and untracked, without what the repository ignores.
import { runGit } from "./run.ts";

export interface GitFileListing {
  files: string[];
  /** More files than `cap`; `files` holds the first `cap`. */
  truncated: boolean;
}

/** Null outside a work tree or when git fails; the caller then walks the folder. */
export async function listGitFiles(cwd: string, cap: number, signal?: AbortSignal): Promise<GitFileListing | null> {
  const result = await runGit(cwd, ["ls-files", "--cached", "--others", "--exclude-standard", "-z"], {
    timeoutMs: 10_000,
    maxBuffer: 64 * 1024 * 1024,
    ...(signal ? { signal } : {}),
  });
  if (!result.ok) return null;
  // --cached lists a path once per index stage: a merge conflict repeats it.
  const all = [...new Set(result.stdout.split("\0").filter(Boolean))];
  return all.length > cap ? { files: all.slice(0, cap), truncated: true } : { files: all, truncated: false };
}
