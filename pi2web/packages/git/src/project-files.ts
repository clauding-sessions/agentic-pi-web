// The files of a work tree for the composer's @-mentions: tracked plus
// untracked ones Git does not ignore, as `git ls-files` lists them.
import { runGit } from "./run.ts";

/** Paths relative to `directory`, each once; null outside a work tree or when git fails. */
export async function listProjectFiles(directory: string, env: NodeJS.ProcessEnv): Promise<string[] | null> {
  const stdout = await runGit(directory, ["ls-files", "--cached", "--others", "--exclude-standard", "-z"], {
    env,
    timeoutMs: 10_000,
    maxBuffer: 64 * 1024 * 1024,
  });
  // --cached lists a path once per index stage: a conflict would show it two or three times.
  return stdout === null ? null : [...new Set(stdout.split("\0").filter(Boolean))];
}
