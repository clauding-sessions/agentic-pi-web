// The pattern resolver and the settings files around the pure `enabledModels`
// editor (enabled-models.ts): which models each stored pattern covers, which
// glob covers exactly one provider, which settings file decides for a folder,
// and the panel's view (Pi Web's lib/enabled-models-runtime.ts). Patterns are
// resolved with pi's own rules (`@pi2web/pi-config` model-scope), one by one,
// so an edit can touch only the pattern responsible for a model.
import {
  TrustStore,
  displayPath,
  globalSettingsPath,
  mergeSettings,
  projectSettingsPath,
  readSettingsLenient,
  resolveModelScope,
  type PiModel,
  type Settings,
} from "@pi2web/pi-config";
import type { EnabledModelsModelView, EnabledModelsProviderView, EnabledModelsView } from "@pi2web/shared/enabled-models-view";
import { computeEnabledModelsState, type EnabledModelsInput, type PatternResolution } from "./enabled-models.ts";

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

export function modelRef(model: { provider: string; id: string }): string {
  return `${model.provider}/${model.id}`;
}

/** Each stored pattern on its own, in order. A pattern that resolves to nothing is kept as stale. */
export function resolvePatternMatches(patterns: readonly string[], models: readonly PiModel[]): PatternResolution[] {
  return patterns.map((pattern) => {
    const { scopedModels } = resolveModelScope([pattern], [...models]);
    const pin = scopedModels.find((s) => s.thinkingLevel)?.thinkingLevel;
    return { pattern, matched: scopedModels.map((s) => modelRef(s.model)), ...(pin ? { pin } : {}) };
  });
}

/**
 * Per provider, the shortest glob that resolves to exactly its models.
 * `provider/*` misses ids with a slash (`*` stops at `/`), so each candidate
 * is checked against the catalog, and a provider none covers is written out.
 */
export function resolveProviderGlobs(models: readonly PiModel[]): Record<string, string> {
  const refsByProvider = new Map<string, Set<string>>();
  for (const model of models) {
    const refs = refsByProvider.get(model.provider) ?? new Set<string>();
    refs.add(modelRef(model));
    refsByProvider.set(model.provider, refs);
  }
  const globs: Record<string, string> = {};
  for (const [provider, refs] of refsByProvider) {
    for (const resolution of resolvePatternMatches([`${provider}/*`, `${provider}/**`], models)) {
      if (resolution.matched.length === refs.size && resolution.matched.every((ref) => refs.has(ref))) {
        globs[provider] = resolution.pattern;
        break;
      }
    }
  }
  return globs;
}

export function buildEnabledModelsInput(
  patterns: string[] | undefined,
  models: readonly PiModel[],
  options: { withProviderGlobs?: boolean } = {},
): EnabledModelsInput {
  return {
    patterns,
    availableRefs: models.map(modelRef),
    resolutions: resolvePatternMatches(patterns ?? [], models),
    // Only an edit needs them; the view never writes a pattern.
    ...(options.withProviderGlobs ? { providerGlobs: resolveProviderGlobs(models) } : {}),
  };
}

/** The settings that decide for a folder: global, and the project's when pi trusts the folder. */
export interface FolderSettings {
  global: Settings;
  /** Only a trusted folder's project settings apply, as in pi. */
  project: Settings;
  effective: Settings;
  globalPath: string;
  projectPath: string | undefined;
}

export async function readFolderSettings(agentDir: string, home: string, cwd: string | undefined): Promise<FolderSettings> {
  const global = await readSettingsLenient(globalSettingsPath(agentDir));
  let project: Settings = {};
  if (cwd) {
    // An unreadable trust.json trusts nothing, as pi does.
    const trusted = await new TrustStore(agentDir).status(cwd, home).then((s) => s.trusted, () => false);
    if (trusted) project = await readSettingsLenient(projectSettingsPath(cwd));
  }
  return { global, project, effective: mergeSettings(global, project), globalPath: globalSettingsPath(agentDir), projectPath: cwd ? projectSettingsPath(cwd) : undefined };
}

export function patternsOf(settings: Settings): string[] | undefined {
  const value = settings.enabledModels;
  return Array.isArray(value) ? value.filter((p): p is string => typeof p === "string") : undefined;
}

/** The effective `enabledModels` and the file it comes from; a project value makes every toggle a no-op. */
export function enabledModelsSource(settings: FolderSettings): { patterns: string[] | undefined; scope: "global" | "project"; path: string } {
  const scope = patternsOf(settings.project) === undefined ? "global" : "project";
  return {
    patterns: patternsOf(settings.effective),
    scope,
    path: displayPath(scope === "project" && settings.projectPath ? settings.projectPath : settings.globalPath),
  };
}

export interface ViewOptions {
  input: EnabledModelsInput;
  models: readonly PiModel[];
  providerNames: ReadonlyMap<string, string>;
  customProviders: ReadonlySet<string>;
  scope: "global" | "project";
  settingsPath: string;
  modelError?: string;
}

export function buildEnabledModelsView({ input, models, providerNames, customProviders, scope, settingsPath, modelError }: ViewOptions): EnabledModelsView {
  const state = computeEnabledModelsState(input);
  const enabled = new Set(state.enabled);
  const byProvider = new Map<string, EnabledModelsModelView[]>();
  for (const model of models) {
    const ref = modelRef(model);
    const pin = state.pins[ref];
    const contextWindow = typeof model.contextWindow === "number" ? model.contextWindow : undefined;
    const entry: EnabledModelsModelView = {
      id: model.id,
      name: model.name || model.id,
      ref,
      enabled: enabled.has(ref),
      ...(contextWindow === undefined ? {} : { contextWindow }),
      ...(pin ? { thinkingPin: pin } : {}),
    };
    byProvider.set(model.provider, [...(byProvider.get(model.provider) ?? []), entry]);
  }
  const providers: EnabledModelsProviderView[] = [...byProvider.entries()].map(([id, entries]) => {
    entries.sort((a, b) => collator.compare(a.name, b.name) || collator.compare(a.id, b.id));
    return {
      id,
      name: providerNames.get(id) ?? id,
      kind: customProviders.has(id) ? "custom" : "builtin",
      enabledCount: entries.filter((e) => e.enabled).length,
      models: entries,
    };
  });
  providers.sort((a, b) => collator.compare(a.name, b.name) || collator.compare(a.id, b.id));
  return {
    allEnabled: state.allEnabled,
    patterns: input.patterns ?? null,
    stalePatterns: state.stalePatterns,
    enabledTotal: state.enabled.length,
    availableTotal: input.availableRefs.length,
    providers,
    scope,
    settingsPath,
    editable: scope === "global",
    ...(modelError ? { modelError } : {}),
  };
}
