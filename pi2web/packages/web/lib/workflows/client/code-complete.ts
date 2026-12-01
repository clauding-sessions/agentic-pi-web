// [agentic-fork] Suggestions for the Code node's editor (04 §1): the names the JavaScript worker and
// the Python runner provide ($input / _input, $json / _json, node outputs …), the members of
// `$input` and of a node's accessor, and node names inside `$('…')` / `_node('…')`. Pure; the
// editor shows them at the caret.

export interface CodeCompletion {
  label: string;
  apply: string;
  detail?: string;
  /** Caret position inside `apply` after inserting (default: its end). */
  caret?: number;
}

export interface CodeCompletionResult {
  from: number;
  to: number;
  options: CodeCompletion[];
}

const JS_GLOBALS: CodeCompletion[] = [
  { label: "$input", apply: "$input", detail: "the node's input items" },
  { label: "$json", apply: "$json", detail: "the current item's JSON (per item)" },
  { label: "$binary", apply: "$binary", detail: "the current item's files (per item)" },
  { label: "$itemIndex", apply: "$itemIndex", detail: "the current item's position" },
  { label: "$('Node')", apply: "$('')", detail: "another node's output", caret: 3 },
  { label: "$vars", apply: "$vars", detail: "workflow variables" },
  { label: "$workflow", apply: "$workflow", detail: "id, name, active" },
  { label: "$execution", apply: "$execution", detail: "id, mode, resumeUrl" },
  { label: "$runIndex", apply: "$runIndex" },
  { label: "$now", apply: "$now", detail: "DateTime in the workflow's time zone" },
  { label: "$today", apply: "$today" },
  { label: "$jmespath()", apply: "$jmespath(, '')", detail: "JMESPath query", caret: 10 },
  { label: "DateTime", apply: "DateTime", detail: "Luxon" },
  { label: "items", apply: "items", detail: "all input items (once for all)" },
  { label: "console.log()", apply: "console.log()", caret: 12 },
];

const PY_GLOBALS: CodeCompletion[] = [
  { label: "_input", apply: "_input", detail: "the node's input items" },
  { label: "_json", apply: "_json", detail: "the current item's JSON (per item)" },
  { label: "_items", apply: "_items", detail: "all input items" },
  { label: "_node('Node')", apply: "_node('')", detail: "another node's output", caret: 7 },
  { label: "_vars", apply: "_vars", detail: "workflow variables" },
  { label: "_workflow", apply: "_workflow" },
  { label: "_execution", apply: "_execution" },
  { label: "_now", apply: "_now", detail: "ISO time" },
  { label: "_itemIndex", apply: "_itemIndex" },
  { label: "print()", apply: "print()", caret: 6 },
];

const JS_INPUT_MEMBERS: CodeCompletion[] = [
  { label: "all()", apply: "all()", detail: "every item" },
  { label: "first()", apply: "first()" },
  { label: "last()", apply: "last()" },
  { label: "item", apply: "item", detail: "the current item (per item)" },
];

const PY_INPUT_MEMBERS: CodeCompletion[] = [
  { label: "all()", apply: "all()", detail: "every item" },
  { label: "first()", apply: "first()" },
  { label: "last()", apply: "last()" },
  { label: "item", apply: "item", detail: "the current item" },
];

const ITEM_MEMBERS: CodeCompletion[] = [{ label: "json", apply: "json" }, { label: "binary", apply: "binary" }];

function word(text: string, caret: number): { start: number; word: string } {
  let start = caret;
  while (start > 0 && /[\w$]/.test(text[start - 1])) start -= 1;
  return { start, word: text.slice(start, caret) };
}

function filter(options: CodeCompletion[], prefix: string, from: number, to: number): CodeCompletionResult | null {
  const lower = prefix.toLowerCase();
  const matching = options.filter((option) => option.label.toLowerCase().startsWith(lower) && option.label !== prefix);
  return matching.length ? { from, to, options: matching } : null;
}

export function completeCode(text: string, caret: number, language: "javascript" | "python", nodeNames: readonly string[]): CodeCompletionResult | null {
  const before = text.slice(0, caret);
  // A node name inside $('…') or _node('…').
  const call = /(\$|_node)\(\s*(['"])([^'"]*)$/.exec(before);
  if (call) {
    const typed = call[3];
    const from = caret - typed.length;
    const options = nodeNames.map((name) => ({ label: name, apply: name }));
    return filter(options, typed, from, caret);
  }
  const { start, word: typed } = word(text, caret);
  // Members after a dot.
  if (start > 0 && text[start - 1] === ".") {
    const owner = before.slice(0, start - 1);
    if (/(\$input|_input)$/.test(owner)) return filter(language === "python" ? PY_INPUT_MEMBERS : JS_INPUT_MEMBERS, typed, start, caret);
    if (/(\$|_node)\(\s*['"][^'"]*['"]\s*\)$/.test(owner)) return filter(language === "python" ? PY_INPUT_MEMBERS : JS_INPUT_MEMBERS, typed, start, caret);
    if (/(\.item|\.first\(\)|\.last\(\))$/.test(owner)) return filter(ITEM_MEMBERS, typed, start, caret);
    return null;
  }
  const sigil = language === "python" ? "_" : "$";
  if (!typed || (!typed.startsWith(sigil) && typed.length < 2)) return null;
  return filter(language === "python" ? PY_GLOBALS : JS_GLOBALS, typed, start, caret);
}
