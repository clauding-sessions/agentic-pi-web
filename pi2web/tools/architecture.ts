// The layering of docs/architecture.md, checked on the source: which folder a
// file is in decides what it may import. Code that predates a rule is listed
// in architecture-baseline.json with its count of violations: the count may
// shrink, never grow, and the entry leaves once the file follows the rules.
// `node tools/architecture.ts --update` lowers the entries to the current counts.
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, normalize, relative, sep } from "node:path";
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
  | "web-fetch"
  /** Web code outside the API layer naming a `/api/` URL: only the API layer knows the routes. */
  | "web-api-url"
  /** The web model (lib/) using React, a hook or a component, or written as .tsx. */
  | "web-model-react"
  /** The web model (lib/ outside lib/api/) taking code from the API layer: it may only name its types. */
  | "web-model-service"
  /** A hook (`export function useX`) in lib/: hooks live in hooks/. */
  | "hook-in-lib"
  /** A plain .ts file in components/: helpers go to lib/, hooks to hooks/. */
  | "component-ts"
  /** A hook importing a component: what both need lives in lib/. */
  | "hook-imports-component"
  /** `export … from`: a forward. Only a package's or module's entry files (its package.json `exports`) may gather others. */
  | "re-export"
  /** A controller file past CONTROLLER_MAX_LINES: its work belongs in services. */
  | "controller-size"
  /** A relative web import into another top folder (`../lib/x`): those name the layer, `@/lib/x`. */
  | "web-relative-layer";

export type Counts = Partial<Record<Rule, number>>;
export type Baseline = Record<string, Counts>;

const BASELINE = "tools/architecture-baseline.json";
const SKIP_DIRS = new Set(["node_modules", "dist", "testing", "messages"]);
const LAYERS = ["controllers", "services", "models", "views"] as const;
const MODULE_ROOT_FILES = new Set(["index.ts", "test-support.ts"]);
/** The HTTP helpers of @pi2web/server: controllers' tools. */
const HTTP_HELPERS = new Set(["fail", "readJson", "readQuery", "sse", "jsonError", "requireJsonBody", "contentDisposition"]);
const IO_MODULES = new Set(["node:fs", "node:fs/promises", "node:child_process"]);
/** The most lines a controller file may have: routes read the request, call a service and answer. */
export const CONTROLLER_MAX_LINES = 200;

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
  if (layer === "controllers" && text.split("\n").length > CONTROLLER_MAX_LINES) add(counts, "controller-size");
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
const WEB_API = (file: string) => file.startsWith(`packages${sep}web${sep}lib${sep}api${sep}`);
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

const WEB_API_URL = /["'`]\/api\//g;

/** Whether `specifier`, imported by the web file `file`, names a file of the API layer. */
function isWebApiSpecifier(file: string, specifier: string): boolean {
  if (specifier.startsWith("@/")) return WEB_API(join("packages", "web", specifier.slice(2)));
  return specifier.startsWith(".") && WEB_API(join(file, "..", specifier));
}
const REACT_SPECIFIER = /^(?:react|react-dom)(?:\/|$)|^@\/(?:components|hooks)\/|^(?:\.\.\/)+(?:components|hooks)\//;
const HOOK_EXPORT = /\bexport\s+(?:function\s+|const\s+)use[A-Z]/g;
const COMPONENT_SPECIFIER = /^@\/components\/|^(?:\.\.\/)+components\//;
const RE_EXPORT = /(?:^|\n)\s*export\s+(?:type\s+)?(?:\*(?:\s+as\s+\w+)?|\{[^}]*\})\s+from\s+["']/g;

/** The names a file's imports bind: `a` and `c` of `import a, { b as c } from`, `d` of `import * as d from`. */
function importedNames(code: string): Set<string> {
  const names = new Set<string>();
  for (const match of code.matchAll(/(?:^|\n)\s*import\s+(?:type\s+)?([^;"']*?)\s+from\s+["']/g)) {
    const clause = match[1] ?? "";
    const braced = /\{([^}]*)\}/.exec(clause)?.[1];
    for (const part of braced?.split(",") ?? []) {
      const local = part.trim().replace(/^type\s+/, "").split(/\s+as\s+/).pop()?.trim();
      if (local) names.add(local);
    }
    const outside = clause.replace(/\{[^}]*\}/, "").split(",").map((part) => part.trim()).filter(Boolean);
    for (const part of outside) names.add(part.replace(/^\*\s+as\s+/, ""));
  }
  return names;
}

/** `export … from`, and `export { name }` of a name the file imported: forwards both. */
export function forwardsOf(code: string): number {
  const imported = importedNames(code);
  let count = (code.match(RE_EXPORT) ?? []).length;
  for (const match of code.matchAll(/(?:^|\n)\s*export\s+(?:type\s+)?\{([^}]*)\}\s*(?!\s*from)(?=;|\n|$)/g)) {
    const names = (match[1] ?? "").split(",").map((part) => part.trim().replace(/^type\s+/, "").split(/\s+as\s+/)[0]?.trim() ?? "");
    if (names.some((name) => imported.has(name))) count += 1;
  }
  return count;
}

export function checkWebFile(file: string, text: string): Counts {
  const counts: Counts = {};
  const parts = file.split(sep);
  if (parts[0] !== "packages" || parts[1] !== "web" || !WEB_SOURCE_DIRS.includes(parts[2] ?? "")) return counts;
  const code = withoutComments(text);
  const reExports = forwardsOf(code);
  if (reExports > 0) add(counts, "re-export", reExports);
  if (parts[2] === "components" && file.endsWith(".ts")) add(counts, "component-ts");
  const imports = importsOf(code);
  const crossing = imports.filter(({ specifier }) => specifier.startsWith(".") && normalize(join(dirname(file), specifier)).split(sep).slice(0, 3).join("/") !== parts.slice(0, 3).join("/")).length;
  if (crossing > 0) add(counts, "web-relative-layer", crossing);
  if (parts[2] === "lib" && !WEB_API(file)) {
    const react = imports.filter(({ specifier }) => REACT_SPECIFIER.test(specifier)).length + (file.endsWith(".tsx") ? 1 : 0);
    if (react > 0) add(counts, "web-model-react", react);
    const services = imports.filter(({ specifier, typeOnly }) => !typeOnly && isWebApiSpecifier(file, specifier)).length;
    if (services > 0) add(counts, "web-model-service", services);
    const hooks = (code.match(HOOK_EXPORT) ?? []).length;
    if (hooks > 0) add(counts, "hook-in-lib", hooks);
  }
  if (parts[2] === "hooks") {
    const components = imports.filter(({ specifier }) => COMPONENT_SPECIFIER.test(specifier)).length;
    if (components > 0) add(counts, "hook-imports-component", components);
  }
  if (WEB_API(file)) return counts;
  const calls = (code.match(WEB_REQUEST) ?? []).length;
  if (calls > 0) add(counts, "web-fetch", calls);
  const urls = (code.match(WEB_API_URL) ?? []).length;
  if (urls > 0) add(counts, "web-api-url", urls);
  return counts;
}

/** The files a package or module names in its package.json `exports` (no wildcards): its entry points. */
function entryFiles(root: string, dir: string): Set<string> {
  const entries = new Set<string>();
  const manifest = join(root, dir, "package.json");
  if (!existsSync(manifest)) return entries;
  const exports = (JSON.parse(readFileSync(manifest, "utf8")) as { exports?: unknown }).exports;
  const visit = (value: unknown): void => {
    if (typeof value === "string") {
      if (!value.includes("*")) entries.add(join(dir, value));
    } else if (value && typeof value === "object") {
      for (const inner of Object.values(value)) visit(inner);
    }
  };
  visit(typeof exports === "string" ? { ".": exports } : exports);
  return entries;
}

/** Forwards in a package or module file that is not one of its entry points. */
export function checkReExports(file: string, text: string, entries: ReadonlySet<string>): Counts {
  if (entries.has(file)) return {};
  const count = forwardsOf(withoutComments(text));
  return count > 0 ? { "re-export": count } : {};
}

/** The packages and modules besides the web app: their forwards are checked against their entry points. */
function packageDirs(root: string): string[] {
  return ["packages", "modules"].flatMap((group) => existsSync(join(root, group))
    ? readdirSync(join(root, group)).map((name) => join(group, name)).filter((dir) => dir !== join("packages", "web") && statSync(join(root, dir)).isDirectory())
    : []);
}

/** Every file's violations, keyed by its path from `root`. */
export function measure(root: string): Baseline {
  const result: Baseline = {};
  const merge = (file: string, counts: Counts) => {
    if (Object.keys(counts).length === 0) return;
    result[file] = { ...result[file], ...counts };
  };
  for (const path of sourceFiles(join(root, "modules"), /\.ts$/)) {
    merge(relative(root, path), checkModuleFile(relative(root, path), readFileSync(path, "utf8")));
  }
  for (const path of WEB_SOURCE_DIRS.flatMap((dir) => sourceFiles(join(root, "packages/web", dir), /\.tsx?$/))) {
    merge(relative(root, path), checkWebFile(relative(root, path), readFileSync(path, "utf8")));
  }
  for (const dir of packageDirs(root)) {
    const entries = entryFiles(root, dir);
    for (const path of sourceFiles(join(root, dir, "src"), /\.ts$/)) {
      const file = relative(root, path);
      merge(file, checkReExports(file, readFileSync(path, "utf8"), entries));
    }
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
