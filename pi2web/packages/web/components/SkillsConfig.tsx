// Settings › Skills: the skills pi loads for the folder, their prompt
// switches, and installing from skills.sh. State and changes are
// hooks/useSkills.ts; this panel lays out the list, the selected skill or the
// add pane, and the footer.
import type { ProjectTrustStatus } from "@pi2web/shared/mcp-api-types";
import { useI18n } from "@/hooks/useI18n";
import { useSkills } from "@/hooks/useSkills";
import { shortenPath } from "@/lib/files/display-path";
import { skillDiagnosticText, skillUpdateKey } from "@/lib/settings/skills";
import { ConfigDetail, ConfigDetailStack, ConfigEmptyState, ConfigFooter, ConfigPanelShell, ConfigSplitView } from "./SettingsUi";
import { ConfigButton, ConfigFooterStatus, ConfigTrustNotice } from "./settings-ui/ConfigControls";
import { AddSkillPanel } from "./skills/AddSkillPanel";
import { SkillDetail } from "./skills/SkillDetail";
import { SkillSidebar } from "./skills/SkillSidebar";

export function SkillsConfig({
  cwd,
  onClose,
  embedded = false,
  trust,
}: {
  cwd: string;
  onClose: () => void;
  embedded?: boolean;
  /** The page's trust status for `cwd`; a new decision loads the list again. */
  trust?: ProjectTrustStatus | null;
}) {
  const { t } = useI18n();
  const skills = useSkills({ cwd, trust });
  const { selectedSkill, availableUpdateCount } = skills;
  const selectedUpdateKey = selectedSkill ? skillUpdateKey(selectedSkill) : null;

  return (
    <ConfigPanelShell embedded={embedded} title={t("common.skills")} subtitle={shortenPath(cwd)} closeLabel={t("i18n.close")} onClose={onClose}>
      {!skills.projectResourcesLoaded && <ConfigTrustNotice message={t("trust.skillsNotLoaded")} />}

      <ConfigSplitView>
        <SkillSidebar skills={skills} />
        <ConfigDetail>
          <ConfigDetailStack className="is-fill">
            {skills.addMode ? (
              <AddSkillPanel
                cwd={cwd}
                projectResourcesLoaded={skills.projectResourcesLoaded}
                installedPackages={skills.installedPackages}
                onInstalled={() => void skills.loadSkills()}
              />
            ) : skills.loading ? null : selectedSkill ? (
              <SkillDetail
                key={selectedSkill.filePath}
                skill={selectedSkill}
                cwd={cwd}
                onToggle={skills.toggle}
                toggling={skills.toggling.has(selectedSkill.filePath)}
                saveError={skills.saveError}
                updateStatus={selectedUpdateKey ? skills.updateStatuses[selectedUpdateKey] : undefined}
                checkingUpdate={selectedUpdateKey ? skills.checkingUpdates.has(selectedUpdateKey) : false}
                updating={selectedUpdateKey !== null && skills.updatingSkill === selectedUpdateKey}
                updateError={skills.updateError}
                onCheckUpdate={() => void skills.checkForUpdates(selectedSkill)}
                onUpdate={() => void skills.update(selectedSkill)}
              />
            ) : (
              <ConfigEmptyState>{t("i18n.selectSkill")}</ConfigEmptyState>
            )}
          </ConfigDetailStack>
        </ConfigDetail>
      </ConfigSplitView>

      <ConfigFooter status={availableUpdateCount > 0 ? (
        <span style={{ fontSize: 12, color: "var(--warning)" }}>
          {availableUpdateCount}{" "}
          {availableUpdateCount === 1 ? t("i18n.update") : t("i18n.updates")}
        </span>
      ) : skills.diagnostics.length > 0 && (
        <ConfigFooterStatus
          tone={skills.diagnostics.some((d) => d.type === "error") ? "error" : "warning"}
          summary={skills.diagnostics.length === 1 ? t("plugins.diagnostic") : t("plugins.diagnostics", { count: skills.diagnostics.length })}
          details={skills.diagnostics.map(skillDiagnosticText)}
        />
      )}>
        {!embedded && <ConfigButton onClick={onClose}>{t("i18n.close")}</ConfigButton>}
        {skills.skills.some((skill) => Boolean(skill.install)) && (
          <ConfigButton variant="secondary" onClick={() => void skills.checkForUpdates()} disabled={skills.checkingAll || skills.updatingSkill !== null}>
            {skills.checkingAll ? t("i18n.checking") : t("i18n.checkUpdates")}
          </ConfigButton>
        )}
      </ConfigFooter>
    </ConfigPanelShell>
  );
}
