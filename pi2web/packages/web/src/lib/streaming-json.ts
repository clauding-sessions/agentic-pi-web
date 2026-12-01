// Tool-call arguments while the model is still writing them, as pi's
// `parseStreamingJson` (pi-ai `utils/json-parse`) reads them: complete JSON,
// then the parsable prefix, then the same after repairing string escapes.
// Always an object; `{}` when nothing parses.
import { parse as partialParse } from "partial-json";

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
    const char = json[index]!;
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
    const code = char.codePointAt(0) ?? 0;
    repaired += code <= 0x1f ? escapeControlCharacter(char) : char;
  }
  return repaired;
}

function parseJsonWithRepair(json: string): unknown {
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
    return parseJsonWithRepair(partialJson) as T;
  } catch {
    try {
      return (partialParse(partialJson) ?? {}) as T;
    } catch {
      try {
        return (partialParse(repairJson(partialJson)) ?? {}) as T;
      } catch {
        return {} as T;
      }
    }
  }
}
