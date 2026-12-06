// A global skill's newest Git tree hash fetched with git when GitHub's API
// limits the update check (T6.3/2). Origin: Pi Web's lib/skill-updates.ts
// (`resolveGitTreeHash`, MIT, Copyright (c) 2026 agegr). Here git runs
// through the hardened `runGit` (S5) in an empty bare repository of its own,
// over https to github.com only, without blobs, and the repository and ref
// are checked before git sees them.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runGit } from "@pi2web/git";

const GIT_TIMEOUT_MS = 30_000;
const REPOSITORY = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const REF = /^[A-Za-z0-9_][A-Za-z0-9_./-]{0,199}$/;
/** Only https, so a source can never name another transport (ext::, file://). */
const PROTOCOLS = ["-c", "protocol.allow=never", "-c", "protocol.https.allow=always"];

/** The tree hash of `folder` (the whole tree for "") at `ref` of github.com/`source`. */
export async function gitTreeHash(source: string, ref: string, folder: string): Promise<string> {
  if (!REPOSITORY.test(source) || source.includes("..")) throw new Error("Not a GitHub repository");
  if (!REF.test(ref) || ref.includes("..")) throw new Error("Not a Git ref");
  const gitDir = await mkdtemp(join(tmpdir(), "p2w-skill-check-"));
  try {
    const git = (args: string[]) => runGit(gitDir, [...PROTOCOLS, `--git-dir=${gitDir}`, ...args], { timeoutMs: GIT_TIMEOUT_MS });
    await runGit(gitDir, ["init", "--quiet", "--bare", gitDir], { timeoutMs: GIT_TIMEOUT_MS });
    await git(["fetch", "--quiet", "--depth=1", "--filter=blob:none", "--no-tags", "--", `https://github.com/${source}.git`, ref]);
    const hash = (await git(["rev-parse", "--verify", "--end-of-options", folder ? `FETCH_HEAD:${folder}` : "FETCH_HEAD^{tree}"])).trim();
    if (!/^[0-9a-f]{40}$/i.test(hash)) throw new Error("Invalid Git tree hash");
    return hash;
  } finally {
    await rm(gitDir, { recursive: true, force: true });
  }
}
