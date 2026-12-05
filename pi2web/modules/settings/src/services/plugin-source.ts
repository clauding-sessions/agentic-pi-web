// pi's package sources (docs/packages.md): `npm:<name>[@version]`, git
// (`git:host/path[@ref]`, `https://…`, `ssh://…`, `git@host:path`) and local
// paths. Pure string rules, as pi reads them.
import { isAbsolute, resolve } from "node:path";

export interface NpmSource {
  name: string;
  spec: string;
  version?: string;
}

export function parseNpmSource(source: string): NpmSource | undefined {
  if (!source.startsWith("npm:")) return undefined;
  const spec = source.slice(4).trim();
  const match = /^(@?[^@]+(?:\/[^@]+)?)(?:@(.+))?$/.exec(spec);
  return { name: match?.[1] ?? spec, spec, ...(match?.[2] ? { version: match[2] } : {}) };
}

export function isGitSource(source: string): boolean {
  return source.startsWith("git:") || /^(https?|ssh|git):\/\//i.test(source) || /^git@[^:]+:/.test(source);
}

/** A git source without its `@ref`; the ref separately. */
export function splitGitRef(source: string): { repo: string; ref?: string } {
  const value = source.startsWith("git:") ? source.slice(4).trim() : source.trim();
  const split = (head: string, path: string) => {
    const at = path.indexOf("@");
    return at > 0 && at < path.length - 1 ? { repo: head + path.slice(0, at), ref: path.slice(at + 1) } : { repo: head + path };
  };
  const scp = /^(git@[^:]+:)(.+)$/.exec(value);
  if (scp) return split(scp[1] ?? "", scp[2] ?? "");
  const scheme = /^([a-z]+:\/\/[^/]+\/)(.*)$/i.exec(value);
  if (scheme) return split(scheme[1] ?? "", scheme[2] ?? "");
  const slash = value.indexOf("/");
  return slash < 0 ? { repo: value } : split(value.slice(0, slash + 1), value.slice(slash + 1));
}

const EXACT_VERSION = /^v?\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

/** pi updates npm packages without an exact version and git packages without a ref. */
export function isSourceCheckable(source: string): boolean {
  const npm = parseNpmSource(source);
  if (npm) return !EXACT_VERSION.test(npm.version ?? "");
  return isGitSource(source) && splitGitRef(source).ref === undefined;
}

/** The version or ref the source asks for. */
export function configuredVersion(source: string): string | undefined {
  const npm = parseNpmSource(source);
  if (npm) return npm.version;
  return isGitSource(source) ? splitGitRef(source).ref : undefined;
}

/**
 * pi's package identity: npm by name, git by host and path, local by its
 * resolved path (relative to the settings file's folder).
 */
export function packageIdentity(source: string, baseDir: string, home: string): string {
  const npm = parseNpmSource(source);
  if (npm) return `npm:${npm.name}`;
  if (isGitSource(source)) {
    const repo = splitGitRef(source).repo.replace(/^[a-z]+:\/\/(?:[^@/]+@)?/i, "").replace(/^git@([^:]+):/, "$1/");
    return `git:${repo.replace(/\.git$/, "").replace(/\/+$/, "").toLowerCase()}`;
  }
  const path = source === "~" ? home : source.startsWith("~/") ? resolve(home, source.slice(2)) : isAbsolute(source) ? source : resolve(baseDir, source);
  return `local:${path}`;
}

/** A sortable semver triple plus prerelease; undefined for anything else. */
function parseVersion(value: string): { core: number[]; pre: string[] } | undefined {
  const match = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(value.trim());
  if (!match) return undefined;
  return { core: [Number(match[1]), Number(match[2]), Number(match[3])], pre: match[4] ? match[4].split(".") : [] };
}

/** semver order: > 0 when `a` is newer; undefined when either is not a version. */
export function compareVersions(a: string, b: string): number | undefined {
  const x = parseVersion(a);
  const y = parseVersion(b);
  if (!x || !y) return undefined;
  for (let i = 0; i < 3; i++) if (x.core[i] !== y.core[i]) return (x.core[i] ?? 0) - (y.core[i] ?? 0);
  if (x.pre.length === 0 || y.pre.length === 0) return y.pre.length - x.pre.length;
  for (let i = 0; i < Math.max(x.pre.length, y.pre.length); i++) {
    const [p, q] = [x.pre[i], y.pre[i]];
    if (p === undefined) return -1;
    if (q === undefined) return 1;
    if (p === q) continue;
    const [np, nq] = [/^\d+$/.test(p), /^\d+$/.test(q)];
    if (np && nq) return Number(p) - Number(q);
    if (np !== nq) return np ? -1 : 1;
    return p < q ? -1 : 1;
  }
  return 0;
}
