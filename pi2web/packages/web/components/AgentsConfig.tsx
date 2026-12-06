// Settings › Agents: the built-in subagents and the profiles of global, project
// and workspace agents, listed by scope, with an editor for the selected one.
import type { ProjectTrustStatus } from "@pi2web/shared/mcp-api-types";
import { useI18n } from "@/hooks/useI18n";
import { useAgentProfiles } from "@/hooks/useAgentProfiles";
import { useModelChoices } from "@/hooks/useModelChoices";
import { useSubagentSettings } from "@/hooks/useSubagentSettings";
import { displayProfilePath, isTogglableScope, isWritableScope, newProfilePath } from "@/lib/agents/agent-profiles";
import { shortenPath } from "@/lib/files/display-path";
import { AgentProfileForm } from "./agents/AgentProfileForm";
import { AgentProfileList } from "./agents/AgentProfileList";
import { SubagentSettingRow } from "./agents/SubagentSettingRow";
import {
  ConfigDetail,
  ConfigDetailActions,
  ConfigDetailHeader,
  ConfigDetailHeaderInfo,
  ConfigDetailStack,
  ConfigEmptyState,
  ConfigFooter,
  ConfigPanelShell,
  ConfigSplitView,
} from "./SettingsUi";
import { ConfigButton, ConfigSwitch } from "./settings-ui/ConfigControls";
import { ConfigSaveTarget, ConfigScopeTag } from "./settings-ui/ConfigScope";

export function AgentsConfig({
  cwd,
  sessionId = null,
  onClose,
  onReloaded,
  embedded = false,
  trust,
}: {
  cwd: string;
  sessionId?: string | null;
  onClose: () => void;
  onReloaded?: () => void;
  embedded?: boolean;
  /** The page's trust status for `cwd`; a new decision loads the model list again. */
  trust?: ProjectTrustStatus | null;
}) {
  const { t } = useI18n();
  const settings = useSubagentSettings(sessionId, onReloaded);
  const models = useModelChoices(cwd, trust);
  const {
    profiles, selected, selectedKey, draft, mode, targetScope, setTargetScope,
    loading, saving, savedOk, toggling, error,
    selectProfile, beginCreate, beginDuplicate, update, save, remove, toggleEnabled,
  } = useAgentProfiles(cwd);

  const editing = mode !== "view";
  const creating = mode === "create";
  const disabled = !editing || saving || toggling;
  const displayedScope = creating ? targetScope : selected?.scope;
  const displayedPath = creating
    ? newProfilePath(targetScope, draft.name)
    : selected
      ? displayProfilePath(selected, cwd) ?? t("agents.builtinPath")
      : "";
  const fullPath = creating ? displayedPath : selected?.filePath ?? displayedPath;
  const switchDisabled = creating
    ? disabled
    : !selected || !isTogglableScope(selected.scope) || saving || toggling;

  return (
    <ConfigPanelShell embedded={embedded} title={t("common.agents")} subtitle={shortenPath(cwd)} closeLabel={t("agents.close")} onClose={onClose}>
      <SubagentSettingRow settings={settings} sessionId={sessionId} />
      <ConfigSplitView>
        <AgentProfileList profiles={profiles} loading={loading} selectedKey={selectedKey} creating={creating} onSelect={selectProfile} onCreate={beginCreate} />
        <ConfigDetail>
          <ConfigDetailStack className="is-fill">
            {!selected && !creating ? (
              <ConfigEmptyState>{t("agents.empty")}</ConfigEmptyState>
            ) : (
              <ConfigDetailStack>
                <ConfigDetailHeader>
                  <ConfigDetailHeaderInfo>
                    {/* A new profile chooses its scope where a saved one shows it. */}
                    {creating ? (
                      <ConfigSaveTarget
                        value={targetScope}
                        label={t("config.saveTo")}
                        options={(["global", "project"] as const).map((scope) => ({
                          value: scope,
                          label: t(`agents.scope.${scope}`),
                          disabled: saving,
                        }))}
                        path={displayedPath}
                        onChange={setTargetScope}
                      />
                    ) : (
                      <>
                        {displayedScope && (
                          <ConfigScopeTag scope={displayedScope}>{t(`agents.scope.${displayedScope}`)}</ConfigScopeTag>
                        )}
                        <span title={fullPath} className="config-detail-path">
                          {displayedPath}
                        </span>
                      </>
                    )}
                  </ConfigDetailHeaderInfo>
                  <ConfigDetailActions>
                    {selected && (mode === "view" || mode === "edit") && <ConfigButton size="small" onClick={beginDuplicate} disabled={saving || toggling}>{t("agents.duplicate")}</ConfigButton>}
                    {selected && isWritableScope(selected.scope) && mode === "edit" && <ConfigButton variant="danger" size="small" onClick={() => void remove()} disabled={saving || toggling}>{t("agents.delete")}</ConfigButton>}
                    <ConfigSwitch checked={draft.enabled} disabled={switchDisabled} label={draft.enabled ? t("agents.disable") : t("agents.enable")} onChange={(checked) => void toggleEnabled(checked)} />
                  </ConfigDetailActions>
                </ConfigDetailHeader>
                <AgentProfileForm
                  draft={draft}
                  update={update}
                  disabled={disabled}
                  creating={creating}
                  models={models.models}
                  modelsLoading={models.loading}
                  modelsError={models.error}
                />
              </ConfigDetailStack>
            )}
          </ConfigDetailStack>
        </ConfigDetail>
      </ConfigSplitView>
      <ConfigFooter status={(settings.error || error) && <span role="alert" style={{ color: "var(--danger)" }}>{settings.error || error}</span>}>
        {editing && (
          <ConfigButton
            variant="primary"
            onClick={() => void save()}
            disabled={saving || savedOk || toggling || !draft.name.trim()}
            className={savedOk ? "is-success" : undefined}
          >
            {savedOk && (
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" className="config-button-success-icon">
                <polyline points="20 6 9 17 4 12" />
              </svg>
            )}
            <span>{savedOk ? t("i18n.saved") : saving ? t("agents.saving") : t("agents.save")}</span>
          </ConfigButton>
        )}
      </ConfigFooter>
    </ConfigPanelShell>
  );
}
