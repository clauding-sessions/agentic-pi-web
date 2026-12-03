// A session's tool preset (Pi Web's `pi-web:tool-selection`, ADR 0002): the
// built-in tools it is pinned to, kept as custom entries in its own file. The
// newest valid entry wins; `cleared` hands the session back to pi's
// `defaultTools`; an empty list is Chat only. Shared by the bridge, which
// applies the pin inside pi, and the server, which starts a Chat-only session
// with its options and shows the pin.

export const TOOL_SELECTION_TYPE = "pi-web:tool-selection";
/** The built-in tools a preset chooses among (Linux and macOS: no PowerShell). */
export const PRESET_TOOLS: readonly string[] = ["bash", "read", "edit", "write", "grep", "find", "ls"];
/** Tools that can change something: a pin without them is read-only. */
const WRITE_CAPABLE: readonly string[] = ["bash", "powershell", "edit", "write"];

export const CLEARED = "cleared";

/** One entry's selection: the pinned tools, `cleared`, or undefined when it is not a valid selection. */
export function parseToolSelection(data: unknown): string[] | typeof CLEARED | undefined {
  if (typeof data !== "object" || data === null || Array.isArray(data)) return undefined;
  const v = data as { version?: unknown; tools?: unknown; cleared?: unknown };
  if (v.version !== 1) return undefined;
  if (v.cleared === true) return CLEARED;
  if (!Array.isArray(v.tools) || !v.tools.every((tool) => typeof tool === "string" && PRESET_TOOLS.includes(tool))) return undefined;
  return [...new Set(v.tools as string[])];
}

/** The pin the newest valid entry gives; undefined for none or a cleared one. */
export function latestToolSelection(entries: readonly unknown[]): string[] | undefined {
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i] as { type?: unknown; customType?: unknown; data?: unknown } | undefined;
    if (entry?.type !== "custom" || entry.customType !== TOOL_SELECTION_TYPE) continue;
    const selection = parseToolSelection(entry.data);
    if (selection !== undefined) return selection === CLEARED ? undefined : selection;
  }
  return undefined;
}

/** A pin that names tools, none of which can change anything (Read-only and its subsets). */
export const isReadOnlySelection = (tools: readonly string[] | undefined): boolean =>
  tools !== undefined && tools.length > 0 && !tools.some((name) => WRITE_CAPABLE.includes(name));
