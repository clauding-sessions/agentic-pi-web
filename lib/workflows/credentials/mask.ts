// [agentic-fork] Masking before anything is persisted (12-security-ops.md §3): credential values
// used by an execution and sensitive request headers become "***".

export const MASK = "***";

export const SENSITIVE_HEADERS: readonly string[] = ["authorization", "cookie", "set-cookie", "x-api-key", "proxy-authorization"];

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Replaces every occurrence of the given secrets in strings, deeply; returns a copy. */
export function maskSecrets<T>(value: T, secrets: Iterable<string>): T {
  const list = [...new Set([...secrets].filter((secret) => secret.length >= 6))].sort((left, right) => right.length - left.length);
  if (list.length === 0) return value;
  const pattern = new RegExp(list.map(escapeRegExp).join("|"), "g");
  const walk = (input: unknown, depth: number): unknown => {
    if (typeof input === "string") return input.replace(pattern, MASK);
    if (depth > 64 || input === null || typeof input !== "object") return input;
    if (Array.isArray(input)) return input.map((entry) => walk(entry, depth + 1));
    const output: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(input)) output[key] = walk(entry, depth + 1);
    return output;
  };
  return walk(value, 0) as T;
}

/** Masks the values of sensitive headers (names case-insensitive) plus `extra` ones. */
export function maskHeaders(headers: Record<string, string>, extra: readonly string[] = []): Record<string, string> {
  const names = new Set([...SENSITIVE_HEADERS, ...extra.map((name) => name.toLowerCase())]);
  return Object.fromEntries(Object.entries(headers).map(([name, value]) => [name, names.has(name.toLowerCase()) ? MASK : value]));
}
