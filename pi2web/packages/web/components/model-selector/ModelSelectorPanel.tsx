// The model picker's open panel, fixed beside its trigger: the scoped | all switch, the filter, a row to clear the
// choice, and the models grouped by provider with a star that saves the default.

import type { CSSProperties, RefObject } from "react";
import { useI18n } from "@/hooks/useI18n";
import { useIsMobile } from "@/hooks/useIsMobile";
import type { TriggerRect } from "@/hooks/useTriggerRect";
import type { ModelSelectorGroup, ModelSelectorOption } from "@/lib/models-settings/model-options";
import { SelectorRow } from "@/components/SelectorRow";

type ModelRef = { provider: string; modelId: string };

export function ModelSelectorPanel({
  panelRef,
  anchorRect,
  placement,
  ariaLabel,
  groups,
  loaded,
  value,
  defaultValue,
  emptyLabel,
  filter,
  showFilter,
  onFilter,
  showAll,
  onSwitchScope,
  canSaveDefault,
  onChoose,
  onSaveDefault,
  onClear,
  starGutter,
}: {
  panelRef: RefObject<HTMLDivElement | null>;
  anchorRect: TriggerRect;
  placement: "up" | "auto";
  ariaLabel: string | undefined;
  /** The listed models that match the filter, by provider. */
  groups: ModelSelectorGroup[];
  /** False while "all" is still loading. */
  loaded: boolean;
  value: ModelRef | null | undefined;
  defaultValue: ModelRef | null | undefined;
  emptyLabel: string | undefined;
  filter: string;
  showFilter: boolean;
  onFilter: (filter: string) => void;
  showAll: boolean;
  /** Switches between the scoped models and all of them; absent while no scope narrows the list. */
  onSwitchScope: (() => void) | undefined;
  canSaveDefault: (option: ModelSelectorOption) => boolean;
  onChoose: (option: ModelSelectorOption) => void;
  onSaveDefault: (option: ModelSelectorOption) => void;
  /** Clears the choice; absent where there is nothing to clear to. */
  onClear: (() => void) | undefined;
  /** Leaves room for the default star in every row. */
  starGutter: boolean;
}) {
  const { t } = useI18n();
  const isMobile = useIsMobile();
    // Fixed coordinates belong to the layout viewport, which a phone
    // keyboard does not shrink: measure from the visible part's top and
    // hang an upward panel from `top` rather than from `bottom`.
    const viewportTop = window.visualViewport?.offsetTop ?? 0;
    const viewportHeight = window.visualViewport?.height ?? window.innerHeight;
    const viewportWidth = window.visualViewport?.width ?? window.innerWidth;
    // A trigger the keyboard covers (a Settings field) still gets a
    // panel ending above the keyboard.
    const aboveEnd = Math.min(anchorRect.top - 6, viewportTop + viewportHeight - 8);
    const spaceAbove = aboveEnd - viewportTop - 8;
    const spaceBelow = viewportTop + viewportHeight - anchorRect.bottom - 6 - 8;
    const openAbove = placement === "up" || spaceAbove > spaceBelow;
    const maxHeight = Math.max(120, Math.min(openAbove ? spaceAbove : spaceBelow, viewportHeight * 0.6));
    const verticalPosition: CSSProperties = openAbove
      ? { top: aboveEnd, transform: "translateY(-100%)" }
      : { top: anchorRect.bottom + 6 };
    const horizontalPosition: CSSProperties = isMobile
      ? { left: 8, right: 8, maxWidth: "calc(100vw - 16px)" }
      : { left: anchorRect.left, width: "max-content", minWidth: anchorRect.width, maxWidth: Math.max(anchorRect.width, viewportWidth - anchorRect.left - 8) };

    return (
      <div
        ref={panelRef}
        role="listbox"
        aria-label={ariaLabel}
        style={{
          position: "fixed",
          ...verticalPosition,
          ...horizontalPosition,
          zIndex: 500,
          display: "flex",
          flexDirection: "column",
          maxHeight,
          overflow: "hidden",
          border: "1px solid var(--border)",
          borderRadius: 8,
          background: "var(--bg)",
          boxShadow: openAbove ? "0 -4px 16px rgba(0,0,0,0.10)" : "0 4px 16px rgba(0,0,0,0.10)",
        }}
      >
        {onSwitchScope && (
          <div style={{ display: "flex", alignItems: "center", gap: 4, padding: "6px 8px 0", fontSize: 11 }}>
            {[false, true].map((all) => (
              <button
                key={String(all)}
                type="button"
                aria-pressed={showAll === all}
                onClick={() => { if (showAll !== all) onSwitchScope(); }}
                style={{
                  padding: "2px 7px",
                  border: "1px solid",
                  borderColor: showAll === all ? "var(--border)" : "transparent",
                  borderRadius: 4,
                  background: showAll === all ? "var(--bg-hover)" : "none",
                  color: showAll === all ? "var(--text)" : "var(--text-muted)",
                  cursor: "pointer",
                  fontSize: 11,
                }}
              >
                {t(all ? "chat.modelScopeAll" : "chat.modelScopeScoped")}
              </button>
            ))}
            {!isMobile && <span style={{ marginLeft: "auto", color: "var(--text-dim)", fontFamily: "var(--font-mono)", fontSize: 10 }}>Tab</span>}
          </div>
        )}
        {showFilter && (
          <div style={{ flexShrink: 0, padding: "6px 8px", borderBottom: "1px solid var(--border)" }}>
            <input
              value={filter}
              onChange={(event) => onFilter(event.target.value)}
              onKeyDown={(event) => {
                if (!onSwitchScope || event.key !== "Tab") return;
                event.preventDefault();
                onSwitchScope();
              }}
              placeholder={t("chat.filterModels")}
              aria-label={t("chat.filterModels")}
              // On phones, focusing the filter opens the on-screen keyboard,
              // which shrinks the viewport and pushes the list off-screen
              // before the user has decided to filter. Tap to filter instead.
              autoFocus={!isMobile}
              autoComplete="off"
              spellCheck={false}
              style={{
                boxSizing: "border-box",
                width: "100%",
                minWidth: isMobile ? 0 : 220,
                padding: "5px 8px",
                border: "1px solid var(--border)",
                borderRadius: 5,
                outline: "none",
                background: "var(--bg)",
                color: "var(--text)",
                fontFamily: "var(--font-mono)",
                fontSize: 11,
              }}
            />
          </div>
        )}
        <div style={{ minHeight: 0, overflowY: "auto" }}>
          {onClear && !filter.trim() && (
            <SelectorRow active={!value} gutter={starGutter} onSelect={onClear}>
              <OptionLabel label={emptyLabel ?? t("i18n.default")} />
            </SelectorRow>
          )}
          {groups.length === 0 ? (
            <div style={{ padding: "8px 12px", color: "var(--text-dim)", fontSize: 12, whiteSpace: "nowrap" }}>
              {!loaded ? t("agents.modelsLoading") : filter.trim() ? t("chat.noMatchingModels") : t("chat.noAvailableModels")}
            </div>
          ) : groups.map((group, index) => (
            <div key={group.provider}>
              {groups.length > 1 && (
                <div
                  title={group.providerName === group.provider ? undefined : group.provider}
                  style={{ padding: "6px 12px 4px", borderTop: index > 0 || onClear ? "1px solid var(--border)" : "none", color: "var(--text-dim)", fontSize: 10, fontWeight: 600, letterSpacing: 0, textTransform: group.providerName === group.provider ? "uppercase" : "none" }}
                >
                  {group.providerName}
                </div>
              )}
              {group.options.map((option) => {
                return (
                  <SelectorRow
                    key={`${option.provider}:${option.modelId}`}
                    active={option.modelId === value?.modelId && option.provider === value?.provider}
                    onSelect={() => onChoose(option)}
                    // The default is saved only from the scope: PUT /api/models/default refuses others.
                    star={canSaveDefault(option) ? {
                      isDefault: option.modelId === defaultValue?.modelId && option.provider === defaultValue?.provider,
                      saveLabel: t("chat.saveDefaultModel"),
                      defaultLabel: t("chat.defaultModel"),
                      onSave: () => onSaveDefault(option),
                    } : undefined}
                  >
                    <OptionLabel label={option.name} />
                  </SelectorRow>
                );
              })}
            </div>
          ))}
        </div>
      </div>
    );
}

function OptionLabel({ label }: { label: string }) {
  return <span title={label} style={{ minWidth: 0, overflow: "hidden", textOverflow: "ellipsis" }}>{label}</span>;
}
