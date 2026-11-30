// [agentic-fork] Syntax colours of an expression template (09 §6) and the error line of a Code node
// run (04 §1), for the editor's colour layers. Client-safe and free of RegExp lookbehind.

export type ExpressionTokenKind = "text" | "brace" | "variable" | "string" | "number" | "keyword" | "property" | "punct" | "plain";

const KEYWORDS = new Set(["true", "false", "null", "undefined", "typeof", "new", "in", "of", "instanceof", "return", "if", "else", "const", "let", "var", "function", "this"]);

/** Tokens of one `{{ … }}` body: strings, numbers, $variables, keywords, .properties, punctuation. */
function codeTokens(code: string): { text: string; kind: ExpressionTokenKind }[] {
  const tokens: { text: string; kind: ExpressionTokenKind }[] = [];
  const pattern = /("(?:\\.|[^"\\])*"?|'(?:\\.|[^'\\])*'?|`(?:\\.|[^`\\])*`?)|(\d+(?:\.\d+)?)|(\$[A-Za-z_$][\w$]*|\$)|(\.[A-Za-z_$][\w$]*)|([A-Za-z_][\w$]*)|(\s+)|([^\w\s$"'`])/g;
  for (let match = pattern.exec(code); match; match = pattern.exec(code)) {
    if (match[1] !== undefined) tokens.push({ text: match[1], kind: "string" });
    else if (match[2] !== undefined) tokens.push({ text: match[2], kind: "number" });
    else if (match[3] !== undefined) tokens.push({ text: match[3], kind: "variable" });
    else if (match[4] !== undefined) {
      tokens.push({ text: ".", kind: "punct" });
      tokens.push({ text: match[4].slice(1), kind: "property" });
    } else if (match[5] !== undefined) tokens.push({ text: match[5], kind: KEYWORDS.has(match[5]) ? "keyword" : "plain" });
    else tokens.push({ text: match[0], kind: match[6] !== undefined ? "plain" : "punct" });
  }
  return tokens;
}

/** The template as tokens: plain text outside, `{{`/`}}` braces, code tokens inside. */
export function expressionTokens(template: string): { text: string; kind: ExpressionTokenKind }[] {
  const tokens: { text: string; kind: ExpressionTokenKind }[] = [];
  let at = 0;
  while (at < template.length) {
    const open = template.indexOf("{{", at);
    if (open < 0) {
      tokens.push({ text: template.slice(at), kind: "text" });
      break;
    }
    if (open > at) tokens.push({ text: template.slice(at, open), kind: "text" });
    const close = template.indexOf("}}", open + 2);
    tokens.push({ text: "{{", kind: "brace" });
    const body = template.slice(open + 2, close < 0 ? template.length : close);
    tokens.push(...codeTokens(body));
    if (close < 0) break;
    tokens.push({ text: "}}", kind: "brace" });
    at = close + 2;
  }
  return tokens;
}

/** The 1-based code line a Code node error names: "[line 3]", "(line 3)" or "Code:3" in its stack. */
export function codeErrorLine(error: { message?: string; description?: string } | undefined): number | undefined {
  if (!error) return undefined;
  for (const text of [error.message ?? "", error.description ?? ""]) {
    const match = /\[line (\d+)\]|\(line (\d+)\)|\bCode:(\d+)/.exec(text);
    const line = Number(match?.[1] ?? match?.[2] ?? match?.[3]);
    if (Number.isInteger(line) && line > 0) return line;
  }
  return undefined;
}
