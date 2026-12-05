// Settings › Models, the model switches and the defaults:
//   GET/PUT /api/models/enabled   the `enabledModels` switches (minimal edits, enabled-models.ts)
//   PUT     /api/models/default   the model / reasoning level new sessions start with (pi's Ctrl+S)
//   POST    /api/models/refresh   pi's remote catalogs, fetched now (`pi update --models`)
// pi's available models come from the control process (`get_available_models`);
// the settings are pi's files, written as pi writes them (@pi2web/pi-config).
import { z } from "zod";
import { getAvailableModels } from "@pi2web/pi-rpc";
import { ModelsJsonError, THINKING_LEVELS, customProviderIds, displayPath, providerNamesFrom, readModelsJson, resolveModelScope, updateGlobalSettings, type PiModel } from "@pi2web/pi-config";
import { readJson, readQuery, type App, type ServerContext } from "@pi2web/server";
import { clearEnabledModels, constrainProviderEntries, pruneStaleEnabledModels, setModelsEnabled, type EnabledModelsEdit, type EnabledModelsInput } from "./enabled-models.ts";
import { renameModelPatterns, renameProviderPatterns, type ProviderRename } from "./enabled-models-rename.ts";
import { buildEnabledModelsInput, buildEnabledModelsView, enabledModelsSource, modelRef, patternsOf, readFolderSettings, type FolderSettings } from "./enabled-models-view.ts";
import { refreshCatalogs } from "./model-catalog-refresh.ts";
import { checkedCwd } from "@pi2web/files";
import type { CwdChecker } from "./cwd.ts";

const Ref = z.string().min(1).max(512);
const Rename = z.object({ from: Ref, to: Ref });
const Cwd = z.string().max(4096).optional();
const EnabledEdit = z.discriminatedUnion("op", [
  z.object({ op: z.literal("models"), cwd: Cwd, enabled: z.boolean(), refs: z.array(Ref).max(10_000) }),
  z.object({ op: z.literal("provider"), cwd: Cwd, enabled: z.boolean(), provider: Ref }),
  z.object({ op: z.literal("clear"), cwd: Cwd }),
  z.object({ op: z.literal("prune"), cwd: Cwd }),
  z.object({
    op: z.literal("resync"),
    cwd: Cwd,
    renames: z.array(Rename).max(1_000),
    modelRenames: z.array(Rename).max(10_000).default([]),
    fullyEnabled: z.array(Ref).max(1_000).default([]),
  }),
]);
const DefaultEdit = z
  .object({ cwd: Cwd, provider: Ref.optional(), modelId: Ref.optional(), thinkingLevel: z.enum(THINKING_LEVELS).optional() })
  .refine((b) => (b.provider === undefined) === (b.modelId === undefined) && (b.provider !== undefined || b.thinkingLevel !== undefined));

interface Context {
  models: PiModel[];
  settings: FolderSettings;
  providerNames: Map<string, string>;
  customProviders: Set<string>;
  modelError?: string;
}

export function modelRoutes(app: App, ctx: ServerContext, cwdChecker: CwdChecker): void {
  const agentDir = ctx.config.piAgentDir;

  const load = async (cwd: string | undefined): Promise<Context> => {
    const control = await ctx.processes.control();
    const [models, settings, modelsJson] = await Promise.all([
      getAvailableModels(control.client),
      readFolderSettings(agentDir, ctx.config.home, cwd),
      readModelsJson(agentDir).then((data) => ({ data }), (error: unknown) => ({ error })),
    ]);
    const data = "data" in modelsJson ? modelsJson.data : {};
    const modelError = "error" in modelsJson ? (modelsJson.error instanceof ModelsJsonError ? modelsJson.error.message : "models.json cannot be read") : undefined;
    return { models, settings, providerNames: providerNamesFrom(data), customProviders: customProviderIds(data), ...(modelError ? { modelError } : {}) };
  };

  const view = (context: Context, input?: EnabledModelsInput) => {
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
  };

  app.get("/api/models/enabled", async (c) => {
    const cwd = await checkedCwd(cwdChecker, readQuery(c, z.object({ cwd: Cwd })).cwd);
    c.header("Cache-Control", "no-store");
    return c.json(view(await load(cwd)));
  });

  app.put("/api/models/enabled", async (c) => {
    const body = await readJson(c, EnabledEdit);
    const context = await load(await checkedCwd(cwdChecker, body.cwd));
    const source = enabledModelsSource(context.settings);
    if (source.scope === "project") return c.json({ error: "Project settings override enabledModels", reason: "project-scope" }, 409);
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
    if (!edit.ok) return c.json({ error: "At least one model must stay enabled", reason: edit.reason }, 409);
    if (edit.changed) {
      await updateGlobalSettings(agentDir, { enabledModels: edit.patterns });
      context.settings = { ...context.settings, global: { ...context.settings.global, enabledModels: edit.patterns }, effective: { ...context.settings.effective, enabledModels: edit.patterns } };
    }
    return c.json(view(context));
  });

  app.put("/api/models/default", async (c) => {
    const body = await readJson(c, DefaultEdit);
    const cwd = await checkedCwd(cwdChecker, body.cwd);
    const context = await load(cwd);
    // A project value wins over the global one pi writes: saving would change nothing here.
    const project = context.settings.project;
    const keys = [
      ...(body.provider !== undefined ? ["defaultProvider", "defaultModel"].filter((k) => project[k] !== undefined) : []),
      ...(body.thinkingLevel !== undefined && project.defaultThinkingLevel !== undefined ? ["defaultThinkingLevel"] : []),
    ];
    if (keys.length > 0 && context.settings.projectPath) {
      const settingsPath = displayPath(context.settings.projectPath);
      return c.json({ error: `${settingsPath} sets ${keys.join(", ")} for this project, so a global default would not apply here.`, reason: "project-scope", settingsPath, keys }, 409);
    }
    if (body.provider !== undefined && body.modelId !== undefined) {
      // Only a model the selector can offer takes effect: pi falls back to the scope's first model otherwise.
      const patterns = patternsOf(context.settings.effective);
      const visible = patterns && patterns.length > 0 ? resolveModelScope(patterns, context.models).scopedModels.map((s) => s.model) : context.models;
      if (!visible.some((m) => m.provider === body.provider && m.id === body.modelId)) {
        return c.json({ error: `Model not available: ${body.provider}/${body.modelId}` }, 404);
      }
    }
    await updateGlobalSettings(agentDir, {
      ...(body.provider !== undefined ? { defaultProvider: body.provider, defaultModel: body.modelId } : {}),
      ...(body.thinkingLevel !== undefined ? { defaultThinkingLevel: body.thinkingLevel } : {}),
    });
    return c.json({
      ok: true,
      ...(body.provider !== undefined ? { defaultModel: { provider: body.provider, modelId: body.modelId } } : {}),
      ...(body.thinkingLevel !== undefined ? { defaultThinkingLevel: body.thinkingLevel } : {}),
    });
  });

  app.post("/api/models/refresh", async (c) => {
    // An empty body means every provider; pi's command refreshes them all anyway.
    await readJson(c, z.object({ provider: Ref.optional() })).catch(() => ({}));
    return c.json(await refreshCatalogs(ctx));
  });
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

