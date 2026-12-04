// bubblewrap's arguments for one command: the whole system read-only, the
// hidden folders replaced by empty ones, the granted folders put back (read
// or write; the protected ones in them hidden again), the project folder writable, new
// namespaces for everything (the network too, unless it is allowed), a fresh
// /proc and /dev, no terminal to inject into, and nothing outliving pi.
import { realpathSync } from "node:fs";
import { dirname } from "node:path";
import { within, type SandboxPolicy } from "./policy.ts";

export function bwrapArgv(bwrap: string, policy: SandboxPolicy, env: Readonly<Record<string, string>>, command: string): string[] {
  const args = [bwrap, "--ro-bind", "/", "/", "--dev", "/dev", "--proc", "/proc"];
  for (const dir of policy.hidden) args.push("--tmpfs", dir);
  // Name resolution may live in a hidden folder (/etc/resolv.conf → /run/systemd/resolve/…).
  const resolver = policy.network ? resolvConfDir(policy) : undefined;
  if (resolver) args.push("--ro-bind", resolver, resolver);
  // Shortest first: an inner folder's access wins inside it.
  for (const folder of policy.folders) args.push(folder.access === "write" ? "--bind" : "--ro-bind", folder.path, folder.path);
  for (const dir of policy.protected) {
    if (policy.folders.some((folder) => within(dir, folder.path))) args.push("--tmpfs", dir);
  }
  args.push("--bind", policy.cwd, policy.cwd);
  if (policy.cwdAlias) args.push("--bind", policy.cwd, policy.cwdAlias);
  args.push("--chdir", policy.cwdAlias ?? policy.cwd);
  args.push("--unshare-all");
  if (policy.network) args.push("--share-net");
  args.push("--die-with-parent", "--new-session", "--clearenv");
  for (const [key, value] of Object.entries(env)) args.push("--setenv", key, value);
  args.push("--", policy.shell, "-c", command);
  return args;
}

function resolvConfDir(policy: SandboxPolicy): string | undefined {
  try {
    const target = realpathSync("/etc/resolv.conf");
    return policy.hidden.some((dir) => within(target, dir)) ? dirname(target) : undefined;
  } catch {
    return undefined;
  }
}
