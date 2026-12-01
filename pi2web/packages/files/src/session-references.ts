// A file outside the allowed folders opens read-only when the session the
// viewer came from mentions its exact path: a screenshot in /tmp the agent
// made, a file a tool printed. Only text pi's own coding tools, the user and
// the model wrote counts. Results of other tools (MCP, code mode, third-party
// extensions) relay text a remote party controls, so they never authorize a
// path, except the file their full output was spilled to and the coding-tool
// calls a code-mode script made.
import { isRecord } from "@pi2web/shared/is-record";

const SUBAGENT_TOOL_NAMES = ["Agent", "get_subagent_result", "steer_subagent"];
const CODING_TOOL_NAMES = new Set(["read", "bash", "edit", "write", "grep", "find", "ls"]);
const PATH_REPORTING_TOOL_NAMES = new Set([...CODING_TOOL_NAMES, ...SUBAGENT_TOOL_NAMES]);
/** The code-mode extension's script store: values a script saved, often straight from MCP results. */
const CODEMODE_STORE_ENTRY_TYPE = "codemode-store";

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

const isPathChar = (ch: string) => /[A-Za-z0-9._~+%@/\\:-]/.test(ch);

function hasBoundaryAfter(text: string, index: number): boolean {
  if (index >= text.length) return true;
  const ch = text[index] ?? "";
  if (ch === ":") return /\d/.test(text[index + 1] ?? "");
  return !isPathChar(ch);
}

/** Whether `text` names exactly `filePath` (or its `file://` URL), not a longer path that starts with it. */
export function containsExactPathReference(text: string, filePath: string): boolean {
  const targets = filePath.startsWith("/") ? [filePath, `file://${filePath}`] : [filePath];
  for (const haystack of new Set([text, safeDecode(text)])) {
    for (const target of targets) {
      let index = haystack.indexOf(target);
      while (index !== -1) {
        const before = index === 0 ? "" : (haystack[index - 1] ?? "");
        if ((index === 0 || !isPathChar(before)) && hasBoundaryAfter(haystack, index + target.length)) return true;
        index = haystack.indexOf(target, index + 1);
      }
    }
  }
  return false;
}

function collectStrings(value: unknown, out: string[]): void {
  if (typeof value === "string") out.push(value);
  else if (Array.isArray(value)) for (const item of value) collectStrings(item, out);
  else if (isRecord(value)) for (const item of Object.values(value)) collectStrings(item, out);
}

const field = (value: unknown, key: string): unknown => (isRecord(value) ? value[key] : undefined);

/** What a result of a tool outside the trusted set still authorizes (see the header). */
function collectUntrustedToolResultStrings(message: Record<string, unknown>, out: string[]): void {
  const fullOutputPath = field(message.details, "fullOutputPath");
  if (typeof fullOutputPath === "string") out.push(fullOutputPath);
  const calls = field(message.nestedCalls, "calls");
  if (!Array.isArray(calls)) return;
  for (const call of calls) {
    const name = field(call, "name");
    if (typeof name === "string" && CODING_TOOL_NAMES.has(name)) collectStrings(field(call, "arguments"), out);
  }
}

function collectEntryStrings(entry: unknown, out: string[]): void {
  if (!isRecord(entry)) return;
  if (entry.type === "custom" && entry.customType === CODEMODE_STORE_ENTRY_TYPE) return;
  // Replaces an earlier entry's model context; the UI never renders it.
  if (entry.type === "context_edit") return;
  if (entry.type === "message" && isRecord(entry.message)) {
    const message = entry.message;
    // Provider input: prompt sections and tool schemas, never a link.
    if (message.role === "system") return;
    if (message.role === "toolResult" && !PATH_REPORTING_TOOL_NAMES.has(typeof message.toolName === "string" ? message.toolName : "")) {
      collectUntrustedToolResultStrings(message, out);
      return;
    }
  }
  collectStrings(entry, out);
}

/** Whether any of a session's entries (all branches) mentions `filePath` in a way that authorizes it. */
export function isFilePathReferencedByEntries(filePath: string, entries: Iterable<unknown>): boolean {
  for (const entry of entries) {
    const strings: string[] = [];
    collectEntryStrings(entry, strings);
    if (strings.some((text) => containsExactPathReference(text, filePath))) return true;
  }
  return false;
}
