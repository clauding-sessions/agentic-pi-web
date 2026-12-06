// The reasoning level in the controls row: the button names the level as the model calls it, its
// menu lists the levels the model offers, each with a star to save it as the default.
import { SelectorRow } from "@/components/SelectorRow";
import type { ComposerControls } from "@/hooks/chat-input/useComposerControls";
import { useI18n } from "@/hooks/useI18n";
import type { ConcreteThinkingLevel, ThinkingLevelOption } from "@/lib/agent-session/agent-session-types";
import { THINKING_LEVEL_DESC_KEYS, THINKING_LEVELS, thinkingLevelLabel } from "@/lib/chat-input/controls";

export interface ThinkingControlProps {
  thinkingLevel?: ThinkingLevelOption;
  /** New session has not committed a thinking level; the button still shows the resolved default. */
  isAutoThinkingSelection?: boolean;
  onThinkingLevelChange?: (level: ThinkingLevelOption) => void;
  availableThinkingLevels?: string[] | null;
  thinkingLevelMap?: Record<string, string | null> | null;
  /** `defaultThinkingLevel` saved in settings, starred in the reasoning menu. */
  savedDefaultThinkingLevel?: string | null;
  /** Saves a reasoning level as the default for new sessions and selects it here. */
  onSetDefaultThinkingLevel?: (level: ConcreteThinkingLevel) => void;
}

interface Props {
  settings: ThinkingControlProps;
  controls: ComposerControls;
  isStreaming: boolean;
  isMobile: boolean;
  controlSize: number;
}

export function ThinkingLevelMenu({ settings, controls, isStreaming, isMobile, controlSize }: Props) {
  const { t } = useI18n();
  const { thinkingLevel, isAutoThinkingSelection = false, onThinkingLevelChange, availableThinkingLevels, thinkingLevelMap, savedDefaultThinkingLevel, onSetDefaultThinkingLevel } = settings;
  const { thinkingDropdownOpen, setThinkingDropdownOpen, controlsMenuOpen } = controls;
  if (!onThinkingLevelChange) return null;
  const resolvedThinkingLevel = thinkingLevel && thinkingLevel !== "auto" ? thinkingLevel : null;
  const thinkingDisplayLabel = thinkingLevelLabel(thinkingLevel, thinkingLevelMap);
  return (
    <div ref={controls.thinkingDropdownRef} style={{ position: "relative" }}>
      <button
        onClick={() => setThinkingDropdownOpen((v) => !v)}
        title={isStreaming
          ? t("chat.currentReasoning", { level: thinkingDisplayLabel })
          : t("chat.changeReasoning", { level: thinkingDisplayLabel })}
        aria-label={t("chat.changeReasoningLabel")}
        style={{
          display: "flex", alignItems: "center", justifyContent: "center", gap: 5,
          padding: isMobile ? "0 10px" : "8px 12px",
          width: isMobile ? "auto" : undefined,
          height: controlSize,
          background: thinkingDropdownOpen ? "var(--bg-hover)" : "none",
          border: "none",
          borderRadius: 9,
          color: "var(--text-muted)",
          cursor: "pointer",
          fontSize: 12,
          transition: "background 0.12s, color 0.12s",
        }}
        onMouseEnter={(e) => {
          e.currentTarget.style.background = "var(--bg-hover)";
          e.currentTarget.style.color = "var(--text)";
        }}
        onMouseLeave={(e) => {
          e.currentTarget.style.background = thinkingDropdownOpen ? "var(--bg-hover)" : "none";
          e.currentTarget.style.color = "var(--text-muted)";
        }}
      >
        <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <path d="M9.5 2A5.5 5.5 0 0 0 4 7.5c0 1.7.78 3.21 2 4.21V14a1 1 0 0 0 1 1h5a1 1 0 0 0 1-1v-2.29c1.22-1 2-2.51 2-4.21A5.5 5.5 0 0 0 9.5 2z" />
          <line x1="7" y1="18" x2="12" y2="18" />
          <line x1="8" y1="21" x2="11" y2="21" />
        </svg>
        {(!isMobile || controlsMenuOpen) && <span style={{ whiteSpace: "nowrap" }}>{thinkingDisplayLabel}</span>}
      </button>
      {thinkingDropdownOpen && (
        <div style={{
          position: "absolute", bottom: "calc(100% + 6px)",
          ...(isMobile ? { left: 0 } : { right: 0 }),
          zIndex: 100, background: "var(--bg)", border: "1px solid var(--border)",
          borderRadius: 8, boxShadow: "0 -4px 16px rgba(0,0,0,0.10)",
          overflow: "hidden", minWidth: 180,
        }}>
          {THINKING_LEVELS.filter((lvl) => {
            if (!availableThinkingLevels) return true;
            if (lvl === "auto") return true;
            return availableThinkingLevels.includes(lvl);
          }).map((lvl) => {
            const isActive = lvl === "auto"
              ? isAutoThinkingSelection
              : !isAutoThinkingSelection && resolvedThinkingLevel === lvl;
            const desc = t(THINKING_LEVEL_DESC_KEYS[lvl]);
            const mappedVal = (lvl !== "auto" && thinkingLevelMap) ? thinkingLevelMap[lvl] : undefined;
            const displayLabel = (mappedVal != null && mappedVal !== lvl) ? mappedVal : lvl;
            const showOriginal = mappedVal != null && mappedVal !== lvl;
            return (
              <SelectorRow
                key={lvl}
                active={isActive}
                onSelect={() => {
                  setThinkingDropdownOpen(false);
                  if (lvl === "auto") {
                    if (!isAutoThinkingSelection) onThinkingLevelChange("auto");
                    return;
                  }
                  if (!isActive || isAutoThinkingSelection) onThinkingLevelChange(lvl);
                }}
                gutter={Boolean(onSetDefaultThinkingLevel)}
                star={onSetDefaultThinkingLevel && lvl !== "auto"
                  ? {
                      isDefault: savedDefaultThinkingLevel === lvl,
                      saveLabel: t("chat.saveDefaultThinking"),
                      defaultLabel: t("chat.defaultThinking"),
                      onSave: () => {
                        setThinkingDropdownOpen(false);
                        onSetDefaultThinkingLevel(lvl);
                      },
                    }
                  : undefined}
              >
                <span style={{ flex: 1 }}>
                  {displayLabel}
                  {showOriginal && <span style={{ fontSize: 10, color: "var(--text-dim)", fontFamily: "var(--font-mono)", marginLeft: 5 }}>({lvl})</span>}
                </span>
                <span style={{ fontSize: 11, color: "var(--text-dim)", marginLeft: 8 }}>{desc}</span>
              </SelectorRow>
            );
          })}
        </div>
      )}
    </div>
  );
}
