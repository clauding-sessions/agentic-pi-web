// A chat link to a file outside the project (a file pi wrote to /tmp, a path
// the user pasted) opens when that exact path appears in the session: the
// file API then reads (never lists) it. Not every text counts. Left out:
// system messages, the codemode script store, `context_edit` replacements,
// and the results of tools other than pi's coding tools and the subagent
// tools: MCP, codemode and third-party extensions relay text a remote party
// controls. Such a result still counts with its `details.fullOutputPath` and
// the arguments of the coding-tool calls it made (`nestedCalls`). Ported from
// Pi Web's lib/session-file-references-core.ts.
import type { SessionEntry } from "@pi2web/session-files";

const CODING_TOOL_NAMES = new Set(["read", "bash", "edit", "write", "grep", "find", "ls"]);
const PATH_REPORTING_TOOL_NAMES = new Set([...CODING_TOOL_NAMES, "Agent", "get_subagent_result", "steer_subagent"]);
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
  // `path:12` names a line of the file.
  if (ch === ":") return /\d/.test(text[index + 1] ?? "");
  return !isPathChar(ch);
}

function containsExactPath(text: string, filePath: string): boolean {
  const targets = [filePath, `file://${filePath}`];
  for (const haystack of new Set([text, safeDecode(text)])) {
    for (const target of targets) {
      for (let i = haystack.indexOf(target); i !== -1; i = haystack.indexOf(target, i + 1)) {
        if ((i === 0 || !isPathChar(haystack[i - 1] ?? "")) && hasBoundaryAfter(haystack, i + target.length)) return true;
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

function collectUntrustedResult(message: unknown, out: string[]): void {
  const fullOutputPath = field(field(message, "details"), "fullOutputPath");
  if (typeof fullOutputPath === "string") out.push(fullOutputPath);
  const calls = field(field(message, "nestedCalls"), "calls");
  if (!Array.isArray(calls)) return;
  for (const call of calls) {
    const name = field(call, "name");
    if (typeof name === "string" && CODING_TOOL_NAMES.has(name)) collectStrings(field(call, "arguments"), out);
  }
}

function entryStrings(entry: SessionEntry): string[] {
  const out: string[] = [];
  if (entry.type === "custom" && entry.customType === CODEMODE_STORE_ENTRY_TYPE) return out;
  // Replaces an earlier entry's model context; the page never shows it.
  if (entry.type === "context_edit") return out;
  if (entry.type === "message") {
    const role = entry.message?.role;
    if (role === "system") return out;
    if (role === "toolResult" && !PATH_REPORTING_TOOL_NAMES.has(String(entry.message?.toolName ?? ""))) {
      collectUntrustedResult(entry.message, out);
      return out;
    }
  }
  collectStrings(entry, out);
  return out;
}

export function isPathReferencedByEntries(filePath: string, entries: readonly SessionEntry[]): boolean {
  return entries.some((entry) => entryStrings(entry).some((text) => containsExactPath(text, filePath)));
}
