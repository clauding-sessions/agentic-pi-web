// The models the folder offers (pi's `enabledModels` scope, or all of them on request), their
// names and reasoning levels, the defaults new sessions start with, and why none could be read.
import { useCallback, useEffect, useRef, useState } from "react";
import { asConcreteThinkingLevel } from "@/lib/agent-session/live-state";
import { ApiError } from "@/lib/api/http";
import { readAllModels, readModels, type ModelEntry, type ModelsResponse } from "@/lib/api/models";
import { delay } from "@/lib/delay";
import type { NoticeType } from "@/lib/agent-session/notice-queue";
import type { SessionInfo } from "@/lib/types";
import { missingCwdFromBody } from "@pi2web/shared/missing-cwd";
import type { ModelSelection } from "./useModelSelection";
import type { SessionRuntime } from "./useSessionRuntime";

// Retry temporary model-list failures without requiring a page refresh.
const MODELS_RETRY_DELAYS_MS = [2_000, 5_000, 10_000];

interface Options {
  isNew: boolean;
  session: SessionInfo | null;
  newSessionCwd: string | null;
  sessionIdRef: SessionRuntime["sessionIdRef"];
  models: Pick<
    ModelSelection,
    | "displayModel" | "newSessionModelOverrideRef" | "thinkingLevelOverrideRef" | "thinkingLevelPinsRef" | "defaultThinkingLevelRef"
    | "setNewSessionModel" | "setNewSessionDefaultModel" | "setNewSessionDefaultThinkingLevel" | "setSavedDefaultThinkingLevel"
  >;
  modelsRefreshKey?: number;
  addNotice: (notice: { message: string; type?: NoticeType }) => void;
}

export function useModelCatalog({ isNew, session, newSessionCwd, sessionIdRef, models, modelsRefreshKey, addNotice }: Options) {
  const {
    displayModel, newSessionModelOverrideRef, thinkingLevelOverrideRef, thinkingLevelPinsRef, defaultThinkingLevelRef,
    setNewSessionModel, setNewSessionDefaultModel, setNewSessionDefaultThinkingLevel, setSavedDefaultThinkingLevel,
  } = models;
  const [modelNames, setModelNames] = useState<Record<string, string>>({});
  const [modelList, setModelList] = useState<ModelEntry[]>([]);
  const [modelError, setModelError] = useState<string | null>(null);
  // The session's or composer's folder, once the model list said it no longer exists (#1422).
  // Kept apart from a refused prompt's: a model list read from a removed worktree's main repo
  // succeeds, and must not clear what a refused prompt reported.
  const [modelsMissingCwd, setModelsMissingCwd] = useState<string | null>(null);
  const [modelScopeWarnings, setModelScopeWarnings] = useState<string[]>([]);
  const [isModelScopeActive, setIsModelScopeActive] = useState(false);
  // Every available model, fetched only when the selector switches to "all" or the
  // shown model is outside the scope; null until then and after each loadModels.
  const [allModelList, setAllModelList] = useState<ModelEntry[] | null>(null);
  const allModelsLoadRef = useRef<object | null>(null);
  const [modelThinkingLevels, setModelThinkingLevels] = useState<Record<string, string[]>>({});
  const [modelThinkingLevelMaps, setModelThinkingLevelMaps] = useState<Record<string, Record<string, string | null>>>({});

  const loadModels = useCallback(async (signal?: AbortSignal) => {
    const modelCwd = newSessionCwd ?? session?.cwd ?? "";
    let d: ModelsResponse;
    let cwdGone: string | null = null;
    try {
      d = await readModels(modelCwd, signal);
      signal?.throwIfAborted();
    } catch (e) {
      if (e instanceof ApiError) cwdGone = missingCwdFromBody(e.body);
      if (!signal?.aborted && !(e instanceof DOMException && e.name === "AbortError")) {
        // A moved or deleted project folder is not a model problem (#1422).
        setModelsMissingCwd(cwdGone);
        setModelError(cwdGone ? null : e instanceof Error ? e.message : String(e));
      }
      throw e;
    }
    setModelsMissingCwd(null);
    setModelNames(d.models);
    setModelError(d.modelError ?? null);
    setModelScopeWarnings(d.modelScopeWarnings ?? []);
    setIsModelScopeActive(Boolean(d.isScoped));
    // The maps below replace the ones loadAllModels merged into: load that list again.
    setAllModelList(null);
    allModelsLoadRef.current = null;
    setModelThinkingLevels(d.thinkingLevels ?? {});
    setModelThinkingLevelMaps(d.thinkingLevelMaps ?? {});
    const nextModelList = d.modelList ?? [];
    setModelList(nextModelList);
    const displayDefaultModel = d.defaultModel
      ? nextModelList.find((m) => m.id === d.defaultModel?.modelId && m.provider === d.defaultModel?.provider)
      : undefined;
    setNewSessionDefaultModel(displayDefaultModel
      ? { provider: displayDefaultModel.provider, modelId: displayDefaultModel.id }
      : null);
    thinkingLevelPinsRef.current = d.thinkingLevelPins ?? {};
    defaultThinkingLevelRef.current = asConcreteThinkingLevel(d.defaultThinkingLevel);
    setSavedDefaultThinkingLevel(asConcreteThinkingLevel(d.savedDefaultThinkingLevel));
    if (isNew && !sessionIdRef.current) {
      // A picked model this folder does not offer (one carried over from the
      // composer this one replaced, or since scoped out) goes back to automatic.
      // An empty list offers nothing to compare with (a failed load answers
      // with one): the pick stays. An active scope does not wipe out an
      // intentionally selected unscoped model.
      const picked = newSessionModelOverrideRef.current;
      const kept = picked && (nextModelList.length === 0
        || Boolean(d.isScoped)
        || nextModelList.some((m) => m.provider === picked.provider && m.id === picked.modelId));
      if (picked && !kept) {
        newSessionModelOverrideRef.current = null;
        setNewSessionModel(null);
      }
      // The first listed model is not necessarily the runtime's automatic choice.
      // An `enabledModels` pattern may pin a thinking level (`anthropic/*:high`).
      // Like pi, apply it to the model a new session starts with.
      const startModel = kept ? picked : displayDefaultModel && { provider: displayDefaultModel.provider, modelId: displayDefaultModel.id };
      const pinned = startModel && d.thinkingLevelPins?.[`${startModel.provider}/${startModel.modelId}`];
      if (thinkingLevelOverrideRef.current === null) {
        setNewSessionDefaultThinkingLevel(
          asConcreteThinkingLevel(pinned) ?? defaultThinkingLevelRef.current,
        );
      }
    }
  }, [
    defaultThinkingLevelRef, isNew, newSessionCwd, newSessionModelOverrideRef, session?.cwd, sessionIdRef, setNewSessionDefaultModel,
    setNewSessionDefaultThinkingLevel, setNewSessionModel, setSavedDefaultThinkingLevel, thinkingLevelOverrideRef, thinkingLevelPinsRef,
  ]);

  // pi's /model "all" scope: names and reasoning levels of models outside
  // `enabledModels` join the maps, so a picked unscoped model shows them too.
  const loadAllModels = useCallback(() => {
    if (allModelsLoadRef.current) return;
    const load = {};
    allModelsLoadRef.current = load;
    const modelCwd = newSessionCwd ?? session?.cwd ?? "";
    readAllModels(modelCwd)
      .then((d) => {
        if (allModelsLoadRef.current !== load) return;
        setModelNames((prev) => ({ ...d.models, ...prev }));
        setModelThinkingLevels((prev) => ({ ...d.thinkingLevels, ...prev }));
        setModelThinkingLevelMaps((prev) => ({ ...d.thinkingLevelMaps, ...prev }));
        setAllModelList(d.modelList ?? []);
      })
      .catch((e) => {
        if (allModelsLoadRef.current !== load) return;
        allModelsLoadRef.current = null;
        addNotice({ type: "error", message: e instanceof Error ? e.message : String(e) });
      });
  }, [addNotice, newSessionCwd, session?.cwd]);

  useEffect(() => {
    if (!isModelScopeActive || !displayModel || allModelList) return;
    if (modelList.some((m) => m.provider === displayModel.provider && m.id === displayModel.modelId)) return;
    loadAllModels();
  }, [allModelList, displayModel, isModelScopeActive, loadAllModels, modelList]);

  // Load the model list with bounded retries; loadModels exposes each failure.
  useEffect(() => {
    const controller = new AbortController();
    (async () => {
      for (let attempt = 0; ; attempt++) {
        try {
          await loadModels(controller.signal);
          return;
        } catch (e) {
          if (controller.signal.aborted) return;
          if (e instanceof DOMException && e.name === "AbortError") return;
          if (attempt >= MODELS_RETRY_DELAYS_MS.length) return;
          await delay(MODELS_RETRY_DELAYS_MS[attempt]);
          if (controller.signal.aborted) return;
        }
      }
    })();
    return () => controller.abort();
  }, [loadModels, modelsRefreshKey]);

  return {
    modelNames, modelList, modelError, modelsMissingCwd, modelScopeWarnings, isModelScopeActive, allModelList, modelThinkingLevels,
    modelThinkingLevelMaps, loadModels, loadAllModels,
  };
}
