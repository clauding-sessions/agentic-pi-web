// The names a profile uses for an extension, in `ext:` selectors and in its
// `extensions:` list (T7.3/4). Origin: Pi Web's lib/subagents.ts
// (`extensionCandidateNames`, `extensionNameOwners`, MIT, Copyright (c) 2026
// agegr). A name is the extension file's folder or basename, or for a package
// its npm name with or without scope; never pi's shared source constants
// (`local`, `auto`). A name that more than one source can claim (`index`, a
// shared `extensions` folder, `@a/tool` beside `@b/tool`) addresses nothing.

export interface ExtensionLike {
  path: string;
  sourceInfo?: { source?: string; origin?: string };
}

/** `npm:@scope/pkg@1.2.3` → `@scope/pkg`; other sources stay as written. */
function packageName(source: string): string {
  if (!source.startsWith("npm:")) return source;
  const spec = source.slice(4);
  const at = spec.startsWith("@") ? spec.indexOf("@", 1) : spec.indexOf("@");
  return at > 0 ? spec.slice(0, at) : spec;
}

/** A package's files are one unit; top-level files each stand alone. */
function sourceKey(extension: ExtensionLike): string {
  const source = extension.sourceInfo?.source?.trim();
  return source && extension.sourceInfo?.origin === "package" ? source : extension.path;
}

/** Every spelling a profile could use for this extension, lower case. */
export function extensionNames(extension: ExtensionLike): string[] {
  const segments = extension.path.replaceAll("\\", "/").split("/");
  const names = [segments.at(-2) ?? extension.path, (segments.at(-1) ?? "").replace(/\.[^.]+$/, "")];
  if (extension.sourceInfo?.origin === "package") {
    const name = packageName((extension.sourceInfo.source ?? "").trim());
    names.push(name, name.replace(/^@[^/]+\//, ""));
  }
  return [...new Set(names.map((name) => name.toLowerCase()).filter(Boolean))];
}

/** The names that address exactly one source among `extensions`. */
export function addressableNames(extensions: readonly ExtensionLike[]): Set<string> {
  const owners = new Map<string, Set<string>>();
  for (const extension of extensions) {
    for (const name of extensionNames(extension)) owners.set(name, (owners.get(name) ?? new Set()).add(sourceKey(extension)));
  }
  return new Set([...owners].filter(([, claimed]) => claimed.size === 1).map(([name]) => name));
}

/** The extensions a profile's `extensions:` list names (case ignored). */
export function namedExtensions<T extends ExtensionLike>(extensions: readonly T[], names: readonly string[]): T[] {
  const wanted = new Set(names.map((name) => name.trim().toLowerCase()).filter(Boolean));
  const addressable = addressableNames(extensions);
  return extensions.filter((extension) => extensionNames(extension).some((name) => wanted.has(name) && addressable.has(name)));
}
