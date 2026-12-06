// Settings › Models cost editing: the four costs as typed, written to the model only once all four parse.

import { useRef, useState } from "react";
import type { ModelEntry } from "@/lib/models-settings/models-json";
import { type ModelCostDraft, type ModelCostKey, modelCostToDraft, parseCompleteModelCost } from "@/lib/models-settings/config";

export function useModelCostDraft(model: ModelEntry, onChange: (m: ModelEntry) => void) {
  const [costEditing, setCostEditing] = useState(false);
  const [costDraft, setCostDraft] = useState<ModelCostDraft>(() => modelCostToDraft(model.cost));
  const costDraftRef = useRef(costDraft);
  const costTemplateRef = useRef(model.cost);
  const setCost = (key: ModelCostKey, value: string) => {
    const nextDraft = { ...costDraftRef.current, [key]: value };
    const completeCost = parseCompleteModelCost(nextDraft);
    const nextModel = { ...model };
    costDraftRef.current = nextDraft;
    setCostDraft(nextDraft);
    if (completeCost) {
      nextModel.cost = { ...(costTemplateRef.current ?? {}), ...completeCost };
      costTemplateRef.current = nextModel.cost;
    } else {
      delete nextModel.cost;
    }
    onChange(nextModel);
  };
  const toggleCostEditing = () => {
    if (costEditing) {
      setCostEditing(false);
      return;
    }
    costTemplateRef.current = model.cost;
    const nextDraft = modelCostToDraft(model.cost);
    costDraftRef.current = nextDraft;
    setCostDraft(nextDraft);
    setCostEditing(true);
  };
  return { costEditing, setCostEditing, costDraft, setCost, toggleCostEditing };
}
