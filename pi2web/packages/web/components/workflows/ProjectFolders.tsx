"use client";

// [agentic-fork] Workflows › project folders (01-data-model.md §1, 12 §4): the folders whose
// `.pi/workflows/` the list reads, their trust, adding (optionally trusting) and forgetting one.

import { useEffect, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import { workflowApi, type WorkflowProjectFolder } from "@/lib/workflows/client/api";
import { WfIcon } from "./icons";

export function folderName(cwd: string): string {
  return cwd.split(/[\\/]/).filter(Boolean).pop() ?? cwd;
}

export function ProjectFolders({ onClose, onChanged }: { onClose: () => void; onChanged: (projects: WorkflowProjectFolder[]) => void }) {
  const { t } = useI18n();
  const [projects, setProjects] = useState<WorkflowProjectFolder[] | null>(null);
  const [suggestions, setSuggestions] = useState<string[]>([]);
  const [path, setPath] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    workflowApi.projects().then((body) => setProjects(body.projects)).catch((reason: unknown) => setError(reason instanceof Error ? reason.message : String(reason)));
    workflowApi.nodeOptions("projects", "pi.agent", {}).then((body) => setSuggestions(body.options.map((option) => option.value))).catch(() => undefined);
  }, []);

  const apply = async (action: () => Promise<{ projects: WorkflowProjectFolder[] }>) => {
    setBusy(true);
    setError(null);
    try {
      const body = await action();
      setProjects(body.projects);
      onChanged(body.projects);
      return true;
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
      return false;
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="wf-modal-backdrop" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <div className="wf-dialog wf-projects-dialog" role="dialog" aria-modal="true" aria-label={t("workflows.projects.title")}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.stopPropagation();
            onClose();
          }
        }}>
        <h2>{t("workflows.projects.title")}</h2>
        {projects === null && !error && <p className="wf-muted">{t("workflows.loading")}</p>}
        {projects !== null && projects.length === 0 && <p className="wf-muted">{t("workflows.projects.none")}</p>}
        {projects !== null && projects.length > 0 && (
          <ul className="wf-projects">
            {projects.map((project) => (
              <li key={project.cwd} className="wf-project-row">
                <span className="wf-project-main">
                  <span className="wf-project-name">{folderName(project.cwd)}</span>
                  <span className="wf-project-path" title={project.cwd}>{project.cwd}</span>
                </span>
                <span className="wf-muted">{t("workflows.projects.count", { count: project.workflows })}</span>
                {project.trusted
                  ? <span className="wf-badge">{t("workflows.projects.trusted")}</span>
                  : <button type="button" className="wf-btn wf-btn-small" disabled={busy} onClick={() => void apply(() => workflowApi.addProject(project.cwd, true))}>{t("workflows.projects.trust")}</button>}
                <button type="button" className="wf-icon-btn" disabled={busy} aria-label={t("workflows.projects.remove", { name: folderName(project.cwd) })} title={t("workflows.projects.remove", { name: folderName(project.cwd) })}
                  onClick={() => void apply(() => workflowApi.removeProject(project.cwd))}>
                  <WfIcon name="x" size={14} />
                </button>
              </li>
            ))}
          </ul>
        )}
        <form className="wf-row wf-project-add" onSubmit={(event) => {
          event.preventDefault();
          const cwd = path.trim();
          if (!cwd) return;
          void apply(() => workflowApi.addProject(cwd, true)).then((ok) => ok && setPath(""));
        }}>
          <input className="wf-input" list="wf-project-suggestions" value={path} onChange={(event) => setPath(event.target.value)}
            placeholder={t("workflows.projects.pathPlaceholder")} aria-label={t("workflows.projects.path")} />
          <datalist id="wf-project-suggestions">
            {suggestions.filter((entry) => !projects?.some((project) => project.cwd === entry)).map((entry) => <option key={entry} value={entry} />)}
          </datalist>
          <button type="submit" className="wf-btn wf-btn-primary" disabled={busy || !path.trim()}>{t("workflows.projects.addTrusted")}</button>
        </form>
        {error && <p className="wf-banner wf-banner-error" role="alert">{error}</p>}
        <div className="wf-row wf-dialog-actions">
          <span className="wf-spacer" />
          <button type="button" className="wf-btn" onClick={onClose}>{t("workflows.close")}</button>
        </div>
      </div>
    </div>
  );
}
