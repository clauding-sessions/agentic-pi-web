// Settings › Sandbox (T8.1): which projects start new sessions sandboxed, and
// the folders a sandboxed session's tools may read or write besides the
// project (GET/PUT /api/sandbox/settings), and whether tools that run outside
// the sandbox (other extensions', MCP) are asked about first (T8.1/1). Tool
// folders found in the home are offered with one click, and the sensitive
// places in granted folders can be freed one by one (T8.1/3, T8.1/8,
// SandboxSensitivePlaces); a folder can be typed or browsed to (T8.1/10). A
// folder that weakens the sandbox (the home, freed start files or service
// sockets, system folders written) is marked.
import { useEffect, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import { errorMessage } from "@/lib/errors";
import {
  cleanedSandboxSettings,
  folderWarning,
  freedPlaces,
  type FolderAccess,
  type GrantedFolder,
  type ProjectSandbox,
  type SandboxSettings,
  type SandboxSettingsResponse,
} from "@/lib/settings/sandbox";
import { readSandboxSettings, saveSandboxSettings } from "@/lib/api/sandbox";
import { BrowseFolderButton } from "./BrowseFolderButton";
import { SandboxSensitivePlaces } from "./SandboxSensitivePlaces";
import { ConfigButton, ConfigSwitch } from "./settings-ui/ConfigControls";

const ACCESS: readonly FolderAccess[] = ["read", "write"];

export function SandboxConfig({ cwd }: { cwd: string | null }) {
  const { t } = useI18n();
  const [loaded, setLoaded] = useState<SandboxSettingsResponse | null>(null);
  const [draft, setDraft] = useState<SandboxSettings | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    readSandboxSettings(controller.signal)
      .then((body) => {
        setLoaded(body);
        setDraft(body.settings);
      })
      .catch((cause: unknown) => !controller.signal.aborted && setError(errorMessage(cause)));
    return () => controller.abort();
  }, []);

  const save = async () => {
    if (!draft) return;
    setSaving(true);
    setError(null);
    try {
      const body = await saveSandboxSettings(cleanedSandboxSettings(draft));
      setLoaded(body);
      setDraft(body.settings);
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setSaving(false);
    }
  };

  const update = (next: Partial<SandboxSettings>) => setDraft((current) => (current ? { ...current, ...next } : current));
  const updateProject = (index: number, next: Partial<ProjectSandbox>) => draft && update({ projects: draft.projects.map((project, i) => (i === index ? { ...project, ...next } : project)) });
  const updateFolder = (index: number, next: Partial<GrantedFolder>) => draft && update({ folders: draft.folders.map((folder, i) => (i === index ? { ...folder, ...next } : folder)) });
  const dirty = draft !== null && loaded !== null && JSON.stringify(cleanedSandboxSettings(draft)) !== JSON.stringify(loaded.settings);
  const projectListed = cwd !== null && draft?.projects.some((project) => project.path === cwd);
  const freed = draft && loaded ? freedPlaces(draft, loaded.sensitive) : [];
  const suggestions = loaded?.suggestions.filter((path) => !draft?.folders.some((folder) => folder.path === path)) ?? [];
  const shownPath = (path: string) => (loaded && path.startsWith(`${loaded.home}/`) ? `~${path.slice(loaded.home.length)}` : path);

  return (
    <div className="settings-general">
      {loaded && !loaded.available.ok && <p role="alert" className="settings-general-error">{t("sandbox.unavailableHere", { reason: loaded.available.reason ?? "" })}</p>}
      {loaded?.unreadable && <p role="alert" className="settings-general-error">{t("sandbox.unreadable")}</p>}

      <section className="settings-general-section">
        <div className="settings-chat-options">
          <div className="settings-chat-option settings-chat-switch-option">
            <span>{t("sandbox.askOutsideTools")}</span>
            <ConfigSwitch
              checked={draft ? draft.outsideTools !== "allow" : true}
              loading={draft === null && !error}
              label={t("sandbox.askOutsideTools")}
              onChange={(ask) => update({ outsideTools: ask ? "ask" : "allow" })}
            />
          </div>
        </div>
      </section>

      <section className="settings-general-section">
        <h3 className="settings-general-heading">{t("sandbox.projects")}</h3>
        <p className="settings-general-description">{t("sandbox.projectsDescription")}</p>
        <div className="sandbox-rows" role="table" aria-label={t("sandbox.projects")}>
          {draft?.projects.map((project, index) => (
            <div key={index} className="sandbox-row sandbox-project" role="row">
              <input className="sandbox-path" value={project.path} aria-label={t("sandbox.projectPath")} placeholder={t("sandbox.projectPath")} onChange={(event) => updateProject(index, { path: event.target.value })} />
              <label className="sandbox-switch">
                <span>{t("sandbox.title")}</span>
                <ConfigSwitch checked={project.enabled} label={t("sandbox.title")} onChange={(enabled) => updateProject(index, { enabled })} />
              </label>
              <label className="sandbox-switch">
                <span>{t("sandbox.network")}</span>
                <ConfigSwitch checked={project.network} disabled={!project.enabled} label={t("sandbox.network")} onChange={(network) => updateProject(index, { network })} />
              </label>
              <ConfigButton size="small" variant="ghost" aria-label={t("sandbox.removeProject")} title={t("sandbox.removeProject")} onClick={() => update({ projects: draft.projects.filter((_, i) => i !== index) })}>×</ConfigButton>
            </div>
          ))}
        </div>
        {cwd && !projectListed && (
          <div className="permissions-actions">
            <ConfigButton size="small" disabled={draft === null} onClick={() => draft && update({ projects: [...draft.projects, { path: cwd, enabled: true, network: false }] })}>{t("sandbox.addProject")}</ConfigButton>
          </div>
        )}
      </section>

      <section className="settings-general-section">
        <h3 className="settings-general-heading">{t("sandbox.folders")}</h3>
        <p className="settings-general-description">{t("sandbox.foldersDescription")}</p>
        <div className="sandbox-rows" role="table" aria-label={t("sandbox.folders")}>
          {draft?.folders.map((folder, index) => {
            const warning = loaded ? folderWarning(folder, loaded.home, freed) : undefined;
            return (
              <div key={index} className="sandbox-folder" role="row">
                <div className="sandbox-row sandbox-folder-browse">
                  <input className="sandbox-path" value={folder.path} aria-label={t("sandbox.folderPath")} placeholder={t("sandbox.folderPath")} onChange={(event) => updateFolder(index, { path: event.target.value })} />
                  <BrowseFolderButton initialPath={folder.path} onPick={(path) => updateFolder(index, { path })} />
                  <select value={folder.access} aria-label={t("sandbox.access")} onChange={(event) => updateFolder(index, { access: event.target.value as FolderAccess })}>
                    {ACCESS.map((access) => <option key={access} value={access}>{t(`sandbox.access.${access}`)}</option>)}
                  </select>
                  <input className="sandbox-path" value={folder.project ?? ""} aria-label={t("sandbox.folderProject")} placeholder={t("sandbox.allProjects")} onChange={(event) => updateFolder(index, { project: event.target.value })} />
                  <ConfigButton size="small" variant="ghost" aria-label={t("sandbox.removeFolder")} title={t("sandbox.removeFolder")} onClick={() => update({ folders: draft.folders.filter((_, i) => i !== index) })}>×</ConfigButton>
                </div>
                {warning && <p className="sandbox-warning">{t(`sandbox.warning.${warning}`)}</p>}
              </div>
            );
          })}
        </div>
        <div className="permissions-actions">
          <ConfigButton size="small" disabled={draft === null} onClick={() => draft && update({ folders: [...draft.folders, { path: "", access: "read" }] })}>{t("sandbox.addFolder")}</ConfigButton>
          {suggestions.map((path) => (
            <ConfigButton key={path} size="small" variant="ghost" className="sandbox-suggestion" title={t("sandbox.suggestion", { path })} onClick={() => draft && update({ folders: [...draft.folders, { path, access: "read" }] })}>
              + {shownPath(path)}
            </ConfigButton>
          ))}
        </div>
      </section>

      {draft && loaded && (
        <SandboxSensitivePlaces sensitive={loaded.sensitive} folders={draft.folders} freed={draft.writableSensitive ?? []} home={loaded.home} onChange={(writableSensitive) => update({ writableSensitive })} />
      )}

      <div className="permissions-actions">
        <ConfigButton size="small" variant="primary" disabled={!dirty || saving} onClick={() => void save()}>{t("sandbox.save")}</ConfigButton>
      </div>
      {error && <p role="alert" className="settings-general-error">{error}</p>}
    </div>
  );
}
