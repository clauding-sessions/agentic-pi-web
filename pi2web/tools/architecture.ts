// The layering of docs/architecture.md, checked on the source: which folder a
// file is in decides what it may import. Code that predates a rule is listed
// in architecture-baseline.json with its count of violations: the count may
// shrink, never grow, and the entry leaves once the file follows the rules.
// `node tools/architecture.ts --update` lowers the entries to the current counts.
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

export type Rule =
  /** A module file outside index.ts, test-support.ts and the layer folders. */
  | "module-layout"
  /** Hono or an HTTP helper outside a module's controllers/. */
  | "http-outside-controller"
  /** A controller that reads files or starts processes itself. */
  | "controller-io"
  /** A model importing a service or controller, a service importing a controller. */
  | "upward-import"
  /** A module importing another module. */
  | "cross-module"
  /** Web code outside the API layer making a request (`fetch`, `EventSource`, `XMLHttpRequest`, `sendBeacon`). */
  | "web-fetch";

export type Counts = Partial<Record<Rule, number>>;
export type Baseline = Record<string, Counts>;

const BASELINE = "tools/architecture-baseline.json";
const SKIP_DIRS = new Set(["node_modules", "dist", "testing", "messages"]);
const LAYERS = ["controllers", "services", "models", "views"] as const;
const MODULE_ROOT_FILES = new Set(["index.ts", "test-support.ts"]);
/** The HTTP helpers of @pi2web/server: controllers' tools. */
const HTTP_HELPERS = new Set(["fail", "readJson", "readQuery", "sse", "jsonError", "requireJsonBody", "contentDisposition"]);
const IO_MODULES = new Set(["node:fs", "node:fs/promises", "node:child_process"]);

const isTest = (file: string) => /\.test\.(ts|mjs|tsx)$/.test(file) || file.endsWith(".test-support.ts");

function sourceFiles(dir: string, pattern: RegExp): string[] {
  if (!existsSync(dir)) return [];
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      if (!SKIP_DIRS.has(name)) out.push(...sourceFiles(path, pattern));
    } else if (pattern.test(name) && !isTest(name)) {
      out.push(path);
    }
  }
  return out;
}

interface Import {
  specifier: string;
  names: string[];
  /** `import type …`: no code runs, so no I/O. */
  typeOnly: boolean;
}

/** Every `import … from`, `export … from` and `import("…")` of a file, with the names it takes. */
export function importsOf(text: string): Import[] {
  const found: Import[] = [];
  for (const match of text.matchAll(/(?:^|\n)\s*(?:import|export)\s+(type\s+)?([^;]*?)\s+from\s+["']([^"']+)["']/g)) {
    const clause = match[2] ?? "";
    const braced = /\{([^}]*)\}/.exec(clause)?.[1] ?? "";
    const names = braced
      .split(",")
      .map((part) => part.trim().replace(/^type\s+/, "").split(/\s+as\s+/)[0]?.trim() ?? "")
      .filter(Boolean);
    const typeOnly = Boolean(match[1]) || (names.length > 0 && /^\{([^}]*)\}$/.test(clause.trim()) && braced.split(",").every((part) => !part.trim() || /^type\s/.test(part.trim())));
    found.push({ specifier: match[3] ?? "", names: match[1] ? [] : names, typeOnly });
  }
  for (const match of text.matchAll(/(?:^|[^\w.])import\(\s*["']([^"']+)["']\s*\)/g)) found.push({ specifier: match[1] ?? "", names: [], typeOnly: false });
  return found;
}

/** The layer of a module file (`modules/<m>/src/<layer>/…`), "root" for its root files, undefined elsewhere. */
function moduleLayer(file: string): string | undefined {
  const parts = file.split(sep);
  if (parts[0] !== "modules" || parts[2] !== "src") return undefined;
  const rest = parts.slice(3);
  if (rest.length === 1) return MODULE_ROOT_FILES.has(rest[0] ?? "") ? "root" : "misplaced";
  return (LAYERS as readonly string[]).includes(rest[0] ?? "") ? rest[0] : "misplaced";
}

/** The layer a relative import of `file` lands in, inside the same module. */
function targetLayer(file: string, specifier: string): string | undefined {
  if (!specifier.startsWith(".")) return undefined;
  const target = join(file, "..", specifier);
  return moduleLayer(target);
}

function add(counts: Counts, rule: Rule, n = 1): void {
  counts[rule] = (counts[rule] ?? 0) + n;
}

export function checkModuleFile(file: string, text: string): Counts {
  const counts: Counts = {};
  const layer = moduleLayer(file);
  if (layer === undefined) return counts;
  if (layer === "misplaced") add(counts, "module-layout");
  for (const { specifier, names, typeOnly } of importsOf(text)) {
    const http = specifier === "hono" || specifier.startsWith("hono/") || (specifier === "@pi2web/server" && names.some((n) => HTTP_HELPERS.has(n)));
    if (http && layer !== "controllers") add(counts, "http-outside-controller");
    if (layer === "controllers" && !typeOnly && IO_MODULES.has(specifier)) add(counts, "controller-io");
    if (specifier.startsWith("@pi2web/module-")) add(counts, "cross-module");
    const target = targetLayer(file, specifier);
    if (layer === "models" && (target === "services" || target === "controllers")) add(counts, "upward-import");
    if (layer === "services" && target === "controllers") add(counts, "upward-import");
  }
  return counts;
}

/** The web app's folders whose code runs in the browser; the API layer is the only one that asks the server. */
const WEB_SOURCE_DIRS = ["components", "hooks", "lib", "app"];
const WEB_API = (file: string) => file.startsWith(`packages${sep}web${sep}lib${sep}api${sep}`)
  || file === ["packages", "web", "lib", "workflows", "client", "api.ts"].join(sep);
const WEB_REQUEST = /(?<![\w.])(?:(?:window|globalThis|self)\.)?fetch\(|\bnew\s+(?:EventSource|XMLHttpRequest)\b|\bnavigator\.sendBeacon\(/g;

/** `text` without its comments, so a comment that names `fetch(` counts for nothing. Strings stay. */
export function withoutComments(text: string): string {
  let out = "";
  let quote: string | null = null;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (quote) {
      out += char;
      if (char === "\\") out += text[++i] ?? "";
      else if (char === quote) quote = null;
    } else if (char === "/" && text[i + 1] === "/") {
      while (i < text.length && text[i] !== "\n") i++;
      out += "\n";
    } else if (char === "/" && text[i + 1] === "*") {
      const end = text.indexOf("*/", i + 2);
      i = end === -1 ? text.length : end + 1;
    } else {
      if (char === '"' || char === "'" || char === "`") quote = char;
      out += char;
    }
  }
  return out;
}

export function checkWebFile(file: string, text: string): Counts {
  const counts: Counts = {};
  const parts = file.split(sep);
  if (parts[0] !== "packages" || parts[1] !== "web" || !WEB_SOURCE_DIRS.includes(parts[2] ?? "") || WEB_API(file)) return counts;
  const calls = (withoutComments(text).match(WEB_REQUEST) ?? []).length;
  if (calls > 0) add(counts, "web-fetch", calls);
  return counts;
}

/** Every file's violations, keyed by its path from `root`. */
export function measure(root: string): Baseline {
  const files = [
    ...sourceFiles(join(root, "modules"), /\.ts$/),
    ...WEB_SOURCE_DIRS.flatMap((dir) => sourceFiles(join(root, "packages/web", dir), /\.tsx?$/)),
  ];
  const result: Baseline = {};
  for (const path of files) {
    const file = relative(root, path);
    const text = readFileSync(path, "utf8");
    const counts = { ...checkModuleFile(file, text), ...checkWebFile(file, text) };
    if (Object.keys(counts).length > 0) result[file] = counts;
  }
  return result;
}

export function readBaseline(root: string): Baseline {
  const path = join(root, BASELINE);
  return existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as Baseline) : {};
}

/** Violations beyond what the baseline allows. */
export function violations(root: string, baseline: Baseline = readBaseline(root)): { file: string; rule: Rule; count: number; allowed: number }[] {
  const out: { file: string; rule: Rule; count: number; allowed: number }[] = [];
  for (const [file, counts] of Object.entries(measure(root))) {
    for (const [rule, count] of Object.entries(counts) as [Rule, number][]) {
      const allowed = baseline[file]?.[rule] ?? 0;
      if (count > allowed) out.push({ file, rule, count, allowed });
    }
  }
  return out;
}

/** The baseline lowered to the current counts; what is fixed or gone leaves it. */
export function tightenBaseline(root: string, baseline: Baseline = readBaseline(root)): Baseline {
  const now = measure(root);
  const next: Baseline = {};
  for (const file of Object.keys(baseline).sort()) {
    const counts: Counts = {};
    for (const [rule, allowed] of Object.entries(baseline[file] ?? {}) as [Rule, number][]) {
      const count = Math.min(allowed, now[file]?.[rule] ?? 0);
      if (count > 0) counts[rule] = count;
    }
    if (Object.keys(counts).length > 0) next[file] = counts;
  }
  return next;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = process.cwd();
  if (process.argv.includes("--update")) {
    writeFileSync(join(root, BASELINE), `${JSON.stringify(tightenBaseline(root), null, 2)}\n`);
  } else if (process.argv.includes("--init")) {
    writeFileSync(join(root, BASELINE), `${JSON.stringify(measure(root), null, 2)}\n`);
  } else {
    const found = violations(root);
    for (const { file, rule, count, allowed } of found) console.error(`${file}: ${rule} ${count} (allowed ${allowed})`);
    process.exitCode = found.length > 0 ? 1 : 0;
  }
}
