// Whether a session names a file (from Pi Web's
// lib/session-file-references-core.ts). A file outside the allowed folders may
// still be read (never listed) when the session's transcript names exactly
// that path, so a link in the chat opens. Only text the user, the model or
// pi's own tools wrote counts: a result of any other tool (MCP, codemode,
// third-party extensions) relays text a remote party controls.
import type { SessionEntry } from "./files.ts";

// pi's coding tools and the subagent tools; their results name what they touched.
const CODING_TOOL_NAMES = new Set(["read", "bash", "edit", "write", "grep", "find", "ls"]);
const PATH_REPORTING_TOOL_NAMES = new Set([...CODING_TOOL_NAMES, "Agent", "get_subagent_result", "steer_subagent"]);
// The codemode extension's script store: values a script saved, often straight from MCP results.
const CODEMODE_STORE_ENTRY_TYPE = "codemode-store";

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

const isPathChar = (ch: string) => /[A-Za-z0-9._~+%@/\\:-]/.test(ch);

function hasReferenceBoundaryAfter(text: string, index: number): boolean {
  if (index >= text.length) return true;
  const ch = text[index] as string;
  if (ch === ":") return /\d/.test(text[index + 1] ?? "");
  return !isPathChar(ch);
}

/** `filePath` appears whole: not as a prefix of a longer path, a `:line` suffix allowed. */
function containsExactPathReference(text: string, filePath: string): boolean {
  const targets = filePath.startsWith("/") ? [filePath, `file://${filePath}`] : [filePath];
  for (const haystack of new Set([text, safeDecode(text)])) {
    for (const target of targets) {
      for (let index = haystack.indexOf(target); index !== -1; index = haystack.indexOf(target, index + 1)) {
        const before = index === 0 ? "" : (haystack[index - 1] as string);
        if ((index === 0 || !isPathChar(before)) && hasReferenceBoundaryAfter(haystack, index + target.length)) return true;
      }
    }
  }
  return false;
}

function collectStrings(value: unknown, out: string[]): void {
  if (typeof value === "string") out.push(value);
  else if (Array.isArray(value)) for (const item of value) collectStrings(item, out);
  else if (value && typeof value === "object") for (const item of Object.values(value)) collectStrings(item, out);
}

function field(value: unknown, key: string): unknown {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>)[key] : undefined;
}

/**
 * What another tool's result still authorizes: the file its full output was
 * spilled to, and the arguments of the coding-tool calls it made itself
 * (`nestedCalls`); not its nested MCP calls, whose arguments are as remote as the result.
 */
function collectUntrustedToolResultStrings(message: unknown, out: string[]): void {
  const fullOutputPath = field(field(message, "details"), "fullOutputPath");
  if (typeof fullOutputPath === "string") out.push(fullOutputPath);
  const calls = field(field(message, "nestedCalls"), "calls");
  if (!Array.isArray(calls)) return;
  for (const call of calls) {
    const name = field(call, "name");
    if (typeof name === "string" && CODING_TOOL_NAMES.has(name)) collectStrings(field(call, "arguments"), out);
  }
}

function collectEntryStrings(entry: SessionEntry, out: string[]): void {
  if (entry.type === "custom" && entry.customType === CODEMODE_STORE_ENTRY_TYPE) return;
  // Replaces an earlier entry's model context; never rendered.
  if (entry.type === "context_edit") return;
  if (entry.type === "message" && entry.message) {
    const { message } = entry;
    // Provider input (prompt sections, tool schemas), never a link.
    if (message.role === "system") return;
    if (message.role === "toolResult" && !PATH_REPORTING_TOOL_NAMES.has(typeof message.toolName === "string" ? message.toolName : "")) {
      collectUntrustedToolResultStrings(message, out);
      return;
    }
  }
  collectStrings(entry, out);
}

export function isFilePathReferencedByEntries(filePath: string, entries: readonly SessionEntry[]): boolean {
  for (const entry of entries) {
    const strings: string[] = [];
    collectEntryStrings(entry, strings);
    if (strings.some((text) => containsExactPathReference(text, filePath))) return true;
  }
  return false;
}
