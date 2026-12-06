// What the controls row under the composer shows: the model choices, the reasoning level and the
// tool preset as labelled, and the line a finished compaction leaves above the draft.
import type { CompactResultInfo, ThinkingLevelOption } from "@/lib/agent-session/agent-session-types";
import type { Translate } from "@/lib/i18n/types";
import type { ModelSelectorOption } from "@/lib/models-settings/model-options";
import { formatCompactCount } from "@/lib/sessions/session-stats-format";
import type { ToolPreset } from "@/lib/tools/tool-presets";

/** A model as the session lists it; `input` names the modalities it accepts, when known. */
export interface ComposerModel {
  id: string;
  name: string;
  provider: string;
  providerName?: string;
  input?: string[];
}

export const THINKING_LEVELS = ["auto", "off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
export const THINKING_LEVEL_DESC_KEYS: Record<typeof THINKING_LEVELS[number], string> = {
  auto: "chat.thinkingUseDefault", off: "chat.thinkingOff", minimal: "chat.thinkingMinimal", low: "chat.thinkingLow",
  medium: "chat.thinkingMedium", high: "chat.thinkingHigh", xhigh: "chat.thinkingXhigh", max: "chat.thinkingMax",
};

// "configured" sends no override, so the session follows settings.json defaultTools.
export const TOOL_PRESETS = ["configured", "chat-only", "read-only", "default", "full"] as const;
type ToolPresetLabel = typeof TOOL_PRESETS[number];
export const TOOL_PRESET_MAP: Record<ToolPresetLabel, ToolPreset> = {
  configured: "configured",
  "chat-only": "none",
  "read-only": "read-only",
  default: "default",
  full: "full",
};

// Build model options: prefer modelList (has provider info), fallback to modelNames
export function modelSelectorOptions(
  modelList: ComposerModel[] | undefined,
  modelNames: Record<string, string> | undefined,
  model: { provider: string; modelId: string } | null | undefined,
): ModelSelectorOption[] {
  if (modelList && modelList.length > 0) {
    return modelList.map((m) => ({ provider: m.provider, providerName: m.providerName, modelId: m.id, name: m.name }));
  }
  return Object.entries(modelNames ?? {}).map(([modelId, name]) => ({
    provider: model?.provider ?? "unknown",
    modelId,
    name,
  }));
}

/** The reasoning button's label: the level as the model calls it, or "auto". */
export function thinkingLevelLabel(
  thinkingLevel: ThinkingLevelOption | undefined,
  thinkingLevelMap: Record<string, string | null> | null | undefined,
): string {
  const lvl = thinkingLevel && thinkingLevel !== "auto" ? thinkingLevel : "auto";
  if (lvl === "auto" || !thinkingLevelMap) return lvl;
  return thinkingLevelMap[lvl] ?? lvl;
}

/** The tool preset's name as the menu lists it; the empty preset reads "Chat only". */
export function toolPresetLabel(toolPreset: ToolPreset | undefined, t: Translate): string {
  const rawToolPresetLabel = Object.entries(TOOL_PRESET_MAP).find(([, v]) => v === (toolPreset ?? "configured"))?.[0] ?? "configured";
  return rawToolPresetLabel === "chat-only" ? t("chat.chatOnly") : rawToolPresetLabel;
}

export function toolPresetDescription(lvl: ToolPresetLabel, t: Translate): string {
  if (lvl === "configured") return t("chat.configuredTools");
  if (lvl === "chat-only") return t("chat.chatOnly");
  if (lvl === "read-only") return t("chat.readOnlyTools", { count: 4 });
  if (lvl === "default") return t("chat.builtInTools", { count: 4 });
  return t("chat.allBuiltInTools");
}

export function compactResultText(compactResult: CompactResultInfo, t: Translate): string {
  const compactSavedTokens = Math.max(0, compactResult.tokensBefore - compactResult.estimatedTokensAfter);
  return `${compactResult.reason && compactResult.reason !== "manual" ? `${compactResult.reason[0].toUpperCase()}${compactResult.reason.slice(1)} ` : t("chat.compacted")} ${formatCompactCount(compactResult.tokensBefore)} -> ${formatCompactCount(compactResult.estimatedTokensAfter)} tokens (${t("chat.tokensSaved", { saved: formatCompactCount(compactSavedTokens) })})`;
}
