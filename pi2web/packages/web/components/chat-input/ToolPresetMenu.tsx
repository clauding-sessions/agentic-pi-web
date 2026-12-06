// The tool preset in the controls row: which built-in tools the session's agent gets. It is
// changed between runs only, so it leaves the row while one streams.
import type { ComposerControls } from "@/hooks/chat-input/useComposerControls";
import { useI18n } from "@/hooks/useI18n";
import { TOOL_PRESET_MAP, TOOL_PRESETS, toolPresetDescription, toolPresetLabel } from "@/lib/chat-input/controls";
import type { ToolPreset } from "@/lib/tools/tool-presets";

interface Props {
  toolPreset?: ToolPreset;
  onToolPresetChange?: (preset: ToolPreset) => void;
  controls: ComposerControls;
  isStreaming: boolean;
  isMobile: boolean;
  controlSize: number;
}

export function ToolPresetMenu({ toolPreset, onToolPresetChange, controls, isStreaming, isMobile, controlSize }: Props) {
  const { t } = useI18n();
  const { toolDropdownOpen, setToolDropdownOpen, controlsMenuOpen, isStrayClick } = controls;
  if (isStreaming || !onToolPresetChange) return null;
  const label = toolPresetLabel(toolPreset, t);
  return (
    <div ref={controls.toolDropdownRef} style={{
      // On a phone the menu opens from the strip's right edge, not
      // the button's: its preset descriptions are wider than the room
      // right of the button, so it ran off the screen.
      position: isMobile ? "static" : "relative",
    }}>
      <button
        onClick={(e) => { if (!isStreaming && !isStrayClick(e)) setToolDropdownOpen((v) => !v); }}
        disabled={isStreaming}
        title={t("chat.changeToolPreset") + `: ${label}`}
        aria-label={t("chat.changeToolPreset")}
        style={{
          display: "flex", alignItems: "center", justifyContent: "center", gap: 5,
          padding: isMobile ? "0 10px" : "8px 12px",
          width: isMobile ? "auto" : undefined,
          height: controlSize,
          background: toolDropdownOpen ? "var(--bg-hover)" : "none",
          border: "none",
          borderRadius: 9,
          color: "var(--text-muted)",
          cursor: isStreaming ? "not-allowed" : "pointer",
          fontSize: 12,
          opacity: isStreaming ? 0.5 : 1,
          transition: "background 0.12s, color 0.12s",
        }}
        onMouseEnter={(e) => {
          if (isStreaming) return;
          e.currentTarget.style.background = "var(--bg-hover)";
          e.currentTarget.style.color = "var(--text)";
        }}
        onMouseLeave={(e) => {
          e.currentTarget.style.background = toolDropdownOpen ? "var(--bg-hover)" : "none";
          e.currentTarget.style.color = "var(--text-muted)";
        }}
      >
        <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z" />
        </svg>
        {(!isMobile || controlsMenuOpen) && <span style={{ whiteSpace: "nowrap" }}>{label}</span>}
      </button>
      {toolDropdownOpen && (
        <div style={{
          position: "absolute",
          bottom: "calc(100% + 6px)",
          right: 0,
          maxWidth: isMobile ? "calc(100vw - 16px)" : undefined,
          zIndex: 100, background: "var(--bg)", border: "1px solid var(--border)",
          borderRadius: 8, boxShadow: "0 -4px 16px rgba(0,0,0,0.10)",
          overflow: "hidden", minWidth: 120,
        }}>
          {TOOL_PRESETS.map((lvl) => {
            const preset = TOOL_PRESET_MAP[lvl];
            const isActive = (toolPreset ?? "configured") === preset;
            const desc = toolPresetDescription(lvl, t);
            return (
              <button
                key={lvl}
                onClick={() => { setToolDropdownOpen(false); if (!isActive) onToolPresetChange(preset); }}
                style={{
                  display: "flex", alignItems: "center", gap: 8,
                  width: "100%", padding: "7px 12px",
                  background: isActive ? "var(--bg-selected)" : "none",
                  border: "none",
                  color: isActive ? "var(--text)" : "var(--text-muted)",
                  cursor: "pointer", fontSize: 12, textAlign: "left",
                  fontWeight: isActive ? 600 : 400,
                  whiteSpace: "nowrap",
                }}
                onMouseEnter={(e) => { if (!isActive) e.currentTarget.style.background = "var(--bg-hover)"; }}
                onMouseLeave={(e) => { if (!isActive) e.currentTarget.style.background = "none"; }}
              >
                {isActive
                  ? <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="var(--accent)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0 }}><polyline points="1.5 5 4 7.5 8.5 2.5" /></svg>
                  : <span style={{ width: 10, flexShrink: 0 }} />}
                <span style={{ flex: 1 }}>{lvl}</span>
                <span style={{ fontSize: 11, color: "var(--text-dim)", marginLeft: 8 }}>{desc}</span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
