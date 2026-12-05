// The runner archive (PLAN §7.8): this installation's `pi2web-runner` with the
// packages it needs, as the update scripts carry it to a remote PC. The layout
// is the workspace's: our packages (TypeScript, run by Node's type stripping)
// under `packages/`, linked from `node_modules/@pi2web/`, so Node loads them
// from outside `node_modules`; other dependencies (zod) as built JavaScript in
// `node_modules/`. Built from the files, in a fixed order with fixed times:
// the same content gives the same bytes, and its version names the content
// (`<version>+<8 hex>`), so a changed runner is a new version even while the
// release number stays.
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { writeTar, type TarEntry } from "./tar.ts";

export interface RunnerArchive {
  /** The gzip'd tar; every path starts with `pi2web-runner/`. */
  bytes: Buffer;
  sha256: string;
  version: string;
}

const ROOT = "pi2web-runner";
const OURS = "@pi2web/";
const SKIP_DIRS = new Set(["node_modules", "testing", ".git"]);
const SKIP_OURS = /\.test\.|\.test-support\.|\.tsbuildinfo$/;
/** Types, maps and TypeScript sources of other packages: Node does not load them from `node_modules`. */
const SKIP_THEIRS = /\.d\.[cm]?ts$|\.map$|\.ts$|\.tsx$/;

/** This package's folder, as the orchestrator has it. */
export function runnerPackageDir(): string {
  return realpathSync(fileURLToPath(new URL("..", import.meta.url)));
}

/** Where Node finds `name` from `dir`: the closest `node_modules/<name>`. */
function findPackage(name: string, from: string): string {
  for (let dir = from; ; dir = dirname(dir)) {
    const candidate = join(dir, "node_modules", ...name.split("/"));
    if (existsSync(join(candidate, "package.json"))) return realpathSync(candidate);
    if (dirname(dir) === dir) throw new Error(`The runner needs ${name}, which is not installed.`);
  }
}

function filesOf(dir: string, skip: RegExp): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir).sort()) {
    const path = join(dir, name);
    const stat = statSync(path);
    if (stat.isDirectory()) {
      if (!SKIP_DIRS.has(name)) out.push(...filesOf(path, skip));
    } else if (stat.isFile() && !skip.test(name)) out.push(path);
  }
  return out;
}

function dependencies(dir: string): string[] {
  const manifest = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as { dependencies?: Record<string, string> };
  return Object.keys(manifest.dependencies ?? {}).sort();
}

interface Collected {
  entries: TarEntry[];
  runnerManifest: string;
}

/** The runner's package and everything it depends on, as archive entries. */
function collect(runnerDir: string): Collected {
  const entries: TarEntry[] = [];
  const dirs = new Set<string>();
  const addDir = (path: string) => {
    for (let p = path; p && p !== "." && !dirs.has(p); p = dirname(p)) dirs.add(p);
  };
  const addFiles = (from: string, to: string, skip: RegExp) => {
    for (const file of filesOf(from, skip)) {
      const path = `${to}/${relative(from, file).split(sep).join("/")}`;
      addDir(dirname(path));
      entries.push({ type: "file", path, data: readFileSync(file), executable: (statSync(file).mode & 0o111) !== 0 });
    }
  };
  const seen = new Map<string, string>();
  const queue: { name: string; dir: string }[] = [{ name: "@pi2web/runner", dir: runnerDir }];
  let runnerManifest = "";
  while (queue.length) {
    const { name, dir } = queue.shift() as { name: string; dir: string };
    const known = seen.get(name);
    if (known !== undefined) {
      if (known !== dir) throw new Error(`The runner would need two copies of ${name}.`);
      continue;
    }
    seen.set(name, dir);
    if (name.startsWith(OURS)) {
      const folder = `${ROOT}/packages/${basename(dir)}`;
      addFiles(dir, folder, SKIP_OURS);
      if (name === "@pi2web/runner") runnerManifest = `${folder}/package.json`;
      else {
        addDir(`${ROOT}/node_modules/@pi2web`);
        entries.push({ type: "symlink", path: `${ROOT}/node_modules/${name}`, target: `../../packages/${basename(dir)}` });
      }
    } else {
      addFiles(dir, `${ROOT}/node_modules/${name}`, SKIP_THEIRS);
    }
    for (const dep of dependencies(dir)) queue.push({ name: dep, dir: findPackage(dep, dir) });
  }
  for (const path of dirs) entries.push({ type: "dir", path });
  return { entries, runnerManifest };
}

/** Names the content: paths, kinds, link targets and bytes, in order. */
function contentDigest(entries: TarEntry[]): string {
  const hash = createHash("sha256");
  for (const entry of [...entries].sort((a, b) => (a.path < b.path ? -1 : 1))) {
    hash.update(`${entry.type}\0${entry.path}\0${entry.target ?? ""}\0${entry.executable ? 1 : 0}\0`);
    if (entry.data) hash.update(entry.data);
  }
  return hash.digest("hex");
}

/**
 * Builds the archive. `version`: the version it reports (a test's older
 * runner); by default the runner's own version plus the content's digest.
 */
export function buildRunnerArchive(options: { runnerDir?: string; version?: string } = {}): RunnerArchive {
  const runnerDir = options.runnerDir ?? runnerPackageDir();
  const { entries, runnerManifest } = collect(runnerDir);
  const manifestEntry = entries.find((e) => e.path === runnerManifest);
  if (!manifestEntry?.data) throw new Error("The runner's package.json is missing.");
  const manifest = JSON.parse(Buffer.from(manifestEntry.data).toString("utf8")) as { version: string };
  const version = options.version ?? `${manifest.version.split("+")[0]}+${contentDigest(entries).slice(0, 8)}`;
  manifestEntry.data = Buffer.from(`${JSON.stringify({ ...manifest, version }, null, 2)}\n`);
  entries.push({ type: "file", path: `${ROOT}/package.json`, data: Buffer.from(`${JSON.stringify({ name: "pi2web-runner-install", version, private: true, type: "module" }, null, 2)}\n`) });
  const bytes = gzipSync(writeTar(entries), { level: 9 });
  return { bytes, sha256: createHash("sha256").update(bytes).digest("hex"), version };
}
