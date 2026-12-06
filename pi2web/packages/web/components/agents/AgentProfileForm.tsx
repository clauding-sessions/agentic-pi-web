// Settings › Agents, right: the fields of one profile. Read-only while the
// profile cannot be written (a built-in, a workspace file) or is being saved.
import { useMemo, type CSSProperties } from "react";
import { useI18n } from "@/hooks/useI18n";
import { useIsMobile } from "@/hooks/useIsMobile";
import { isChatOnlyProfile, profileModelBase, profileModelChoice, THINKING_OPTIONS, TOOL_OPTIONS, type EditableProfile } from "@/lib/agents/agent-profiles";
import type { ModelsData } from "@/lib/models-settings/models-cache";
import { ModelSelector } from "../ModelSelector";
import { ConfigField } from "../SettingsUi";

const inputStyle: CSSProperties = {
  width: "100%",
  minWidth: 0,
  height: 34,
  padding: "0 9px",
  border: "1px solid var(--border)",
  borderRadius: 5,
  background: "var(--bg)",
  color: "var(--text)",
  fontSize: 12,
  outline: "none",
};

const disabledInputStyle: CSSProperties = {
  background: "var(--bg-panel)",
  color: "var(--text-dim)",
  cursor: "default",
};

const hintStyle: CSSProperties = { color: "var(--text-dim)", fontSize: 11, lineHeight: 1.4 };

function Toggle({ checked, disabled, label, onChange }: { checked: boolean; disabled: boolean; label: string; onChange: (checked: boolean) => void }) {
  return (
    <label style={{ display: "flex", alignItems: "center", gap: 7, color: disabled ? "var(--text-dim)" : "var(--text-muted)", fontSize: 12, cursor: disabled ? "default" : "pointer" }}>
      <input type="checkbox" checked={checked} disabled={disabled} onChange={(event) => onChange(event.target.checked)} />
      {label}
    </label>
  );
}

export function AgentProfileForm({ draft, update, disabled, creating, models, modelsLoading, modelsError }: {
  draft: EditableProfile;
  update: <K extends keyof EditableProfile>(key: K, value: EditableProfile[K]) => void;
  disabled: boolean;
  /** A new profile names itself; a saved one keeps its name. */
  creating: boolean;
  models: ModelsData["modelList"];
  modelsLoading: boolean;
  modelsError: string | null;
}) {
  const { t } = useI18n();
  const isMobile = useIsMobile();
  const isListedModel = (reference: string) => models.some((model) => `${model.provider}/${model.id}` === reference);
  const draftModelBase = draft.model && profileModelBase(draft.model, isListedModel);
  const selectedModelAvailable = !draftModelBase || isListedModel(draftModelBase);
  const modelSelectorOptions = useMemo(
    () => models.map((model) => ({ provider: model.provider, providerName: model.providerName, modelId: model.id, name: model.name })),
    [models],
  );
  const controlStyle = disabled ? { ...inputStyle, ...disabledInputStyle } : inputStyle;
  const chatOnlyDraft = isChatOnlyProfile(draft);

  return (
    <>
      <div style={{ display: "grid", gridTemplateColumns: isMobile ? "1fr" : "minmax(0, 1fr) minmax(0, 1fr)", gap: 12 }}>
        <ConfigField label={t("agents.name")}>
          {creating ? (
            <input aria-label={t("agents.name")} value={draft.name} disabled={disabled} onChange={(event) => update("name", event.target.value)} style={inputStyle} />
          ) : (
            <code style={{ minHeight: 34, display: "flex", alignItems: "center", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", color: "var(--text)", fontSize: 12 }}>
              {draft.name}
            </code>
          )}
        </ConfigField>
        <ConfigField label={t("agents.displayName")}>
          <input aria-label={t("agents.displayName")} value={draft.displayName} disabled={disabled} onChange={(event) => update("displayName", event.target.value)} style={controlStyle} />
        </ConfigField>
      </div>
      <ConfigField label={t("agents.description")}>
        <input aria-label={t("agents.description")} value={draft.description} disabled={disabled} onChange={(event) => update("description", event.target.value)} style={controlStyle} />
      </ConfigField>
      <ConfigField label={t("agents.prompt")}>
        <textarea className="agents-system-prompt" aria-label={t("agents.prompt")} value={draft.systemPrompt} disabled={disabled} onChange={(event) => update("systemPrompt", event.target.value)} style={{ ...controlStyle, height: 195, minHeight: 195, maxHeight: "60vh", padding: 9, overflow: "auto", resize: disabled ? "none" : "vertical", lineHeight: 1.5 }} />
      </ConfigField>

      <ConfigField label={t("agents.tools")}>
        <div style={{ display: "flex", flexWrap: "wrap", gap: "8px 16px" }}>
          {/* `powershell` gets a switch only when the profile names it, so it can be turned off. */}
          {[...TOOL_OPTIONS, ...draft.tools.filter((tool) => tool === "powershell")].map((tool) => (
            <Toggle key={tool} label={tool} disabled={disabled} checked={draft.tools.includes(tool)} onChange={(checked) => update("tools", checked ? [...draft.tools, tool] : draft.tools.filter((item) => item !== tool))} />
          ))}
        </div>
      </ConfigField>

      <ConfigField label={t("agents.resources")}>
        <div style={{ display: "flex", flexWrap: "wrap", gap: "8px 20px" }}>
          <Toggle label={t("agents.loadSkills")} disabled={disabled} checked={draft.loadSkills} onChange={(checked) => update("loadSkills", checked)} />
          <Toggle label={t("agents.loadExtensions")} disabled={disabled} checked={draft.loadExtensions} onChange={(checked) => update("loadExtensions", checked)} />
          {/* A chat-only child cannot start with MCP on; the switch still turns it off. */}
          <Toggle label={t("agents.mcp")} disabled={disabled || (chatOnlyDraft && draft.mcp !== "on")} checked={draft.mcp === "on"} onChange={(checked) => update("mcp", checked ? "on" : "off")} />
        </div>
        {/* `skills:` and `extensions:` lists are edited in the profile file; show what they load. */}
        {draft.loadSkills && draft.skills !== undefined && (
          <span style={{ ...hintStyle, overflowWrap: "anywhere" }}>
            {draft.skills.length > 0
              ? t("agents.skillsOnly", { skills: draft.skills.join(", ") })
              : t("agents.skillsNone")}
          </span>
        )}
        {draft.loadExtensions && draft.extensions !== undefined && (
          <span style={{ ...hintStyle, overflowWrap: "anywhere" }}>
            {draft.extensions.length > 0
              ? t("agents.extensionsOnly", { extensions: draft.extensions.join(", ") })
              : t("agents.extensionsNone")}
          </span>
        )}
        {!disabled && chatOnlyDraft ? (
          <span style={hintStyle}>
            {t("agents.mcpChatOnly")}
          </span>
        ) : draft.mcp === "on" && (
          <span style={hintStyle}>
            {t("agents.mcpHint")}
          </span>
        )}
      </ConfigField>

      <ConfigField label={t("agents.codemode")}>
        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          <select
            aria-label={t("agents.codemode")}
            value={draft.codemode ?? "off"}
            disabled={disabled}
            onChange={(event) => update("codemode", event.target.value as EditableProfile["codemode"])}
            style={{ ...controlStyle, width: "auto", minWidth: 180, alignSelf: "flex-start" }}
          >
            <option value="inherit">{t("agents.codemode.inherit")}</option>
            <option value="on">{t("agents.codemode.on")}</option>
            <option value="off">{t("agents.codemode.off")}</option>
          </select>
          <span style={hintStyle}>
            {t("agents.codemodeHint")}
          </span>
        </div>
      </ConfigField>

      <div style={{ display: "grid", gridTemplateColumns: isMobile ? "1fr" : "minmax(0, 1.5fr) minmax(120px, 0.75fr) minmax(100px, 0.5fr)", gap: 12 }}>
        <ConfigField label={t("agents.model")}>
          <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
            <ModelSelector
              options={modelSelectorOptions}
              value={draftModelBase ? profileModelChoice(draftModelBase) : null}
              onChange={(provider, modelId) => update("model", `${provider}/${modelId}`)}
              onClear={() => update("model", undefined)}
              emptyLabel={modelsLoading ? t("agents.modelsLoading") : t("agents.inherit")}
              selectedLabel={draft.model && !selectedModelAvailable
                ? t("agents.modelUnavailable", { model: draft.model })
                : draft.model !== draftModelBase ? draft.model : undefined}
              disabled={disabled || modelsLoading || (models.length === 0 && !draft.model)}
              ariaLabel={t("agents.model")}
              variant="field"
              placement="auto"
            />
            {modelsError && <span style={{ color: "var(--danger)", fontSize: 10 }}>{modelsError}</span>}
          </div>
        </ConfigField>
        <ConfigField label={t("agents.thinking")}>
          <select aria-label={t("agents.thinking")} value={draft.thinking ?? ""} disabled={disabled} onChange={(event) => update("thinking", (event.target.value || undefined) as EditableProfile["thinking"])} style={controlStyle}>
            {THINKING_OPTIONS.map((value) => <option key={value || "default"} value={value}>{value || t("agents.inherit")}</option>)}
          </select>
        </ConfigField>
        <ConfigField label={t("agents.maxTurns")}>
          <input aria-label={t("agents.maxTurns")} type="number" min={1} value={draft.maxTurns ?? ""} disabled={disabled} onChange={(event) => update("maxTurns", event.target.value ? Number(event.target.value) : undefined)} style={controlStyle} />
        </ConfigField>
      </div>

      <div style={{ display: "flex", flexWrap: "wrap", gap: "10px 20px" }}>
        <Toggle label={t("agents.inheritContext")} disabled={disabled} checked={draft.inheritContext} onChange={(checked) => update("inheritContext", checked)} />
        <Toggle label={t("agents.background")} disabled={disabled} checked={draft.runInBackground} onChange={(checked) => update("runInBackground", checked)} />
      </div>
    </>
  );
}
