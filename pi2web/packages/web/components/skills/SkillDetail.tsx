// Settings › Skills, the detail pane: a skill's scope, path and prompt switch,
// its skills.sh source and version with the update check, and its instructions.
import { useI18n } from "@/hooks/useI18n";
import type { SkillInfo as Skill, SkillUpdateResult } from "@/lib/api-types";
import { displayPathWithin, shortenPath } from "@/lib/files/display-path";
import {
  ConfigDetailActions,
  ConfigDetailHeader,
  ConfigDetailHeaderInfo,
  ConfigDetailStack,
  ConfigField,
} from "../SettingsUi";
import { ConfigButton, ConfigSwitch } from "../settings-ui/ConfigControls";
import { ConfigScopeTag } from "../settings-ui/ConfigScope";
import { MarkdownBody } from "../MarkdownBody";
import { useSkillDocument } from "@/hooks/useSkillDocument";
import { shortVersion, skillScope, skillScopeLabel } from "@/lib/settings/skills";

export function SkillDetail({
  skill,
  cwd,
  onToggle,
  toggling,
  saveError,
  updateStatus,
  checkingUpdate,
  updating,
  updateError,
  onCheckUpdate,
  onUpdate,
}: {
  skill: Skill;
  cwd: string;
  onToggle: (skill: Skill) => void;
  toggling: boolean;
  saveError: string | null;
  updateStatus?: SkillUpdateResult;
  checkingUpdate: boolean;
  updating: boolean;
  updateError: string | null;
  onCheckUpdate: () => void;
  onUpdate: () => void;
}) {
  const { t } = useI18n();
  const label = skillScope(skill);
  const enabled = !skill.disableModelInvocation;
  const skillDocument = useSkillDocument(cwd, skill);

  return (
    <ConfigDetailStack>
      {/* Path + tag + toggle, with a stable status row below. */}
      <div className="skill-detail-heading">
        <ConfigDetailHeader>
          <ConfigDetailHeaderInfo>
            <ConfigScopeTag scope={label}>{skillScopeLabel(label, t)}</ConfigScopeTag>
            <span className="config-detail-path">
              {label === "project" ? displayPathWithin(skill.filePath, cwd) : shortenPath(skill.filePath)}
            </span>
          </ConfigDetailHeaderInfo>
          <ConfigDetailActions>
            <ConfigSwitch
              checked={enabled}
              loading={toggling}
              label={enabled ? t("i18n.visibleInPrompt") : t("i18n.hiddenFromPrompt")}
              onChange={() => onToggle(skill)}
            />
          </ConfigDetailActions>
        </ConfigDetailHeader>
        <div className="skill-detail-status-row">
          {!enabled && (
            <span style={{ fontSize: 11, color: "var(--text-dim)" }}>
              {t("i18n.hiddenButInvocable")}
            </span>
          )}
          {saveError && (
            <span style={{ fontSize: 12, color: "var(--danger)", overflowWrap: "anywhere" }}>
              {saveError}
            </span>
          )}
        </div>
      </div>

      {skill.install?.skillsShUrl && (
        <ConfigField label={t("config.source")}>
          <a
            href={skill.install.skillsShUrl}
            target="_blank"
            rel="noreferrer"
            title={skill.install.skillsShUrl}
            className="skill-source-link"
          >
            <span className="skill-source-link-text">
              {skill.install.skillsShUrl.replace(/^https?:\/\//, "")} ↗
            </span>
          </a>
        </ConfigField>
      )}

      {skill.install && (
        <ConfigField label={t("i18n.version")}>
          <div className="skill-version-row">
            <span className="skill-version-value">
              {shortVersion(updateStatus?.currentVersion ?? skill.install.versionHash, t("i18n.unknown"))}
            </span>
            {skill.install.canCheckForUpdates && (
              <ConfigButton
                size="small"
                onClick={onCheckUpdate}
                disabled={checkingUpdate || updating}
              >
                 {t("i18n.check")}
              </ConfigButton>
            )}
            {updateStatus?.state === "update-available" && (
              <span className="skill-version-value is-update">
                {shortVersion(updateStatus.latestVersion, t("i18n.unknown"))}
              </span>
            )}
            {(checkingUpdate ||
              (updateStatus && updateStatus.state !== "update-available")) && (
              <span
                className={`skill-update-status ${checkingUpdate
                  ? "is-checking"
                  : updateStatus?.state === "up-to-date"
                    ? "is-success"
                    : updateStatus?.state === "error"
                      ? "is-error"
                      : "is-muted"}`}
              >
                {checkingUpdate
                   ? t("i18n.checking")
                  : updateStatus?.state === "up-to-date"
                     ? t("i18n.upToDate")
                    : updateStatus?.state === "unsupported"
                         ? t("i18n.automaticChecksUnavailable")
                         : updateStatus?.message || t("i18n.checkFailed")}
              </span>
            )}
            {updateStatus?.state === "update-available" && (
              <ConfigButton
                variant="primary"
                size="small"
                onClick={onUpdate}
                disabled={updating || checkingUpdate}
              >
                 {updating ? t("i18n.updating") : t("i18n.update")}
              </ConfigButton>
            )}
          </div>
          {updateError && (
            <span style={{ fontSize: 12, color: "var(--danger)" }}>{updateError}</span>
          )}
        </ConfigField>
      )}

      <ConfigField label={t("config.name")}>
        <span className="skill-name-value">
          {skill.name}
        </span>
      </ConfigField>

      <ConfigField label={t("i18n.description")}>
        <span className="skill-description">
          {skill.description}
        </span>
      </ConfigField>

      <ConfigField label={t("skills.instructions")} ref={skillDocument.containerRef}>
        {skillDocument.nested && (
          <ConfigDetailHeader>
            <ConfigDetailHeaderInfo>
              <ConfigButton size="small" onClick={skillDocument.goBack}>
                {t("skills.documentBack")}
              </ConfigButton>
              <span className="config-detail-path" title={skillDocument.documentPath}>{skillDocument.documentPath}</span>
            </ConfigDetailHeaderInfo>
          </ConfigDetailHeader>
        )}
        {skillDocument.error ? (
          <span role="alert" className="skill-instructions-status is-error">{skillDocument.error}</span>
        ) : skillDocument.instructions === null ? (
          <span role="status" className="skill-instructions-status">{t("i18n.loading")}</span>
        ) : skillDocument.instructions ? (
          <MarkdownBody className="skill-instructions" cwd={[skill.baseDir, ...skillDocument.documentPath.split("/").slice(0, -1)].join("/")} onNavigateLink={skillDocument.openLink}>
            {skillDocument.instructions}
          </MarkdownBody>
        ) : (
          <span className="skill-instructions-status">{t("skills.noInstructions")}</span>
        )}
      </ConfigField>
    </ConfigDetailStack>
  );
}
