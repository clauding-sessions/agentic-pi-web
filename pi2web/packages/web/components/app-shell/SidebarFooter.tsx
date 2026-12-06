import { SettingsSectionIcon } from "@/components/SettingsSectionIcon";
import { useI18n } from "@/hooks/useI18n";
import { settingsSectionRequiresProject, type SettingsSection } from "@/lib/settings/settings-navigation";

const FOOTER_SECTIONS = [
  ["models", "common.models"],
  ["skills", "common.skills"],
] as const;

// The sidebar's foot: Models and Skills (both need a project), and Settings.
export function SidebarFooter({ projectCwd, onOpenSection, onOpenSettings }: {
  projectCwd: string | null;
  onOpenSection: (section: SettingsSection) => void;
  onOpenSettings: () => void;
}) {
  const { t: translate } = useI18n();
  return (
    <div className="pw-sidebar-footer" style={{ padding: "8px", flexShrink: 0, display: "flex", justifyContent: "space-between", gap: 4 }}>
      {FOOTER_SECTIONS.map(([section, labelKey]) => {
        const label = translate(labelKey);
        const disabled = settingsSectionRequiresProject(section) && !projectCwd;
        return (
          <button
            key={section}
            type="button"
            onClick={() => onOpenSection(section)}
            disabled={disabled}
            title={disabled ? translate("settings.projectRequired") : label}
            aria-label={label}
            style={{
              flex: 1, display: "flex", alignItems: "center", justifyContent: "center", gap: 6,
              height: 32, padding: 0, background: "none", border: "none",
              borderRadius: 9, color: "var(--text-muted)", cursor: disabled ? "default" : "pointer",
              fontSize: 12, opacity: disabled ? 0.35 : 1,
              transition: "background 0.12s, color 0.12s",
            }}
            onMouseEnter={(event) => { if (!disabled) { event.currentTarget.style.background = "var(--bg-hover)"; event.currentTarget.style.color = "var(--text)"; } }}
            onMouseLeave={(event) => { event.currentTarget.style.background = "none"; event.currentTarget.style.color = "var(--text-muted)"; }}
          >
            <SettingsSectionIcon section={section} size={14} strokeWidth={2} />
            <span>{label}</span>
          </button>
        );
      })}
      <button
        type="button"
        onClick={onOpenSettings}
        title={translate("common.settings")}
        aria-label={translate("common.settings")}
        style={{
          flex: 1, display: "flex", alignItems: "center", justifyContent: "center", gap: 6,
          height: 32, padding: 0, background: "none", border: "none",
          borderRadius: 9, color: "var(--text-muted)", cursor: "pointer",
          fontSize: 12, transition: "background 0.12s, color 0.12s",
        }}
        onMouseEnter={(event) => { event.currentTarget.style.background = "var(--bg-hover)"; event.currentTarget.style.color = "var(--text)"; }}
        onMouseLeave={(event) => { event.currentTarget.style.background = "none"; event.currentTarget.style.color = "var(--text-muted)"; }}
      >
        <SettingsSectionIcon section="general" size={14} strokeWidth={2} />
        <span>{translate("common.settings")}</span>
      </button>
    </div>
  );
}
