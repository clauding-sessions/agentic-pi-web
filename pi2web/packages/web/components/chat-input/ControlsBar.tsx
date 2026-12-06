// The row under the composer: attach and the model on the left; reasoning, tools, sandbox and
// the run buttons on the right. A phone folds the right side behind "More controls".
import { ModelSelector } from "@/components/ModelSelector";
import { SandboxControl } from "@/components/SandboxControl";
import type { ComposerControls } from "@/hooks/chat-input/useComposerControls";
import { useI18n } from "@/hooks/useI18n";
import type { SandboxControlState } from "@/hooks/useSessionSandbox";
import { modelSelectorOptions, type ComposerModel } from "@/lib/chat-input/controls";
import type { ToolPreset } from "@/lib/tools/tool-presets";
import { RunControls, type RunControlProps } from "./RunControls";
import { ThinkingLevelMenu, type ThinkingControlProps } from "./ThinkingLevelMenu";
import { ToolPresetMenu } from "./ToolPresetMenu";

export interface SessionControlProps extends ThinkingControlProps, RunControlProps {
  model?: { provider: string; modelId: string } | null;
  isAutoModelSelection?: boolean;
  modelNames?: Record<string, string>;
  modelList?: ComposerModel[];
  modelError?: string | null;
  /** Every available model, once loaded for the selector's "all" scope. */
  allModelList?: { id: string; name: string; provider: string; providerName?: string }[] | null;
  /** Set only while `enabledModels` narrows the list: loads `allModelList`. */
  onLoadAllModels?: () => void;
  onModelChange?: (provider: string, modelId: string) => void;
  modelSwitching?: boolean;
  /** The model new sessions start with, starred in the model selector. */
  defaultModel?: { provider: string; modelId: string } | null;
  /** Saves a model as the default for new sessions and selects it here. */
  onSetDefaultModel?: (provider: string, modelId: string) => void;
  toolPreset?: ToolPreset;
  onToolPresetChange?: (preset: ToolPreset) => void;
  /** The session's sandbox switch (T8.1). */
  sandboxControl?: SandboxControlState;
}

interface Props {
  settings: SessionControlProps;
  controls: ComposerControls;
  isStreaming: boolean;
  isMobile: boolean;
  /** The attach button shows images are attached. */
  hasImages: boolean;
  onAttach: () => void;
}

export function ControlsBar({ settings, controls, isStreaming, isMobile, hasImages, onAttach }: Props) {
  const { t } = useI18n();
  const { model, isAutoModelSelection, modelNames, modelList, modelError, allModelList, onLoadAllModels, onModelChange, modelSwitching, defaultModel, onSetDefaultModel, sandboxControl } = settings;
  const { controlsMenuOpen, setControlsMenuOpen } = controls;
  // The controls row under the composer: a finger's 44px on a phone.
  const controlSize = isMobile ? 44 : 32;
  const modelOptions = modelSelectorOptions(modelList, modelNames, model);
  const row = { controls, isStreaming, isMobile, controlSize };
  return (
    <div className="chat-input-controls" style={{
      marginTop: isMobile ? 4 : 8,
      display: isMobile ? "grid" : "flex",
      gridTemplateColumns: isMobile ? "minmax(0, 1fr) auto" : undefined,
      alignItems: "center",
      gap: 6,
    }}>

      {/* LEFT: attach + model selector (idle) or steer/followup toggle (streaming) */}
      <div style={{ flex: isMobile ? "1 1 auto" : "0 0 auto", minWidth: 0, display: "flex", alignItems: "center", gap: 2 }}>
        <button
          onClick={onAttach}
          title={t("chat.attachFiles")}
          style={{
            flexShrink: 0, display: "flex", alignItems: "center", justifyContent: "center",
            width: controlSize, height: controlSize, padding: 0,
            background: "none", border: "none",
            borderRadius: 9,
            color: hasImages ? "var(--accent)" : "var(--text-muted)",
            cursor: "pointer",
            opacity: 1,
            transition: "background 0.12s, color 0.12s",
          }}
          onMouseEnter={(e) => {
            e.currentTarget.style.background = "var(--bg-hover)";
            e.currentTarget.style.color = hasImages ? "var(--accent)" : "var(--text)";
          }}
          onMouseLeave={(e) => {
            e.currentTarget.style.background = "none";
            e.currentTarget.style.color = hasImages ? "var(--accent)" : "var(--text-muted)";
          }}
        >
          <svg width={isMobile ? 18 : 15} height={isMobile ? 18 : 15} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
            <rect x="3" y="3" width="18" height="18" rx="2" ry="2" />
            <circle cx="8.5" cy="8.5" r="1.5" />
            <polyline points="21 15 16 10 5 21" />
          </svg>
        </button>
        {/* Model selector - visible always, busy while a switch is pending; a switch during a run applies from its next request */}
        {(modelOptions.length > 0 || model || modelError) && onModelChange && (
          <ModelSelector
            options={modelOptions}
            value={model}
            onChange={onModelChange}
            onReselect={onModelChange}
            busy={modelSwitching}
            isAutoSelection={isAutoModelSelection}
            defaultValue={defaultModel}
            onSetDefault={onSetDefaultModel}
            allOptions={allModelList?.map((m) => ({ provider: m.provider, providerName: m.providerName, modelId: m.id, name: m.name }))}
            onShowAll={onLoadAllModels}
          />
        )}
      </div>

      {/* spacer */}
      {!isMobile && <div style={{ flex: 1 }} />}

      {/* RIGHT: thinking + tools preset + compact + sound (idle) | Stop + sound (streaming) */}
      <div ref={controls.controlsMenuRef} style={{
        flex: "0 0 auto",
        display: "flex",
        alignItems: "center",
        justifyContent: "flex-end",
        position: "relative",
        marginLeft: isMobile ? 0 : "auto",
      }}>
        {isMobile && (
          <button
            type="button"
            title={controlsMenuOpen ? undefined : t("chat.moreControls")}
            aria-label={t("chat.moreControls")}
            aria-expanded={controlsMenuOpen}
            aria-hidden={controlsMenuOpen || undefined}
            tabIndex={controlsMenuOpen ? -1 : undefined}
            onClick={() => {
              setControlsMenuOpen(true);
            }}
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              width: "100%",
              height: controlSize,
              padding: "8px 10px",
              background: "none",
              border: "none",
              borderRadius: 9,
              color: "var(--text-muted)",
              cursor: controlsMenuOpen ? "default" : "pointer",
              fontSize: 12,
              fontWeight: 500,
              visibility: controlsMenuOpen ? "hidden" : "visible",
              pointerEvents: controlsMenuOpen ? "none" : "auto",
              transition: "background 0.12s, color 0.12s",
            }}
            onMouseEnter={(e) => {
              if (controlsMenuOpen) return;
              e.currentTarget.style.background = "var(--bg-hover)";
              e.currentTarget.style.color = "var(--text)";
            }}
            onMouseLeave={(e) => {
              if (controlsMenuOpen) return;
              e.currentTarget.style.background = "none";
              e.currentTarget.style.color = "var(--text-muted)";
            }}
          >
            {t("chat.moreControls")}
          </button>
        )}
        <div style={{
          display: isMobile ? (controlsMenuOpen ? "flex" : "none") : "flex",
          alignItems: "center",
          gap: isMobile ? 1 : 2,
          ...(isMobile ? {
            position: "absolute",
            right: 0,
            bottom: 0,
            zIndex: 60,
            padding: 1,
            width: "max-content",
            maxWidth: "calc(100vw - 32px)",
            flexWrap: "nowrap",
            justifyContent: "flex-end",
            border: "1px solid color-mix(in srgb, var(--border) 72%, transparent)",
            borderRadius: 10,
            background: "color-mix(in srgb, var(--bg-panel) 92%, var(--bg))",
            boxShadow: "0 8px 24px rgba(0,0,0,0.14)",
            backdropFilter: "blur(10px)",
          } : null),
        }}>
          <ThinkingLevelMenu settings={settings} {...row} />
          <ToolPresetMenu toolPreset={settings.toolPreset} onToolPresetChange={settings.onToolPresetChange} {...row} />

          {sandboxControl && <SandboxControl {...sandboxControl} disabled={isStreaming} isMobile={isMobile} controlSize={controlSize} showLabel={!isMobile || controlsMenuOpen} />}
          <RunControls settings={settings} {...row} />
          {isMobile && controlsMenuOpen && (
            <button
              type="button"
              title={t("chat.collapseControls")}
              aria-label={t("chat.collapseControls")}
              aria-expanded={true}
              onClick={controls.collapse}
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                width: isMobile ? controlSize : 36,
                height: controlSize,
                padding: 0,
                marginLeft: 0,
                background: "var(--bg-hover)",
                border: "none",
                borderLeft: "1px solid color-mix(in srgb, var(--border) 72%, transparent)",
                borderRadius: "0 9px 9px 0",
                color: "var(--text)",
                cursor: "pointer",
                transition: "background 0.12s, color 0.12s",
              }}
              onMouseEnter={(e) => {
                e.currentTarget.style.background = "var(--bg-selected)";
              }}
              onMouseLeave={(e) => {
                e.currentTarget.style.background = "var(--bg-hover)";
              }}
            >
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
                <line x1="18" y1="6" x2="6" y2="18" />
                <line x1="6" y1="6" x2="18" y2="18" />
              </svg>
            </button>
          )}
        </div>
      </div>

    </div>
  );
}
