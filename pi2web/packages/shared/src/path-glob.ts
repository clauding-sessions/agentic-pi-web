// Path patterns in Settings › Sandbox (T8.1/3): `*` stands for any run of
// characters within one path part and `?` for one. A pattern never matches
// across `/` and, like a shell, never matches a part that starts with a dot
// unless the pattern's part does too. Used by the server, which expands
// granted folders and frees sensitive places, and by the page, which shows
// which places a pattern frees.

/** True when `path` holds a wildcard. */
export const isGlob = (path: string): boolean => /[*?]/.test(path);

/** One path part's pattern as a regular expression. */
export function partPattern(part: string): RegExp {
  const body = part.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, "[^/]*").replace(/\?/g, "[^/]");
  return new RegExp(`^${part.startsWith(".") ? "" : "(?!\\.)"}${body}$`);
}

/** Whether the absolute `path` matches the absolute `pattern`, part by part. */
export function globMatches(pattern: string, path: string): boolean {
  const want = pattern.split("/");
  const have = path.split("/");
  return want.length === have.length && want.every((part, i) => (isGlob(part) ? partPattern(part).test(have[i] ?? "") : part === have[i]));
}

/** Why a pattern cannot be used, or undefined: no `**`, and the first part must be plain (`/*` would be every top folder). */
export function globProblem(pattern: string): string | undefined {
  if (!isGlob(pattern)) return undefined;
  if (pattern.includes("**")) return "`**` is not supported; use `*` within one folder name";
  if (isGlob(pattern.split("/")[1] ?? "")) return "the first folder of a pattern must be written out";
  return undefined;
}
