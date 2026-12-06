// Tool-call arguments while the model is still writing them, read as pi's
// `parseStreamingJson` reads them. Complete JSON parses as it is. Otherwise the
// text is cut back to the last point where a value ended (a string, number or
// literal being written counts so far), and the open strings, arrays and
// objects are closed. Always an object; `{}` when nothing parses.
// Used only to show a call's fields as they stream in.

const VALID_JSON_ESCAPES = new Set(['"', "\\", "/", "b", "f", "n", "r", "t"]);

function escapeControlCharacter(char: string): string {
  switch (char) {
    case "\b": return "\\b";
    case "\f": return "\\f";
    case "\n": return "\\n";
    case "\r": return "\\r";
    case "\t": return "\\t";
    default: return `\\u${(char.codePointAt(0) ?? 0).toString(16).padStart(4, "0")}`;
  }
}

/** Escapes raw control characters inside strings and doubles backslashes before invalid escapes. */
export function repairJson(json: string): string {
  let repaired = "";
  let inString = false;
  for (let index = 0; index < json.length; index++) {
    const char = json.charAt(index);
    if (!inString) {
      repaired += char;
      if (char === '"') inString = true;
      continue;
    }
    if (char === '"') {
      repaired += char;
      inString = false;
      continue;
    }
    if (char === "\\") {
      const next = json[index + 1];
      if (next === undefined) {
        repaired += "\\\\";
        continue;
      }
      if (next === "u" && /^[0-9a-fA-F]{4}$/.test(json.slice(index + 2, index + 6))) {
        repaired += `\\u${json.slice(index + 2, index + 6)}`;
        index += 5;
        continue;
      }
      if (VALID_JSON_ESCAPES.has(next)) {
        repaired += `\\${next}`;
        index += 1;
        continue;
      }
      repaired += "\\\\";
      continue;
    }
    repaired += (char.codePointAt(0) ?? 0) <= 0x1f ? escapeControlCharacter(char) : char;
  }
  return repaired;
}

interface Frame {
  open: "{" | "[";
  /** In an object: whether the next string is a key. */
  expectKey: boolean;
}

const closersOf = (stack: readonly Frame[]) => stack.map((f) => (f.open === "{" ? "}" : "]")).reverse().join("");

/**
 * The longest prefix of `text` that is valid JSON once its open containers
 * are closed, with those closers appended; undefined when there is none.
 */
export function completePartialJson(text: string): string | undefined {
  const stack: Frame[] = [];
  let checkpoint: string | undefined;
  let inString = false;
  let stringStart = 0;
  let stringIsKey = false;
  let index = 0;
  const mark = (end: number) => {
    checkpoint = text.slice(0, end) + closersOf(stack);
  };
  while (index < text.length) {
    const char = text.charAt(index);
    if (inString) {
      if (char === "\\") index += 2;
      else {
        if (char === '"') {
          inString = false;
          if (!stringIsKey) mark(index + 1);
        }
        index += 1;
      }
      continue;
    }
    const top = stack[stack.length - 1];
    if (char === '"') {
      inString = true;
      stringStart = index;
      stringIsKey = top?.open === "{" && top.expectKey;
    } else if (char === "{" || char === "[") {
      stack.push({ open: char, expectKey: char === "{" });
      mark(index + 1);
    } else if (char === "}" || char === "]") {
      stack.pop();
      mark(index + 1);
    } else if (char === ":" && top) {
      top.expectKey = false;
    } else if (char === "," && top?.open === "{") {
      top.expectKey = true;
    } else if (/[-0-9tfn]/.test(char)) {
      const rest = text.slice(index);
      const literal = /^(?:-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null)/.exec(rest);
      const end = index + (literal?.[0].length ?? 0);
      // Complete once a delimiter follows; otherwise it is still being written.
      if (literal && /[\s,\]}]/.test(text[end] ?? "")) {
        mark(end);
        index = end;
        continue;
      }
      // The text ends in this value. As pi's partial parse reads it: the
      // number so far, a literal begun as the literal.
      const word = ["true", "false", "null"].find((w) => w.startsWith(rest));
      const number = rest.endsWith(".") ? undefined : /^-?(?:0|[1-9]\d*)(?:\.\d+)?/.exec(rest)?.[0];
      if (word ?? number) checkpoint = text.slice(0, index) + (word ?? number) + closersOf(stack);
      break;
    }
    index += 1;
  }
  if (inString && !stringIsKey) {
    // Keep the value written so far: drop an escape cut short, close the string.
    let body = text.slice(stringStart);
    const cut = /\\u[0-9a-fA-F]{0,3}$|\\$/.exec(body);
    if (cut && (/\\*$/.exec(body.slice(0, cut.index))?.[0].length ?? 0) % 2 === 0) body = body.slice(0, cut.index);
    return text.slice(0, stringStart) + body + '"' + closersOf(stack);
  }
  return checkpoint;
}

function parseObject(json: string): unknown {
  try {
    return JSON.parse(json);
  } catch (error) {
    const repaired = repairJson(json);
    if (repaired !== json) return JSON.parse(repaired);
    throw error;
  }
}

export function parseStreamingJson<T = Record<string, unknown>>(partialJson: string | undefined): T {
  if (!partialJson || partialJson.trim() === "") return {} as T;
  try {
    return parseObject(partialJson) as T;
  } catch {
    // pi reads the text without trailing whitespace, also inside a string being written.
    const completed = completePartialJson(partialJson.trimEnd());
    if (completed === undefined) return {} as T;
    try {
      return (parseObject(completed) ?? {}) as T;
    } catch {
      return {} as T;
    }
  }
}
