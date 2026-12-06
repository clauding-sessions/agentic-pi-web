// A profile's `ext:` selectors (T7.3/4): which tools of the loaded extensions
// a subagent may use. Origin: Pi Web's lib/subagents.ts
// (`selectSubagentExtensionTools`, MIT, Copyright (c) 2026 agegr), here over
// pi's tool list (`getAllTools()`, each tool with the sourceInfo of the
// extension that registered it). `ext:<name>` grants every tool of one
// extension, `ext:<name>/<tool>` one tool, `ext:*` every extension's;
// `disallowed_tools` takes the same spellings away. Names follow
// @pi2web/shared/extension-names, so a selector never grants tools of an
// unrelated extension.
import { addressableNames, extensionNames, type ExtensionLike as NamedExtension } from "@pi2web/shared/extension-names";

export interface ExtensionLike extends NamedExtension {
  tools: readonly string[];
}

interface SelectorMatch {
  name: string;
  toolName?: string;
}

/** `ext:name`, `ext:name/` and `ext:name/*` are one selector. */
function normalize(selector: string): string {
  const body = selector.slice(4).trim().replace(/\/+$/, "");
  return body.endsWith("/*") ? body.slice(0, -2) : body;
}

/** The longest addressable name a selector starts with, and the tool it names (if any). */
function resolveSelector(selector: string, addressable: Iterable<string>): SelectorMatch | undefined {
  const lower = selector.toLowerCase();
  let best: string | undefined;
  for (const name of addressable) {
    if (lower !== name && !lower.startsWith(`${name}/`)) continue;
    if (best === undefined || name.length > best.length) best = name;
  }
  if (best === undefined) return undefined;
  const toolName = lower === best ? undefined : selector.slice(best.length + 1) || undefined;
  return { name: best, ...(toolName === undefined ? {} : { toolName }) };
}

/** The tools of `extensions` that `selectors` grant and `denied` does not take away. */
export function selectExtensionTools(extensions: readonly ExtensionLike[], selectors: readonly string[], denied: readonly string[] = []): string[] {
  const normalizeAll = (values: readonly string[]) => values.filter((s) => s.toLowerCase().startsWith("ext:")).map(normalize).filter(Boolean);
  const wanted = normalizeAll(selectors);
  const refused = normalizeAll(denied);
  if (wanted.length === 0) return [];
  const addressable = addressableNames(extensions);
  const everyExtension = wanted.includes("*");
  const denyEvery = refused.includes("*");
  const resolveAll = (values: readonly string[]) => values.flatMap((s) => (s === "*" ? [] : [resolveSelector(s, addressable)].filter((m): m is SelectorMatch => m !== undefined)));
  const matches = resolveAll(wanted);
  const denials = resolveAll(refused);
  const covers = (match: SelectorMatch, tool: string) => match.toolName === undefined || match.toolName === tool;
  const selected: string[] = [];
  for (const extension of extensions) {
    const owned = new Set(extensionNames(extension).filter((name) => addressable.has(name)));
    const ownMatches = matches.filter((m) => owned.has(m.name));
    if (!everyExtension && ownMatches.length === 0) continue;
    const ownDenials = denials.filter((m) => owned.has(m.name));
    selected.push(...extension.tools.filter((tool) => (everyExtension || ownMatches.some((m) => covers(m, tool))) && !denyEvery && !ownDenials.some((m) => covers(m, tool))));
  }
  return [...new Set(selected)];
}
