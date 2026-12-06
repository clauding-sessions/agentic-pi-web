// bubblewrap's arguments for one command: the whole system read-only, the
// hidden folders replaced by empty ones, the granted folders put back (read
// or write; the sensitive places in a write grant read-only, the protected
// ones in any grant hidden again), the project folder writable, new
// namespaces for everything (the network too, unless it is allowed), a fresh
// /proc and /dev, no terminal to inject into, and nothing outliving pi.
import { realpathSync } from "node:fs";
import { dirname } from "node:path";
import { grantFor, within, type SandboxPolicy } from "./policy.ts";

export function bwrapArgv(bwrap: string, policy: SandboxPolicy, env: Readonly<Record<string, string>>, command: string): string[] {
  const args = [bwrap, "--ro-bind", "/", "/", "--dev", "/dev", "--proc", "/proc"];
  for (const dir of policy.hidden) args.push("--tmpfs", dir);
  // Name resolution may live in a hidden folder (/etc/resolv.conf → /run/systemd/resolve/…).
  const resolver = policy.network ? resolvConfDir(policy) : undefined;
  if (resolver) args.push("--ro-bind", resolver, resolver);
  // Shortest first: an inner folder's access wins inside it.
  const bind = (path: string) => args.push(grantFor(policy, path)?.access === "write" ? "--bind" : "--ro-bind", path, path);
  for (const folder of policy.folders) bind(folder.path);
  // A sensitive place that does not exist: its folder read-only at the top, its entries as granted, inner grants again.
  for (const { dir, children } of policy.locked) {
    args.push("--ro-bind", dir, dir);
    for (const child of children) bind(child);
    for (const folder of policy.folders) if (folder.path !== dir && within(folder.path, dir) && !children.includes(folder.path)) bind(folder.path);
  }
  for (const path of policy.readOnly) args.push("--ro-bind-try", path, path);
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
