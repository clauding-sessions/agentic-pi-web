// Settings › Skills' list: the skills by scope and source, each group under
// its switch with the dormant skills last, and the add button below.
import type { SkillsController } from "@/hooks/useSkills";
import { useI18n } from "@/hooks/useI18n";
import type { SkillInfo as Skill } from "@/lib/api-types";
import { orderSkillsByDormancy, skillGroups, skillUpdateKey } from "@/lib/settings/skills";
import {
  ConfigListAction,
  ConfigSidebar,
  ConfigSidebarGroupLabel,
  ConfigSidebarGroupStatus,
  ConfigSidebarGroupSwitch,
  ConfigSidebarItem,
  ConfigSidebarList,
  ConfigSidebarText,
  ConfigStatusDot,
} from "../SettingsUi";

export function SkillSidebar({ skills }: { skills: SkillsController }) {
  const { t } = useI18n();

  const renderRow = (skill: Skill) => {
    const dormant = skill.disableModelInvocation;
    const key = skillUpdateKey(skill);
    return (
      <ConfigSidebarItem
        key={skill.filePath}
        active={!skills.addMode && skills.selected === skill.filePath}
        onClick={() => skills.select(skill.filePath)}
      >
        <ConfigStatusDot active={!dormant} />
        <ConfigSidebarText className={`is-grow${dormant ? " is-muted" : ""}`}>
          {skill.name}
        </ConfigSidebarText>
        {key && skills.updateStatuses[key]?.state === "update-available" && (
          <span title={t("i18n.updateAvailable")} className="skill-update-indicator">↑</span>
        )}
      </ConfigSidebarItem>
    );
  };

  return (
    <ConfigSidebar>
      <ConfigSidebarList>
        {skills.loading ? (
          <div className="config-sidebar-message">{t("i18n.loading")}</div>
        ) : skills.error ? (
          <div className="config-sidebar-message is-error">{skills.error}</div>
        ) : skills.skills.length === 0 ? (
          <div className="config-sidebar-message is-empty">{t("i18n.noSkills")}</div>
        ) : (
          skillGroups(skills.skills, t).map((group) => {
            const visible = group.skills.filter((skill) => !skill.disableModelInvocation).length;
            const allVisible = visible === group.skills.length;
            return (
              <div key={group.label} className="config-sidebar-group">
                <ConfigSidebarGroupLabel
                  aside={
                    <ConfigSidebarGroupSwitch
                      enabled={visible}
                      total={group.skills.length}
                      disabled={skills.busy}
                      loading={skills.bulkGroup === group.label}
                      label={t(allVisible ? "skills.groupSwitchOn" : "skills.groupSwitchOff", { group: group.label })}
                      onChange={(enabled) => void skills.setGroupSkills(group.label, group.skills, enabled)}
                    />
                  }
                >
                  {group.label}
                </ConfigSidebarGroupLabel>
                {skills.groupStatus?.group === group.label && <ConfigSidebarGroupStatus error={skills.groupStatus.error} />}
                {orderSkillsByDormancy(group.skills).map(renderRow)}
              </div>
            );
          })
        )}
      </ConfigSidebarList>
      <ConfigListAction onClick={skills.openAdd} active={skills.addMode}>
        {t("i18n.addSkill")}
      </ConfigListAction>
    </ConfigSidebar>
  );
}
