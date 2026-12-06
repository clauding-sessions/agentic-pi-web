// sandbox-exec's profile for one command (Seatbelt, SBPL). Later rules win:
// everything is allowed, then writing is denied, the hidden folders are denied
// outright, the granted folders are given back (read, or read and write), the
// sensitive places in them are denied writing, the protected folders are
// denied again, and the project folder and a private
// temp folder are given back.
// Unix sockets are denied (the bridge's, docker's, agents'); with network the
// system resolver's socket stays reachable.
import type { SandboxPolicy } from "./policy.ts";

/** SBPL string literal; the policy refuses paths with control characters. */
const literal = (path: string): string => `"${path.replace(/[\\"]/g, (c) => `\\${c}`)}"`;

export function seatbeltProfile(policy: SandboxPolicy, tmpDir: string): string {
  const project = [policy.cwd, ...(policy.cwdAlias ? [policy.cwdAlias] : [])].map((p) => `(subpath ${literal(p)})`).join(" ");
  const lines = [
    "(version 1)",
    "(allow default)",
    "(deny file-write*)",
    `(deny file-read* file-write* ${policy.hidden.map((p) => `(subpath ${literal(p)})`).join(" ")})`,
    // Shortest first: an inner folder's access wins inside it.
    ...policy.folders.flatMap((folder) =>
      folder.access === "write"
        ? [`(allow file-read* file-write* (subpath ${literal(folder.path)}))`]
        : [`(allow file-read* (subpath ${literal(folder.path)}))`, `(deny file-write* (subpath ${literal(folder.path)}))`],
    ),
    // Sensitive places in a write grant stay read-only, existing or not.
    ...(policy.readOnly.length ? [`(deny file-write* ${policy.readOnly.map((p) => `(subpath ${literal(p)})`).join(" ")})`] : []),
    ...(policy.protected.length ? [`(deny file-read* file-write* ${policy.protected.map((p) => `(subpath ${literal(p)})`).join(" ")})`] : []),
    `(allow file-read* file-write* ${project} (subpath ${literal(tmpDir)}))`,
    '(allow file-write* (literal "/dev/null") (literal "/dev/zero") (literal "/dev/tty") (regex #"^/dev/fd/"))',
    "(deny network-outbound (remote unix-socket))",
    "(deny process-info* (target others))",
  ];
  if (policy.network) lines.push('(allow network-outbound (literal "/private/var/run/mDNSResponder"))');
  else lines.push("(deny network*)");
  return lines.join("\n");
}

export function sandboxExecArgv(policy: SandboxPolicy, env: Readonly<Record<string, string>>, tmpDir: string, command: string): string[] {
  const vars = Object.entries(env).map(([key, value]) => `${key}=${value}`);
  return ["/usr/bin/env", "-i", ...vars, "/usr/bin/sandbox-exec", "-p", seatbeltProfile(policy, tmpDir), policy.shell, "-c", command];
}
