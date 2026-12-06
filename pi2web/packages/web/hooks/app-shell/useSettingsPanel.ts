// Settings over the page: which section it opens on, and whether a phone starts on its list of
// sections. Closing it reloads the model lists, which Settings may have changed.

import { useCallback, useState } from "react";
import { getLastSettingsSection, type SettingsSection } from "@/lib/settings/settings-navigation";

export function useSettingsPanel() {
  const [settingsSection, setSettingsSection] = useState<SettingsSection | null>(null);
  // The plain Settings button opens a phone's Settings on its list of sections; shortcuts open theirs.
  const [settingsOpenAtHome, setSettingsOpenAtHome] = useState(false);
  const [modelsRefreshKey, setModelsRefreshKey] = useState(0);
  // The composer opens Settings too: a bare /mcp opens Settings › MCP (useAgentSession).
  const openSettingsSection = useCallback((section: SettingsSection) => {
    setSettingsOpenAtHome(false);
    setSettingsSection(section);
  }, []);
  // The sidebar's Settings button: the section last open for this project.
  const openSettings = useCallback((projectCwd: string | null) => {
    setSettingsOpenAtHome(true);
    setSettingsSection(getLastSettingsSection(projectCwd));
  }, []);
  const closeSettings = useCallback(() => {
    setSettingsSection(null);
    setModelsRefreshKey((key) => key + 1);
  }, []);
  const refreshModels = useCallback(() => setModelsRefreshKey((key) => key + 1), []);
  return { settingsSection, settingsOpenAtHome, modelsRefreshKey, openSettingsSection, openSettings, closeSettings, refreshModels };
}
