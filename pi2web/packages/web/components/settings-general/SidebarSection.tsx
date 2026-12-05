// Settings › General › Sidebar: whether the files sit below the sessions or in a tab of their own.
import { useI18n } from "@/hooks/useI18n";
import { setFilesPlacement, useFilesPlacement } from "@/hooks/useFilesPlacement";
import { ChoiceRow } from "./ChoiceRow";

export function SidebarSection() {
  const { t } = useI18n();
  const filesPlacement = useFilesPlacement();
  return (
    <section className="settings-general-section">
      <h3 className="settings-general-heading">{t("settings.sidebar")}</h3>
      <div className="settings-chat-options">
        <ChoiceRow
          label={t("settings.filesPlacement")}
          name="files-placement"
          value={filesPlacement}
          options={[
            { value: "below", label: t("settings.filesPlacementBelow") },
            { value: "tab", label: t("settings.filesPlacementTab") },
          ]}
          describedBy="settings-files-placement-description"
          onChange={setFilesPlacement}
        />
      </div>
      <p id="settings-files-placement-description" className="settings-general-description">{t("settings.filesPlacementDescription")}</p>
    </section>
  );
}
