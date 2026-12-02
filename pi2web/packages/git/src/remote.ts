// Asking a repository's remote which commit a branch is at, without running
// anything the repository's config names. Inside a repository, `git ls-remote
// origin` would honor its `core.sshCommand`, `remote.origin.uploadpack`,
// `credential.helper` and `url.*.insteadOf`: each can run a command. So the
// URL is only read from the repository (reading config runs nothing), and the
// remote is asked from outside any repository, over network protocols only.
import { runGit } from "./run.ts";

/** Outside any repository: no repository config applies, only the user's own. */
const NO_REPOSITORY = ["--git-dir=/dev/null"] as const;

/** Network transports only: no `ext::` or `fd::` (they run commands), no local paths. */
const NETWORK_PROTOCOLS = [
  "-c", "protocol.allow=never",
  "-c", "protocol.https.allow=always",
  "-c", "protocol.http.allow=always",
  "-c", "protocol.ssh.allow=always",
  "-c", "protocol.git.allow=always",
] as const;

/** `https://…`, `http://…`, `ssh://…`, `git://…` or scp-like `user@host:path`; never anything that reads as an option. */
export function isNetworkRemoteUrl(url: string): boolean {
  if (!url || url.startsWith("-") || /[\0\n\r]/.test(url)) return false;
  if (/^(?:https?|ssh|git):\/\/[^/\s]+/i.test(url)) return true;
  return /^[\w.-]+@[\w.-]+:[^\s]/.test(url);
}

/** The commit `ref` (e.g. `refs/heads/main`, `HEAD`) is at on the remote `url`; undefined when the remote lacks it. */
export async function remoteHead(url: string, ref: string, options: { timeoutMs?: number } = {}): Promise<string | undefined> {
  if (!isNetworkRemoteUrl(url)) throw new Error("not a network remote");
  if (!/^(?:HEAD|refs\/[\w./-]+)$/.test(ref) || ref.includes("..")) throw new Error("invalid ref");
  const out = await runGit("/", [...NO_REPOSITORY, ...NETWORK_PROTOCOLS, "ls-remote", "--", url, ref], { timeoutMs: options.timeoutMs ?? 15_000 });
  return /^([0-9a-f]{40,64})\s/m.exec(out)?.[1];
}
