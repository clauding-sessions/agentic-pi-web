// Fails when a source file grows past the line budget. Small files keep every
// module readable in one sitting; tests are exempt.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

export const MAX_LINES = 400;
const ROOTS = ["src", "packages", "modules"];
const SOURCE = /\.(ts|tsx)$/;
const SKIP_DIRS = new Set(["node_modules", "dist"]);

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

export function overBudget(root: string, max = MAX_LINES): { file: string; lines: number }[] {
  const files = ROOTS.flatMap((r) => {
    try {
      return sourceFiles(join(root, r));
    } catch {
      return [];
    }
  });
  return files
    .map((file) => ({ file: relative(root, file), lines: countLines(readFileSync(file, "utf8")) }))
    .filter((f) => f.lines > max);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const over = overBudget(process.cwd());
  for (const { file, lines } of over) console.error(`${file}: ${lines} lines (max ${MAX_LINES})`);
  process.exitCode = over.length > 0 ? 1 : 0;
}
