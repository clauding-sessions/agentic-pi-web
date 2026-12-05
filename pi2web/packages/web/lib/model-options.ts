// The model picker's options: one row per provider and model, the filter's match, and the grouping by provider.

export interface ModelSelectorOption {
  provider: string;
  /** The provider's display name; falls back to `provider` in the group heading. */
  providerName?: string;
  modelId: string;
  name: string;
}

export interface ModelSelectorGroup {
  provider: string;
  providerName: string;
  options: ModelSelectorOption[];
}

export const MODEL_FILTER_THRESHOLD = 8;

export function filterModelOptions(options: ModelSelectorOption[], query: string): ModelSelectorOption[] {
  const normalizedQuery = query.trim().toLocaleLowerCase();
  if (!normalizedQuery) return options;

  return options.filter((option) => (
    `${option.name} ${option.providerName ?? ""} ${option.modelId} ${option.provider}/${option.modelId}`
      .toLocaleLowerCase()
      .includes(normalizedQuery)
  ));
}

/** Groups in first-appearance order; never re-sorts, so a models.json provider keeps its file's order (#783). */
export function groupModelOptions(options: ModelSelectorOption[]): ModelSelectorGroup[] {
  const groups: ModelSelectorGroup[] = [];
  for (const option of options) {
    const existing = groups.find((group) => group.provider === option.provider);
    if (existing) {
      existing.options.push(option);
      if (existing.providerName === existing.provider && option.providerName?.trim()) {
        existing.providerName = option.providerName.trim();
      }
    } else {
      groups.push({
        provider: option.provider,
        providerName: option.providerName?.trim() || option.provider,
        options: [option],
      });
    }
  }
  return groups;
}
