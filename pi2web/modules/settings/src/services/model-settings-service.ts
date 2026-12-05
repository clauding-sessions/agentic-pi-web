// Settings › Models, the model switches and the defaults: the
// `enabledModels` switches (minimal edits, enabled-models.ts), the model and
// reasoning level new sessions start with (pi's Ctrl+S), pi's remote
// catalogs fetched now. pi's available models come from the control process
// (`get_available_models`); the settings are pi's files, written as pi
// writes them (@pi2web/pi-config).
import { getAvailableModels } from "@pi2web/pi-rpc";
import { ModelsJsonError, customProviderIds, displayPath, providerNamesFrom, readModelsJson, resolveModelScope, updateGlobalSettings, type PiModel } from "@pi2web/pi-config";
import { ServiceError, type ServerContext } from "@pi2web/server";
import type { DefaultEditBody, EnabledEditBody } from "../models/schemas.ts";
import { clearEnabledModels, constrainProviderEntries, pruneStaleEnabledModels, setModelsEnabled, type EnabledModelsEdit, type EnabledModelsInput } from "./enabled-models.ts";
import { renameModelPatterns, renameProviderPatterns, type ProviderRename } from "./enabled-models-rename.ts";
import { buildEnabledModelsInput, buildEnabledModelsView, enabledModelsSource, modelRef, patternsOf, readFolderSettings, type FolderSettings } from "./enabled-models-view.ts";
import { refreshCatalogs } from "./model-catalog-refresh.ts";

interface Context {
  models: PiModel[];
  settings: FolderSettings;
  providerNames: Map<string, string>;
  customProviders: Set<string>;
  modelError?: string;
}

export class ModelSettingsService {
  readonly #ctx: ServerContext;

  constructor(ctx: ServerContext) {
    this.#ctx = ctx;
  }

  /** The switches as the page shows them, for a folder (whose project settings may override them). */
  async enabled(cwd: string | undefined) {
    return this.#view(await this.#load(cwd));
  }

  /** One edit of the global `enabledModels`; refused while the folder's project settings override them, or when no model would stay on. */
  async editEnabled(cwd: string | undefined, body: EnabledEditBody) {
    const context = await this.#load(cwd);
    const source = enabledModelsSource(context.settings);
    if (source.scope === "project") throw new ServiceError("conflict", "Project settings override enabledModels", { reason: "project-scope" });
    const input = buildEnabledModelsInput(source.patterns, context.models, { withProviderGlobs: true });
    let edit: EnabledModelsEdit;
    if (body.op === "clear") edit = clearEnabledModels(input);
    else if (body.op === "prune") edit = pruneStaleEnabledModels(input);
    else if (body.op === "resync") edit = resync(context.models, input, body);
    else {
      // A provider is resolved here, so a provider switched on stays on for models the page has not seen.
      const refs = body.op === "provider" ? context.models.filter((m) => m.provider === body.provider).map(modelRef) : body.refs;
      edit = setModelsEnabled(input, refs, body.enabled);
    }
    if (!edit.ok) throw new ServiceError("conflict", "At least one model must stay enabled", { reason: edit.reason });
    if (edit.changed) {
      await updateGlobalSettings(this.#ctx.config.piAgentDir, { enabledModels: edit.patterns });
      context.settings = { ...context.settings, global: { ...context.settings.global, enabledModels: edit.patterns }, effective: { ...context.settings.effective, enabledModels: edit.patterns } };
    }
    return this.#view(context);
  }

  /** The global default model and/or reasoning level; a project value that would win over it is refused, as is a model the selector cannot offer. */
  async setDefault(cwd: string | undefined, body: DefaultEditBody) {
    const context = await this.#load(cwd);
    const project = context.settings.project;
    const keys = [
      ...(body.provider !== undefined ? ["defaultProvider", "defaultModel"].filter((k) => project[k] !== undefined) : []),
      ...(body.thinkingLevel !== undefined && project.defaultThinkingLevel !== undefined ? ["defaultThinkingLevel"] : []),
    ];
    if (keys.length > 0 && context.settings.projectPath) {
      const settingsPath = displayPath(context.settings.projectPath);
      throw new ServiceError("conflict", `${settingsPath} sets ${keys.join(", ")} for this project, so a global default would not apply here.`, { reason: "project-scope", settingsPath, keys });
    }
    if (body.provider !== undefined && body.modelId !== undefined) {
      // Only a model the selector can offer takes effect: pi falls back to the scope's first model otherwise.
      const patterns = patternsOf(context.settings.effective);
      const visible = patterns && patterns.length > 0 ? resolveModelScope(patterns, context.models).scopedModels.map((s) => s.model) : context.models;
      if (!visible.some((m) => m.provider === body.provider && m.id === body.modelId)) {
        throw new ServiceError("not_found", `Model not available: ${body.provider}/${body.modelId}`);
      }
    }
    await updateGlobalSettings(this.#ctx.config.piAgentDir, {
      ...(body.provider !== undefined ? { defaultProvider: body.provider, defaultModel: body.modelId } : {}),
      ...(body.thinkingLevel !== undefined ? { defaultThinkingLevel: body.thinkingLevel } : {}),
    });
    return {
      ok: true,
      ...(body.provider !== undefined ? { defaultModel: { provider: body.provider, modelId: body.modelId } } : {}),
      ...(body.thinkingLevel !== undefined ? { defaultThinkingLevel: body.thinkingLevel } : {}),
    };
  }

  /** pi's remote catalogs, fetched now (`pi update --models`). */
  refresh() {
    return refreshCatalogs(this.#ctx);
  }

  async #load(cwd: string | undefined): Promise<Context> {
    const { processes, config } = this.#ctx;
    const control = await processes.control();
    const [models, settings, modelsJson] = await Promise.all([
      getAvailableModels(control.client),
      readFolderSettings(config.piAgentDir, config.home, cwd),
      readModelsJson(config.piAgentDir).then((data) => ({ data }), (error: unknown) => ({ error })),
    ]);
    const data = "data" in modelsJson ? modelsJson.data : {};
    const modelError = "error" in modelsJson ? (modelsJson.error instanceof ModelsJsonError ? modelsJson.error.message : "models.json cannot be read") : undefined;
    return { models, settings, providerNames: providerNamesFrom(data), customProviders: customProviderIds(data), ...(modelError ? { modelError } : {}) };
  }

  #view(context: Context, input?: EnabledModelsInput) {
    const source = enabledModelsSource(context.settings);
    return buildEnabledModelsView({
      input: input ?? buildEnabledModelsInput(source.patterns, context.models),
      models: context.models,
      providerNames: context.providerNames,
      customProviders: context.customProviders,
      scope: source.scope,
      settingsPath: source.path,
      ...(context.modelError ? { modelError: context.modelError } : {}),
    });
  }
}

/**
 * Repairs the stored patterns after models.json changed under the panel:
 * renames carried over, entries cut back to the provider their prefix names,
 * and providers that were fully enabled before the save kept fully enabled.
 */
function resync(models: PiModel[], input: EnabledModelsInput, body: { renames: ProviderRename[]; modelRenames: ProviderRename[]; fullyEnabled: string[] }): EnabledModelsEdit {
  const original = input.patterns;
  // Model references first: they still carry the old provider id.
  const renamed = renameProviderPatterns(renameModelPatterns(original, body.modelRenames), body.renames);
  let current = renamed === original ? input : buildEnabledModelsInput(renamed, models, { withProviderGlobs: true });
  const constrained = constrainProviderEntries(current);
  if (constrained.ok && constrained.changed) current = buildEnabledModelsInput(constrained.patterns, models, { withProviderGlobs: true });
  const refs = body.fullyEnabled
    .map((id) => body.renames.find((r) => r.from === id)?.to ?? id)
    .flatMap((id) => models.filter((m) => m.provider === id).map(modelRef));
  const edit = setModelsEnabled(current, refs, true);
  if (!edit.ok) return edit;
  const same = edit.patterns === undefined || original === undefined ? edit.patterns === original : edit.patterns.length === original.length && edit.patterns.every((p, i) => p === original[i]);
  return { ok: true, patterns: edit.patterns, changed: !same };
}

