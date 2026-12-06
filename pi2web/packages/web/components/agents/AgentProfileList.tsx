// Settings › Agents, left: the profiles by scope, and the button that starts a new one.
import { useI18n } from "@/hooks/useI18n";
import { profileKey } from "@/lib/agents/agent-profiles";
import { isSubagentProfileOverridden } from "@/lib/agents/subagent-profile-precedence";
import type { SubagentProfile } from "@/lib/agents/subagents";
import {
  ConfigListAction,
  ConfigSidebar,
  ConfigSidebarGroupLabel,
  ConfigSidebarItem,
  ConfigSidebarList,
  ConfigSidebarText,
  ConfigStatusDot,
} from "../SettingsUi";

const SCOPES = ["project", "global", "workspace", "builtin"] as const;

export function AgentProfileList({ profiles, loading, selectedKey, creating, onSelect, onCreate }: {
  profiles: SubagentProfile[];
  loading: boolean;
  selectedKey: string | null;
  creating: boolean;
  onSelect: (profile: SubagentProfile) => void;
  onCreate: () => void;
}) {
  const { t } = useI18n();
  return (
    <ConfigSidebar>
      <ConfigSidebarList>
        {loading ? (
          <div style={{ padding: 10, color: "var(--text-dim)", fontSize: 12 }}>{t("agents.loading")}</div>
        ) : SCOPES.map((scope) => {
          const scopedProfiles = profiles.filter((profile) => profile.scope === scope);
          if (scopedProfiles.length === 0) return null;
          return (
            <div key={scope} className="config-sidebar-group">
              <ConfigSidebarGroupLabel>{t(`agents.scope.${scope}`)}</ConfigSidebarGroupLabel>
              {scopedProfiles.map((profile) => (
                <ConfigSidebarItem
                  key={profileKey(profile)}
                  active={selectedKey === profileKey(profile) && !creating}
                  onClick={() => onSelect(profile)}
                >
                  <ConfigStatusDot active={profile.enabled} />
                  <ConfigSidebarText className={`is-grow${profile.enabled ? "" : " is-muted"}`}>{profile.displayName}</ConfigSidebarText>
                  {isSubagentProfileOverridden(profile, profiles) && <span className="agents-overridden-label">{t("agents.overridden")}</span>}
                </ConfigSidebarItem>
              ))}
            </div>
          );
        })}
      </ConfigSidebarList>
      <ConfigListAction active={creating} onClick={onCreate}>
        {t("agents.new")}
      </ConfigListAction>
    </ConfigSidebar>
  );
}
