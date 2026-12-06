// Settings › Models catalog fill: the models.dev preset for a model id fills the draft's empty fields, once, with Undo.

import { useCallback, useEffect, useRef, useState } from "react";
import { findCatalogPreset } from "@/lib/api/models-config";
import { errorMessage } from "@/lib/errors";
import type { ModelEntry } from "@/lib/models-settings/models-json";
import { fillEmptyModelFields } from "@/lib/models-settings/compat";
import type { ModelCatalogState } from "@/lib/models-settings/view-state";

/** `onFilled` runs after a fill landed, for the pane to close what the fill replaced (the cost editor). */
export function useModelCatalogFill(
  providerName: string,
  model: ModelEntry,
  effectiveBaseUrl: string | undefined,
  onChange: (m: ModelEntry) => void,
  onFilled: () => void,
) {
  const [catalogState, setCatalogState] = useState<ModelCatalogState>({ phase: "idle" });
  const catalogRequestIdRef = useRef(0);
  const catalogUndoRef = useRef<ModelEntry | null>(null);

  useEffect(() => {
    catalogRequestIdRef.current += 1;
    setCatalogState({ phase: "idle" });
    catalogUndoRef.current = null;
  }, [providerName, effectiveBaseUrl, model.id]);

  const handleCatalogFill = useCallback(async () => {
    const query = model.id.trim();
    if (!query || catalogState.phase === "loading") return;
    const requestId = ++catalogRequestIdRef.current;
    setCatalogState({ phase: "loading" });
    try {
      const params = new URLSearchParams({ q: query, provider: providerName, limit: "50" });
      if (effectiveBaseUrl?.trim()) params.set("baseUrl", effectiveBaseUrl.trim());
      const { ok, status, data } = await findCatalogPreset(params);
      if (requestId !== catalogRequestIdRef.current) return;
      if (!ok || data.error || !data.recommendation) {
        setCatalogState({ phase: "error", message: data.error ?? `HTTP ${status}` });
        return;
      }
      const filled = fillEmptyModelFields(model, data.recommendation.preset);
      if (filled.appliedCount > 0) {
        catalogUndoRef.current = model;
        onChange(filled.model);
      }
      onFilled();
      setCatalogState({
        phase: "success",
        recommendation: data.recommendation,
        appliedCount: filled.appliedCount,
      });
    } catch (error) {
      if (requestId !== catalogRequestIdRef.current) return;
      setCatalogState({ phase: "error", message: errorMessage(error) });
    }
  }, [catalogState.phase, model, onChange, onFilled, effectiveBaseUrl, providerName]);

  const undoCatalogFill = () => {
    const previous = catalogUndoRef.current;
    if (!previous) return;
    catalogUndoRef.current = null;
    onChange(previous);
    setCatalogState({ phase: "idle" });
  };

  return { catalogState, catalogUndoRef, handleCatalogFill, undoCatalogFill };
}
