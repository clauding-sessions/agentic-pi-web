// Fails when a source file grows past the line budget. Small files keep every
// module readable in one sitting; tests are exempt.
//
// The UI and the workflow engine taken over from Pi Web (packages/web,
// packages/workflows) came with longer files. They
// are listed in loc-baseline.json with their length at the takeover: such a
// file may shrink but not grow, and leaves the list once it fits the budget.
// `node tools/loc-budget.ts --update` lowers the entries to the current lengths.
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

export const MAX_LINES = 400;
const ROOTS = ["src", "packages", "modules"];
const SOURCE = /\.(ts|tsx)$/;
// Translation catalogs (`messages/`) are data that grows with every string.
const SKIP_DIRS = new Set(["node_modules", "dist", "messages"]);

export function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      if (!SKIP_DIRS.has(name)) out.push(...sourceFiles(path));
    } else if (SOURCE.test(name) && !name.includes(".test.")) {
      out.push(path);
    }
  }
  return out;
}

export function countLines(text: string): number {
  if (text === "") return 0;
  return text.split("\n").length - (text.endsWith("\n") ? 1 : 0);
}

export type Baseline = Record<string, number>;

const BASELINE = "tools/loc-baseline.json";

export function readBaseline(root: string): Baseline {
  const path = join(root, BASELINE);
  return existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as Baseline) : {};
}

export function measure(root: string): { file: string; lines: number }[] {
  const files = ROOTS.flatMap((r) => {
    try {
      return sourceFiles(join(root, r));
    } catch {
      return [];
    }
  });
  return files.map((file) => ({ file: relative(root, file), lines: countLines(readFileSync(file, "utf8")) }));
}

/** Files longer than the budget, or than their baseline entry. */
export function overBudget(root: string, max = MAX_LINES, baseline: Baseline = readBaseline(root)): { file: string; lines: number; limit: number }[] {
  return measure(root)
    .map((f) => ({ ...f, limit: Math.max(max, baseline[f.file] ?? 0) }))
    .filter((f) => f.lines > f.limit);
}

/** The baseline lowered to the current lengths; files that fit the budget or are gone leave it. */
export function tightenBaseline(root: string, max = MAX_LINES, baseline: Baseline = readBaseline(root)): Baseline {
  const lengths = new Map(measure(root).map((f) => [f.file, f.lines]));
  const next: Baseline = {};
  for (const [file, limit] of Object.entries(baseline).sort(([a], [b]) => a.localeCompare(b))) {
    const lines = lengths.get(file);
    if (lines !== undefined && lines > max) next[file] = Math.min(limit, lines);
  }
  return next;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = process.cwd();
  if (process.argv.includes("--update")) {
    writeFileSync(join(root, BASELINE), `${JSON.stringify(tightenBaseline(root), null, 2)}\n`);
  } else {
    const over = overBudget(root);
    for (const { file, lines, limit } of over) console.error(`${file}: ${lines} lines (max ${limit})`);
    process.exitCode = over.length > 0 ? 1 : 0;
  }
}
