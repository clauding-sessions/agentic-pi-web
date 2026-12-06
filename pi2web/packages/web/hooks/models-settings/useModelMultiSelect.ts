// Settings › Models: picking a custom provider's models for bulk deletion (Shift extends, Escape leaves), and moving a
// model row by native drag and drop within its provider.

import { type ButtonHTMLAttributes, type DragEvent, useCallback, useEffect, useRef, useState, type Dispatch, type RefObject, type SetStateAction } from "react";
import type { ModelsJson } from "@/lib/models-settings/models-json";
import { extendModelSelection, modelDropIndex, removeModelEntries, toggleModelSelection } from "@/lib/models-settings/config";
import type { Selection } from "@/lib/models-settings/view-state";

export interface ModelMultiSelectInput {
  config: ModelsJson;
  setConfig: Dispatch<SetStateAction<ModelsJson>>;
  selection: Selection | null;
  setSelection: Dispatch<SetStateAction<Selection | null>>;
  saving: boolean;
  loadError: string | null;
  setSavedOk: Dispatch<SetStateAction<boolean>>;
  setSaveError: Dispatch<SetStateAction<string | null>>;
  savedModelIdsRef: RefObject<Map<string, (string | null)[]>>;
  moveModel: (providerName: string, from: number, to: number) => void;
}

export function useModelMultiSelect({
  config,
  setConfig,
  selection,
  setSelection,
  saving,
  loadError,
  setSavedOk,
  setSaveError,
  savedModelIdsRef,
  moveModel,
}: ModelMultiSelectInput) {
  /** The model row being dragged, and the row its drop line is on. */
  const draggedModelRef = useRef<{ providerName: string; index: number } | null>(null);
  const [modelDrop, setModelDrop] = useState<{ providerName: string; index: number; after: boolean } | null>(null);
  /**
   * Models picked for bulk deletion, scoped to one provider's footer. Entering
   * closes a model detail; switching to another row leaves the mode.
   */
  const [modelSelection, setModelSelection] = useState<{ providerName: string; indices: Set<number> } | null>(null);
  const selectionAnchorRef = useRef<number | null>(null);
  /** Receives the focus a removed Select button cannot keep, so Escape still reaches the panel. */
  const selectAllModelsRef = useRef<HTMLButtonElement | null>(null);
  const selectingProviderRef = useRef<string | null>(null);

  // A provider switch, or any other row opening its detail, leaves selection mode.
  useEffect(() => {
    if (!modelSelection) return;
    if (selection?.type === "provider" && selection.name === modelSelection.providerName) return;
    setModelSelection(null);
    selectionAnchorRef.current = null;
    draggedModelRef.current = null;
    setModelDrop(null);
  }, [modelSelection, selection]);

  // Entering replaces the Select button that had focus with the selection footer.
  useEffect(() => {
    const providerName = modelSelection?.providerName ?? null;
    if (providerName && providerName !== selectingProviderRef.current) {
      // A row click keeps focus on that row; only a removed Select button needs a new target.
      const active = document.activeElement;
      if (!active || active === document.body || !active.isConnected) {
        selectAllModelsRef.current?.focus({ preventScroll: true });
      }
    }
    selectingProviderRef.current = providerName;
  }, [modelSelection]);

  /**
   * Native drag and drop of a model row within its provider, as the right
   * panel's tabs do: desktop only (iOS never starts it from a touch), with the
   * browser's own edge scrolling.
   */
  const modelDragProps = (providerName: string, index: number, modelId: string): ButtonHTMLAttributes<HTMLButtonElement> => {
    // Rows toggle instead of moving while the provider's models are being picked.
    if (modelSelection) return {};
    const target = (event: DragEvent<HTMLButtonElement>) => {
      const dragged = draggedModelRef.current;
      if (dragged?.providerName !== providerName) return null;
      const rect = event.currentTarget.getBoundingClientRect();
      const after = event.clientY >= rect.top + rect.height / 2;
      return { from: dragged.index, to: modelDropIndex(dragged.index, index, after), after };
    };
    const endDrag = () => {
      draggedModelRef.current = null;
      setModelDrop(null);
    };
    return {
      draggable: !saving && !loadError,
      onDragStart: (event) => {
        draggedModelRef.current = { providerName, index };
        event.dataTransfer.effectAllowed = "move";
        event.dataTransfer.setData("text/plain", modelId);
      },
      onDragOver: (event) => {
        const drop = target(event);
        if (!drop) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "move";
        // No line where the drop would leave the order as it is.
        const next = drop.to === drop.from ? null : { providerName, index, after: drop.after };
        setModelDrop((prev) => prev?.providerName === next?.providerName && prev?.index === next?.index && prev?.after === next?.after ? prev : next);
      },
      onDragLeave: (event) => {
        if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
        setModelDrop((prev) => prev?.providerName === providerName && prev.index === index ? null : prev);
      },
      onDrop: (event) => {
        const drop = target(event);
        if (!drop) return;
        event.preventDefault();
        moveModel(providerName, drop.from, drop.to);
        endDrag();
      },
      onDragEnd: endDrag,
    };
  };

  const startModelSelection = useCallback((providerName: string, indices: Iterable<number> = [], anchor: number | null = null) => {
    // Entering closes the model detail and leaves no drag state behind.
    setSelection({ type: "provider", name: providerName });
    setModelSelection({ providerName, indices: new Set(indices) });
    selectionAnchorRef.current = anchor;
    draggedModelRef.current = null;
    setModelDrop(null);
  }, [setSelection]);

  const exitModelSelection = useCallback(() => {
    setModelSelection(null);
    selectionAnchorRef.current = null;
    draggedModelRef.current = null;
    setModelDrop(null);
  }, []);

  const toggleSelectedModel = (providerName: string, index: number, shiftKey: boolean) => {
    if (!modelSelection || modelSelection.providerName !== providerName) return;
    const anchor = selectionAnchorRef.current;
    if (shiftKey && anchor !== null) {
      setModelSelection({ providerName, indices: extendModelSelection(modelSelection.indices, anchor, index) });
      return;
    }
    selectionAnchorRef.current = index;
    setModelSelection({ providerName, indices: toggleModelSelection(modelSelection.indices, index) });
  };

  const selectAllModels = (providerName: string) => {
    const count = config.providers?.[providerName]?.models?.length ?? 0;
    setModelSelection({ providerName, indices: new Set(Array.from({ length: count }, (_, index) => index)) });
    selectionAnchorRef.current = null;
  };

  const clearModelSelection = () => {
    setModelSelection((current) => current ? { ...current, indices: new Set() } : current);
    selectionAnchorRef.current = null;
  };

  const deleteSelectedModels = useCallback((providerName: string) => {
    if (saving || loadError || !modelSelection || modelSelection.providerName !== providerName) return;
    const next = removeModelEntries(config, savedModelIdsRef.current, providerName, [...modelSelection.indices]);
    if (!next) return;
    setConfig(next);
    setModelSelection({ providerName, indices: new Set() });
    selectionAnchorRef.current = null;
    setSavedOk(false);
    setSaveError(null);
    // The Delete button may have just disabled itself; keep focus inside the panel for Escape.
    selectAllModelsRef.current?.focus({ preventScroll: true });
  }, [config, loadError, modelSelection, saving, savedModelIdsRef, setConfig, setSaveError, setSavedOk]);

  return {
    modelSelection,
    modelDrop,
    selectAllModelsRef,
    modelDragProps,
    startModelSelection,
    exitModelSelection,
    toggleSelectedModel,
    selectAllModels,
    clearModelSelection,
    deleteSelectedModels,
  };
}
