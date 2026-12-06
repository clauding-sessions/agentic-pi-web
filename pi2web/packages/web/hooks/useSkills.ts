// Settings › Skills' state: the skills pi loads for a folder, the selection,
// the prompt switches (one skill or a whole group), and update checks and
// updates of skills installed from skills.sh.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { SkillInfo as Skill, SkillsResponse, SkillUpdateResult } from "@/lib/api-types";
import { checkSkillUpdates, readSkills, setSkillModelInvocation, setSkillsModelInvocation, updateSkill } from "@/lib/api/skills";
import type { ProjectTrustStatus } from "@pi2web/shared/mcp-api-types";
import { errorMessage } from "@/lib/errors";
import { getLastSettingsSelection, setLastSettingsSelection } from "@/lib/settings/settings-navigation";
import { projectTrustReloadKey } from "@/lib/settings/settings-ui";
import { applySkillToggleResults, initialSkillPath, installedPackages, installUpdateKey, skillsToSwitch, skillUpdateKey } from "@/lib/settings/skills";
import { useI18n } from "./useI18n";

const without = (set: ReadonlySet<string>, keys: readonly string[]) => {
  const next = new Set(set);
  for (const key of keys) next.delete(key);
  return next;
};

export function useSkills({ cwd, trust }: {
  cwd: string;
  /** The page's trust status for `cwd`; a new decision loads the list again. */
  trust?: ProjectTrustStatus | null;
}) {
  const { t } = useI18n();
  const [skills, setSkills] = useState<Skill[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(() => getLastSettingsSelection("skills", cwd));
  /** Skills whose prompt switch is being saved, by file path. */
  const [toggling, setToggling] = useState<Set<string>>(new Set());
  const [saveError, setSaveError] = useState<string | null>(null);
  // The group switch that is running, and what the last one left undone.
  const [bulkGroup, setBulkGroup] = useState<string | null>(null);
  const [groupStatus, setGroupStatus] = useState<{ group: string; error: string } | null>(null);
  const [addMode, setAddMode] = useState(false);
  const [updateStatuses, setUpdateStatuses] = useState<Record<string, SkillUpdateResult>>({});
  const [checkingUpdates, setCheckingUpdates] = useState<Set<string>>(new Set());
  const [checkingAll, setCheckingAll] = useState(false);
  const [updatingSkill, setUpdatingSkill] = useState<string | null>(null);
  const [updateError, setUpdateError] = useState<string | null>(null);
  const [projectResourcesLoaded, setProjectResourcesLoaded] = useState(true);
  const [diagnostics, setDiagnostics] = useState<SkillsResponse["diagnostics"]>([]);

  const loadSkills = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await readSkills(cwd);
      const list = data.skills ?? [];
      setSkills(list);
      setProjectResourcesLoaded(data.projectResourcesLoaded ?? true);
      setDiagnostics(data.diagnostics ?? []);
      setSelected((current) => (current && list.some((skill) => skill.filePath === current) ? current : initialSkillPath(list)));
    } catch (cause) {
      setError(String(cause));
    } finally {
      setLoading(false);
    }
  }, [cwd]);

  useEffect(() => {
    setUpdateStatuses({});
    setUpdateError(null);
    void loadSkills();
  }, [cwd]); // eslint-disable-line react-hooks/exhaustive-deps

  // Whether the project's skills load follows its trust, which can change while
  // this section stays mounted (hidden) in Settings: trusting from Settings ›
  // MCP. A new decision loads the list again in place, keeping the selection and
  // any update checks; the first load is the effect above.
  const trustKey = projectTrustReloadKey(trust);
  const loadedTrustKeyRef = useRef(trustKey);
  useEffect(() => {
    if (loadedTrustKeyRef.current === trustKey) return;
    loadedTrustKeyRef.current = trustKey;
    void loadSkills();
  }, [trustKey, loadSkills]);

  useEffect(() => {
    if (selected) setLastSettingsSelection("skills", selected, cwd);
  }, [cwd, selected]);

  const select = useCallback((filePath: string) => {
    setSelected(filePath);
    setAddMode(false);
  }, []);

  const openAdd = useCallback(() => setAddMode(true), []);

  /** One skill's update check, or every installed skill's without one. */
  const checkForUpdates = useCallback(async (skill?: Skill) => {
    const targets = skill ? [skill] : skills.filter((item) => Boolean(item.install));
    const keys = targets.map(skillUpdateKey).filter((key): key is string => Boolean(key));
    if (keys.length === 0) return;
    setUpdateError(null);
    setCheckingUpdates((current) => new Set([...current, ...keys]));
    if (!skill) setCheckingAll(true);
    try {
      const updates = await checkSkillUpdates(cwd, skill?.install?.package, skill?.install?.scope);
      setUpdateStatuses((current) => ({
        ...current,
        ...Object.fromEntries(updates.map((update) => [installUpdateKey(update), update])),
      }));
    } catch (cause) {
      setUpdateError(errorMessage(cause));
    } finally {
      setCheckingUpdates((current) => without(current, keys));
      if (!skill) setCheckingAll(false);
    }
  }, [cwd, skills]);

  const update = useCallback(async (skill: Skill) => {
    const install = skill.install;
    if (!install) return;
    const key = installUpdateKey(install);
    setUpdatingSkill(key);
    setUpdateError(null);
    try {
      const updated = await updateSkill(cwd, install.package, install.scope);
      await loadSkills();
      const versionHash = updated?.install?.versionHash;
      setUpdateStatuses((current) => ({
        ...current,
        [key]: { package: install.package, scope: install.scope, state: "up-to-date", currentVersion: versionHash, latestVersion: versionHash },
      }));
    } catch (cause) {
      setUpdateError(errorMessage(cause));
    } finally {
      setUpdatingSkill(null);
    }
  }, [cwd, loadSkills]);

  const toggle = useCallback(async (skill: Skill) => {
    const disableModelInvocation = !skill.disableModelInvocation;
    setToggling((current) => new Set(current).add(skill.filePath));
    setSaveError(null);
    setGroupStatus(null);
    try {
      const { ok, status, data } = await setSkillModelInvocation(skill.filePath, disableModelInvocation);
      if (!ok || data.error) {
        setSaveError(data.error ?? `HTTP ${status}`);
        return;
      }
      setSkills((current) => current.map((item) => (item.filePath === skill.filePath ? { ...item, disableModelInvocation } : item)));
    } catch (cause) {
      setSaveError(String(cause));
    } finally {
      setToggling((current) => without(current, [skill.filePath]));
    }
  }, []);

  // One PATCH for the whole group: each file is edited on its own and
  // reported separately, so the skills the route refuses keep their state and
  // are named under the group heading while the rest switch.
  const setGroupSkills = useCallback(async (group: string, groupSkills: Skill[], enabled: boolean) => {
    const targets = skillsToSwitch(groupSkills, enabled);
    if (targets.length === 0) return;
    const filePaths = targets.map((skill) => skill.filePath);
    const disableModelInvocation = !enabled;
    setToggling((current) => new Set([...current, ...filePaths]));
    setBulkGroup(group);
    setSaveError(null);
    setGroupStatus(null);
    try {
      const results = await setSkillsModelInvocation(filePaths, disableModelInvocation);
      setSkills((current) => applySkillToggleResults(current, results, disableModelInvocation));
      const failures = results.filter((result) => result.error);
      if (failures.length > 0) {
        const names = new Map(targets.map((skill) => [skill.filePath, skill.name]));
        setGroupStatus({
          group,
          error: [
            t("skills.bulkFailed", { count: failures.length, total: results.length }),
            ...failures.map((failure) => `${names.get(failure.filePath) ?? failure.filePath}: ${failure.error}`),
          ].join("\n"),
        });
      }
    } catch (cause) {
      setGroupStatus({ group, error: errorMessage(cause) });
    } finally {
      setBulkGroup(null);
      setToggling((current) => without(current, filePaths));
    }
  }, [t]);

  const installed = useMemo(() => ({
    global: installedPackages(skills, "global"),
    project: installedPackages(skills, "project"),
  }), [skills]);

  return {
    skills,
    loading,
    error,
    selected,
    selectedSkill: skills.find((skill) => skill.filePath === selected) ?? null,
    addMode,
    toggling,
    saveError,
    bulkGroup,
    groupStatus,
    /** Something runs: the group switches wait for it. */
    busy: loading || toggling.size > 0 || updatingSkill !== null,
    updateStatuses,
    availableUpdateCount: Object.values(updateStatuses).filter((status) => status.state === "update-available").length,
    checkingUpdates,
    checkingAll,
    updatingSkill,
    updateError,
    projectResourcesLoaded,
    /** pi's diagnostics of the skill files, and packages not installed yet. */
    diagnostics,
    /** The packages each scope's skills came from (the add pane marks them installed). */
    installedPackages: installed,
    select,
    openAdd,
    loadSkills,
    checkForUpdates,
    update,
    toggle,
    setGroupSkills,
  };
}

export type SkillsController = ReturnType<typeof useSkills>;
