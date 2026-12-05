// The built-in tools Settings › General switches in pi's global
// `defaultTools` (Pi Web's lib/powershell-settings.ts, without PowerShell:
// Pi2Web runs on Linux and macOS). Every other entry is kept.
import { DEFAULT_TOOLS, resolveDefaultToolEntries } from "./codemode-settings.ts";

export const SETTINGS_BUILTIN_TOOLS: readonly string[] = ["read", "grep", "find", "ls", "edit", "write", "bash"];
const isModifier = (entry: string) => entry.startsWith("+") || entry.startsWith("-");

/** The built-in tools a global `defaultTools` list starts sessions with. */
export function builtinToolsOf(entries: readonly string[] | undefined): string[] {
  const tools = entries === undefined ? DEFAULT_TOOLS : resolveDefaultToolEntries(entries);
  return SETTINGS_BUILTIN_TOOLS.filter((name) => tools.includes(name));
}

/**
 * The entries that start sessions with exactly `selected` of the built-ins:
 * plain names beside another plain name, else `-name`/`+name` against pi's
 * defaults, so pi's defaults alone remove the key (undefined).
 */
export function withBuiltinTools(entries: readonly string[] | undefined, selected: readonly string[]): string[] | undefined {
  const kept = (entries ?? []).filter((entry) => !SETTINGS_BUILTIN_TOOLS.includes(isModifier(entry) ? entry.slice(1) : entry));
  const wanted = SETTINGS_BUILTIN_TOOLS.filter((name) => selected.includes(name));
  if (kept.some((entry) => !isModifier(entry))) return [...wanted, ...kept];
  const next = [...kept, ...DEFAULT_TOOLS.filter((name) => !wanted.includes(name)).map((name) => `-${name}`), ...wanted.filter((name) => !DEFAULT_TOOLS.includes(name)).map((name) => `+${name}`)];
  return next.length > 0 ? next : undefined;
}
