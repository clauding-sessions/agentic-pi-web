// Which models the selector offers: pi's `enabledModels` (the `--models`
// syntax: globs against `provider/id` or a bare id, exact ids, fuzzy matches,
// an optional `:thinkingLevel` suffix). RPC has no call for the scope, so this
// is pi's own resolver (pi-coding-agent 1.7.0, core/model-resolver.js,
// resolveModelScopeFromModels and its helpers, MIT), ported to typed code
// without minimatch: a glob's `*` and `?` stop at `/`, `**` does not, `[…]`
// is a character class, case is ignored, as minimatch does for these ids.
// The selector rules around it come from Pi Web's lib/model-scope.ts.

export interface PiModel {
  id: string;
  name?: string;
  provider: string;
  reasoning?: boolean;
  input?: string[];
  thinkingLevelMap?: Record<string, string | null>;
  [field: string]: unknown;
}

export interface ScopedModel {
  model: PiModel;
  thinkingLevel?: string;
}

export const THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
const isThinkingLevel = (value: string) => (THINKING_LEVELS as readonly string[]).includes(value);

/** pi-ai's getSupportedThinkingLevels. */
export function supportedThinkingLevels(model: PiModel): string[] {
  if (!model.reasoning) return ["off"];
  return THINKING_LEVELS.filter((level) => {
    const mapped = model.thinkingLevelMap?.[level];
    if (mapped === null) return false;
    if (level === "xhigh" || level === "max") return mapped !== undefined;
    return true;
  });
}

const hasGlob = (pattern: string) => pattern.includes("*") || pattern.includes("?") || pattern.includes("[");

/** Longer patterns are refused: a glob of many `**` against ids is work for nothing. */
export const MAX_PATTERN_LENGTH = 200;

/** The glob as a regular expression; null when it is too long or no valid class (`[z-a]`). */
export function globToRegExp(glob: string): RegExp | null {
  if (glob.length > MAX_PATTERN_LENGTH) return null;
  let source = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i] ?? "";
    if (c === "*") {
      if (glob[i + 1] === "*") {
        source += ".*";
        i++;
      } else source += "[^/]*";
    } else if (c === "?") source += "[^/]";
    else if (c === "[") {
      const end = glob.indexOf("]", i + 2);
      if (end === -1) source += "\\[";
      else {
        const body = glob.slice(i + 1, end).replace(/\\/g, "\\\\");
        source += `[${body.startsWith("!") ? `^${body.slice(1)}` : body}]`;
        i = end;
      }
    } else source += c.replace(/[.+^${}()|\\\]]/g, "\\$&");
  }
  try {
    return new RegExp(`^${source}$`, "i");
  } catch {
    return null;
  }
}

function splitThinkingSuffix(text: string): { base: string; thinkingLevel: string } | undefined {
  const colon = text.lastIndexOf(":");
  const suffix = text.slice(colon + 1);
  if (colon === -1 || !isThinkingLevel(suffix)) return undefined;
  return { base: text.slice(0, colon), thinkingLevel: suffix };
}

/** Provider ids may contain "/" themselves, so known ids are matched, longest first. */
function splitProviderPrefix(text: string, models: PiModel[]): { provider: string; modelText: string } | undefined {
  const lower = text.toLowerCase();
  let best: { provider: string; modelText: string } | undefined;
  for (const { provider } of models) {
    const prefix = provider.trim().toLowerCase();
    if (!prefix || (best && best.provider.length >= provider.length)) continue;
    const slash = lower.indexOf("/", prefix.length);
    if (slash === -1 || lower.slice(0, slash).trim() !== prefix) continue;
    const modelText = text.slice(slash + 1).trim();
    if (modelText) best = { provider, modelText };
  }
  return best;
}

type Resolution =
  | { status: "not-found" }
  | { status: "resolved"; model: PiModel; thinkingLevel?: string; warning?: string }
  | { status: "ambiguous"; candidates: PiModel[]; thinkingLevel?: string; warning?: string };

const fuzzyMatches = (text: string, models: PiModel[]) => {
  const lower = text.toLowerCase();
  return models.filter((m) => m.id.toLowerCase().includes(lower) || m.name?.toLowerCase().includes(lower));
};
const isAlias = (id: string) => id.endsWith("-latest") || !/-\d{8}$/.test(id);
/** Aliases (`claude-sonnet-4-5`) before dated versions, then the latest. */
function bestFuzzyMatch(matches: PiModel[]): PiModel | undefined {
  const aliases = matches.filter((m) => isAlias(m.id));
  return [...(aliases.length > 0 ? aliases : matches)].sort((a, b) => b.id.localeCompare(a.id))[0];
}

/** Every model counts as usable here (pi's scope resolution does the same). */
function selectReference(text: string, pool: PiModel[], fuzzy: boolean): Resolution | undefined {
  const lower = text.toLowerCase();
  const raw = pool.filter((m) => m.id.toLowerCase() === lower);
  const split = splitProviderPrefix(text, pool);
  let named: PiModel | undefined;
  if (split) {
    const providerModels = pool.filter((m) => m.provider === split.provider);
    const lowerModel = split.modelText.toLowerCase();
    named =
      providerModels.find((m) => m.id.toLowerCase() === lowerModel) ??
      raw.find((m) => m.provider === split.provider) ??
      (fuzzy ? bestFuzzyMatch(fuzzyMatches(split.modelText, providerModels)) : undefined);
  }
  const others = raw.filter((m) => m !== named);
  const candidates = named ? [named, ...others] : others;
  const [first] = candidates;
  if (!first) return undefined;
  if (named || new Set(candidates.map((m) => m.provider)).size === 1) return { status: "resolved", model: named ?? first };
  if (others.length === 1 && others[0]) return { status: "resolved", model: others[0] };
  return { status: "ambiguous", candidates };
}

function selectFuzzy(matches: PiModel[]): Resolution | undefined {
  const best = bestFuzzyMatch(matches);
  if (!best) return undefined;
  const tied = matches.filter((m) => m.id === best.id);
  return new Set(tied.map((m) => m.provider)).size === 1 ? { status: "resolved", model: best } : { status: "ambiguous", candidates: tied };
}

function resolveText(text: string, pool: PiModel[], fuzzy: boolean, suffix: "none" | "lenient"): Resolution {
  const reference = selectReference(text, pool, fuzzy) ?? (fuzzy ? selectFuzzy(fuzzyMatches(text, pool)) : undefined);
  if (reference) return reference;
  if (suffix === "none") return { status: "not-found" };
  const thinking = splitThinkingSuffix(text);
  if (thinking) {
    const inner = resolveText(thinking.base, pool, fuzzy, suffix);
    if (inner.status === "not-found") return inner;
    return { ...inner, thinkingLevel: inner.warning ? undefined : thinking.thinkingLevel };
  }
  const colon = text.lastIndexOf(":");
  if (colon === -1) return { status: "not-found" };
  const inner = resolveText(text.slice(0, colon), pool, fuzzy, suffix);
  if (inner.status === "not-found") return inner;
  return { ...inner, thinkingLevel: undefined, warning: `Invalid thinking level "${text.slice(colon + 1)}" in pattern "${text}". Using default instead.` };
}

export interface ScopeDiagnostic {
  code: "no-match" | "ambiguous" | "invalid-thinking-level";
  message: string;
  pattern: string;
}

/** pi's resolveModelScopeFromModels. */
export function resolveModelScope(patterns: string[], models: PiModel[]): { scopedModels: ScopedModel[]; diagnostics: ScopeDiagnostic[] } {
  const scopedModels: ScopedModel[] = [];
  const diagnostics: ScopeDiagnostic[] = [];
  const add = (model: PiModel, thinkingLevel?: string) => {
    if (!scopedModels.some((s) => s.model.provider === model.provider && s.model.id === model.id)) {
      scopedModels.push(thinkingLevel ? { model, thinkingLevel } : { model });
    }
  };
  const noMatch = (pattern: string) => diagnostics.push({ code: "no-match", message: `No models match pattern "${pattern}"`, pattern });
  const ambiguous = (pattern: string, candidates: PiModel[]) => {
    const providers = [...new Set(candidates.map((m) => m.provider))].sort((a, b) => a.localeCompare(b));
    diagnostics.push({
      code: "ambiguous",
      message: `Pattern "${pattern}" matches several providers: ${providers.join(", ")}. Use provider/id to choose one.`,
      pattern,
    });
  };
  for (const pattern of patterns) {
    if (pattern.length > MAX_PATTERN_LENGTH) {
      diagnostics.push({ code: "no-match", message: `Pattern longer than ${MAX_PATTERN_LENGTH} characters ignored`, pattern: pattern.slice(0, 40) });
      continue;
    }
    if (hasGlob(pattern)) {
      const thinking = splitThinkingSuffix(pattern);
      const glob = thinking?.base ?? pattern;
      // Ids such as `bracketed-model[1m]` are not globs.
      const exact = resolveText(glob, models, false, "none");
      let matches: PiModel[];
      if (exact.status === "resolved") matches = [exact.model];
      else if (exact.status === "ambiguous") {
        matches = exact.candidates;
        ambiguous(pattern, matches);
      } else {
        const re = globToRegExp(glob);
        matches = re ? models.filter((m) => re.test(`${m.provider}/${m.id}`) || re.test(m.id)) : [];
      }
      if (matches.length === 0) noMatch(pattern);
      for (const model of matches) add(model, thinking?.thinkingLevel);
      continue;
    }
    const result = resolveText(pattern, models, true, "lenient");
    if (result.status === "not-found") {
      noMatch(pattern);
      continue;
    }
    if (result.warning) diagnostics.push({ code: "invalid-thinking-level", message: result.warning, pattern });
    if (result.status === "ambiguous") ambiguous(pattern, result.candidates);
    for (const model of result.status === "resolved" ? [result.model] : result.candidates) add(model, result.thinkingLevel);
  }
  return { scopedModels, diagnostics };
}
