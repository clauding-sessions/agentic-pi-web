// Provider and model renames carried into `enabledModels` after a models.json
// save (Pi Web's lib/enabled-models.ts, split for the line budget).
import { THINKING_LEVELS } from "@pi2web/pi-config";

const isThinkingLevel = (value: string) => (THINKING_LEVELS as readonly string[]).includes(value);

export interface ProviderRename {
  from: string;
  to: string;
}

/**
 * Point renamed models' entries at their new reference.
 *
 * A model renamed in the panel is a known fact, not the kind of mismatch worth
 * preserving: leaving `stepfun/ddd` behind after it became `stepfun/ddd1` loses
 * the selection, and when it was the only entry the whole scope resolves to
 * nothing — which pi reads as "no scope", silently enabling every model.
 *
 * Applied before the provider rewrite, so `from` is the reference as the
 * settings file still spells it and `to` is where it ends up.
 */
export function renameModelPatterns(
  patterns: string[] | undefined,
  renames: readonly ProviderRename[],
): string[] | undefined {
  if (!patterns) return patterns;
  const applicable = renames.filter((rename) => rename.from && rename.to && rename.from !== rename.to);
  if (applicable.length === 0) return patterns;
  return patterns.map((pattern) => {
    for (const { from, to } of applicable) {
      if (pattern === from) return to;
      // Model ids may contain colons, so only a known level is a pin suffix.
      if (!pattern.startsWith(`${from}:`)) continue;
      const suffix = pattern.slice(from.length + 1);
      // A reasoning-level suffix `formatEntry()` may have appended carries over.
      if (isThinkingLevel(suffix)) return `${to}:${suffix}`;
    }
    return pattern;
  });
}

/**
 * Point a renamed provider's entries at its new id.
 *
 * A pure prefix rewrite, so a `:thinkingLevel` suffix and the entry order both
 * survive. The result is only the *intent*: the same glob can mean something
 * else under the new id, so it must be resolved again and passed through
 * `constrainProviderEntries()` before it is stored.
 */
export function renameProviderPatterns(
  patterns: string[] | undefined,
  renames: readonly ProviderRename[],
): string[] | undefined {
  if (!patterns) return patterns;
  const applicable = renames.filter((rename) => rename.from && rename.to && rename.from !== rename.to);
  if (applicable.length === 0) return patterns;
  return patterns.map((pattern) => {
    const rename = applicable.find((candidate) => pattern.startsWith(`${candidate.from}/`));
    return rename ? `${rename.to}${pattern.slice(rename.from.length)}` : pattern;
  });
}

