// Settings › Agents: the profiles of a folder, the one selected, and the draft
// the editor changes until it is saved.
import { useCallback, useEffect, useMemo, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import { deleteProfile, readProfiles, saveProfile, setProfileEnabled } from "@/lib/api/subagents";
import {
  duplicateProfileName,
  editableProfile,
  EMPTY_PROFILE,
  isTogglableScope,
  isWritableScope,
  newProfileName,
  profileKey,
  type EditableProfile,
  type EditorMode,
} from "@/lib/agents/agent-profiles";
import { errorMessage } from "@/lib/errors";
import { getLastSettingsSelection, setLastSettingsSelection } from "@/lib/settings/settings-navigation";
import type { SubagentProfile, SubagentWritableScope } from "@/lib/agents/subagents";

export function useAgentProfiles(cwd: string) {
  const { t } = useI18n();
  const [profiles, setProfiles] = useState<SubagentProfile[]>([]);
  const [selectedKey, setSelectedKey] = useState<string | null>(() => getLastSettingsSelection("agents", cwd));
  const [draft, setDraft] = useState<EditableProfile>(EMPTY_PROFILE);
  const [mode, setMode] = useState<EditorMode>("view");
  const [targetScope, setTargetScope] = useState<SubagentWritableScope>("global");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [savedOk, setSavedOk] = useState(false);
  const [toggling, setToggling] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const selected = useMemo(
    () => profiles.find((profile) => profileKey(profile) === selectedKey) ?? null,
    [profiles, selectedKey],
  );

  /** Shows `profile` in the editor: its own fields, editable when its file can be written. */
  const show = useCallback((profile: SubagentProfile) => {
    setSelectedKey(profileKey(profile));
    setDraft(editableProfile(profile));
    setMode(isWritableScope(profile.scope) ? "edit" : "view");
    if (isWritableScope(profile.scope)) setTargetScope(profile.scope);
  }, []);

  const loadProfiles = useCallback(async (preferredKey?: string) => {
    setLoading(true);
    setError(null);
    try {
      const next = await readProfiles(cwd);
      setProfiles(next);
      const rememberedKey = preferredKey ?? getLastSettingsSelection("agents", cwd);
      const chosen = next.find((profile) => profileKey(profile) === rememberedKey)
        ?? next.find((profile) => profile.scope === "project")
        ?? next.find((profile) => profile.scope === "global")
        ?? next[0]
        ?? null;
      if (chosen) show(chosen);
      else setSelectedKey(null);
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setLoading(false);
    }
  }, [cwd, show]);

  useEffect(() => {
    void loadProfiles();
  }, [loadProfiles]);

  useEffect(() => {
    if (selectedKey) setLastSettingsSelection("agents", selectedKey, cwd);
  }, [cwd, selectedKey]);

  const selectProfile = (profile: SubagentProfile) => {
    show(profile);
    setError(null);
  };

  const beginCreate = () => {
    const name = newProfileName(profiles);
    setSelectedKey(null);
    setDraft({ ...EMPTY_PROFILE, name, displayName: name });
    setMode("create");
    setTargetScope("global");
    setError(null);
  };

  const beginDuplicate = () => {
    if (!selected) return;
    setSelectedKey(null);
    setDraft({
      ...editableProfile(selected),
      name: duplicateProfileName(selected.name, profiles),
      displayName: t("agents.copyName", { name: selected.displayName }),
    });
    setMode("create");
    setTargetScope(isWritableScope(selected.scope) ? selected.scope : "global");
    setError(null);
  };

  const update = <K extends keyof EditableProfile>(key: K, value: EditableProfile[K]) => {
    setDraft((current) => ({ ...current, [key]: value }));
  };

  const save = async () => {
    setSaving(true);
    setError(null);
    setSavedOk(false);
    try {
      const saved = await saveProfile(cwd, targetScope, draft);
      await loadProfiles(profileKey(saved));
      setSavedOk(true);
      setTimeout(() => setSavedOk(false), 2000);
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setSaving(false);
    }
  };

  const remove = async () => {
    if (!selected || !isWritableScope(selected.scope)) return;
    if (!window.confirm(t("agents.deleteConfirm", { name: selected.displayName }))) return;
    setSaving(true);
    setError(null);
    try {
      await deleteProfile(cwd, selected.scope, selected.name);
      await loadProfiles();
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setSaving(false);
    }
  };

  /** A new profile only changes its draft; a saved one is switched on the server at once. */
  const toggleEnabled = async (enabled: boolean) => {
    if (mode === "create") {
      update("enabled", enabled);
      return;
    }
    if (!selected || !isTogglableScope(selected.scope)) return;
    setToggling(true);
    setError(null);
    try {
      const saved = await setProfileEnabled(cwd, selected.scope, selected.name, enabled);
      setProfiles((current) => current.map((profile) => profileKey(profile) === profileKey(saved) ? saved : profile));
      setDraft((current) => ({ ...current, enabled: saved.enabled }));
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setToggling(false);
    }
  };

  return {
    profiles, selected, selectedKey, draft, mode, targetScope, setTargetScope,
    loading, saving, savedOk, toggling, error,
    selectProfile, beginCreate, beginDuplicate, update, save, remove, toggleEnabled,
  };
}
