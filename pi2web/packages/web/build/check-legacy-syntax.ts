// Fails the build when a chunk holds syntax that iOS Safari 16.2 cannot parse.
// `/` renders entirely on the client, so one such chunk is a blank page
// (pi-web #753). Vite lowers what it can (class static blocks); a RegExp
// lookbehind it cannot, so those must not reach the output as literals.
// A lookbehind built at runtime (`new RegExp("(?<=…)")` in `try`) is fine.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

export interface LegacySyntaxProblem {
  file: string;
  problem: string;
}

const LOOKBEHIND = /\(\?<[=!]/;

/** The problems in one chunk's source. */
export function legacySyntaxProblems(file: string, source: string): LegacySyntaxProblem[] {
  const problems: LegacySyntaxProblem[] = [];
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, false, ts.ScriptKind.JS);
  const visit = (node: ts.Node): void => {
    if (node.kind === ts.SyntaxKind.RegularExpressionLiteral && LOOKBEHIND.test((node as ts.RegularExpressionLiteral).text)) {
      problems.push({ file, problem: `RegExp lookbehind literal ${(node as ts.RegularExpressionLiteral).text.slice(0, 60)}` });
    }
    if (ts.isClassStaticBlockDeclaration(node)) problems.push({ file, problem: "class static block" });
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return problems;
}

export function checkDirectory(dir: string): LegacySyntaxProblem[] {
  return readdirSync(dir, { recursive: true, encoding: "utf8" })
    .filter((name) => name.endsWith(".js"))
    .flatMap((name) => legacySyntaxProblems(name, readFileSync(join(dir, name), "utf8")));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const dir = process.argv[2] ?? "dist";
  const problems = checkDirectory(dir);
  for (const { file, problem } of problems) console.error(`${file}: ${problem}`);
  if (problems.length > 0) {
    console.error("These chunks would fail to parse on iOS Safari 16.2 (see packages/web/build/check-legacy-syntax.ts).");
    process.exitCode = 1;
  }
}
