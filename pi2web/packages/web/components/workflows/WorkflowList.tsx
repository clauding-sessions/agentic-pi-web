// [agentic-fork] Overview › Workflows (09-ui.md §2.1): search (`/` focuses it), sort, rows with tags,
// update time, trigger icons, last run and 7-day cost, the Active switch; menu with open,
// duplicate, export, delete. A failed activation shows as a toast with a link into the editor.

import { Link } from "@/lib/router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import { formatRelativeTime } from "@/lib/i18n/format";
import { workflowApi, WorkflowApiError, type WorkflowListItem, type WorkflowProjectFolder } from "@/lib/workflows/client/api";
import type { Issue } from "@/lib/workflows/types";
import { ActiveToggle } from "./ActiveToggle";
import { useWorkflows } from "./WorkflowsApp";
import { ExecutionStatusBadge } from "./StatusBadge";
import { formatCost } from "@/lib/workflows/client/format";
import { NodeTypeIcon, WfIcon } from "./icons";
import { folderName, ProjectFolders } from "./ProjectFolders";

type Sort = "updated" | "name" | "lastRun";

export function WorkflowList() {
  const { t, locale } = useI18n();
  const { navigate, typesByName } = useWorkflows();
  const [items, setItems] = useState<WorkflowListItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [activeFilter, setActiveFilter] = useState<"all" | "active" | "inactive">("all");
  const [sort, setSort] = useState<Sort>("updated");
  const [menu, setMenu] = useState<string | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const [toast, setToast] = useState<{ id: string; name: string; message: string } | null>(null);
  // "all", "global" or a project folder (01 §1).
  const [location, setLocation] = useState<string>("all");
  const [projects, setProjects] = useState<WorkflowProjectFolder[]>([]);
  const [foldersOpen, setFoldersOpen] = useState(false);
  const newHref = (builder: boolean) => {
    const search = new URLSearchParams();
    if (builder) search.set("builder", "1");
    if (location !== "all" && location !== "global") search.set("project", location);
    return `/workflows/new${search.size ? `?${search}` : ""}`;
  };

  const toggleActive = async (item: WorkflowListItem, next: boolean) => {
    try {
      const { activation } = await workflowApi.activate(item.id, next);
      setItems((current) => current?.map((entry) => (entry.id === item.id ? { ...entry, active: activation.active } : entry)) ?? current);
      setToast(null);
    } catch (reason) {
      const issues = reason instanceof WorkflowApiError ? (reason.details as { issues?: Issue[] } | undefined)?.issues : undefined;
      setToast({ id: item.id, name: item.name, message: issues?.[0]?.message ?? (reason instanceof Error ? reason.message : String(reason)) });
    }
  };

  const load = useCallback(() => {
    workflowApi.list({ sort })
      .then((body) => {
        setItems(body.items);
        setError(null);
      })
      .catch((reason: unknown) => setError(reason instanceof Error ? reason.message : String(reason)));
  }, [sort]);

  useEffect(load, [load]);
  useEffect(() => {
    workflowApi.projects().then((body) => setProjects(body.projects)).catch(() => undefined);
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const tag = (event.target as HTMLElement | null)?.tagName;
      if (event.key === "/" && tag !== "INPUT" && tag !== "TEXTAREA") {
        event.preventDefault();
        searchRef.current?.focus();
      }
      if (event.key === "Escape") setMenu(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const shown = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const list = (items ?? [])
      .filter((item) => activeFilter === "all" || (activeFilter === "active") === item.active)
      .filter((item) => location === "all" || (location === "global" ? item.scope !== "project" : item.scope === "project" && item.projectCwd === location))
      .filter((item) => !needle || item.name.toLowerCase().includes(needle) || item.tags.some((tag) => tag.toLowerCase().includes(needle)));
    if (sort === "name") return [...list].sort((left, right) => left.name.localeCompare(right.name));
    if (sort === "lastRun") return [...list].sort((left, right) => (right.lastExecution?.startedAt ?? "").localeCompare(left.lastExecution?.startedAt ?? ""));
    return list;
  }, [items, query, sort, activeFilter, location]);

  const act = async (action: "duplicate" | "export" | "delete", item: WorkflowListItem) => {
    setMenu(null);
    try {
      if (action === "duplicate") {
        await workflowApi.duplicate(item.id);
        load();
      } else if (action === "delete") {
        if (!window.confirm(t("workflows.list.confirmDelete", { name: item.name }))) return;
        await workflowApi.remove(item.id);
        load();
      } else {
        const { workflow } = await workflowApi.get(item.id);
        const blob = new Blob([JSON.stringify(workflow, null, 2)], { type: "application/json" });
        const url = URL.createObjectURL(blob);
        const link = document.createElement("a");
        link.href = url;
        link.download = `${item.name.replace(/[^\w.-]+/g, "_") || "workflow"}.json`;
        link.click();
        URL.revokeObjectURL(url);
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  };

  return (
    <div className="wf-page">
      <header className="wf-page-head">
        <h1>{t("workflows.nav.workflows")}</h1>
        <span className="wf-spacer" />
        {/* Import a Pi Web or n8n workflow file (D5). */}
        <label className="wf-btn">
          <WfIcon name="file" size={16} /> {t("workflows.list.import")}
          <input type="file" accept="application/json,.json" className="wf-sr-only" onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = "";
            if (!file) return;
            void file.text().then(async (text) => {
              const response = await workflowApi.importWorkflow(JSON.parse(text));
              if (response.warnings.length) window.alert(`${t("workflows.list.importWarnings")}\n\n${response.warnings.join("\n")}`);
              navigate(`/workflows/${encodeURIComponent(response.workflow.id)}`);
            }).catch((reason: unknown) => setError(reason instanceof SyntaxError ? t("workflows.form.invalidJson") : reason instanceof Error ? reason.message : String(reason)));
          }} />
        </label>
        <button type="button" className="wf-btn" onClick={() => navigate("/workflows/templates")}>
          <WfIcon name="template" size={16} /> {t("workflows.list.fromTemplate")}
        </button>
        <button type="button" className="wf-btn" onClick={() => navigate(newHref(true))}>
          <WfIcon name="sparkles" size={16} /> {t("workflows.builder.title")}
        </button>
        <button type="button" className="wf-btn wf-btn-primary" onClick={() => navigate(newHref(false))}>
          <WfIcon name="plus" size={16} /> {t("workflows.list.create")}
        </button>
      </header>
      <div className="wf-toolbar">
        <label className="wf-search wf-search-inline">
          <WfIcon name="search" size={14} />
          <input ref={searchRef} className="wf-input" type="search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder={t("workflows.list.search")} aria-label={t("workflows.list.search")} />
        </label>
        <label className="wf-inline-field">
          <span className="wf-sr-only">{t("workflows.list.sort")}</span>
          <select className="wf-input" value={sort} onChange={(event) => setSort(event.target.value as Sort)} aria-label={t("workflows.list.sort")}>
            <option value="updated">{t("workflows.list.sortUpdated")}</option>
            <option value="name">{t("workflows.list.sortName")}</option>
            <option value="lastRun">{t("workflows.list.sortLastRun")}</option>
          </select>
        </label>
        <label className="wf-inline-field">
          <span className="wf-sr-only">{t("workflows.list.filterActive")}</span>
          <select className="wf-input" value={activeFilter} onChange={(event) => setActiveFilter(event.target.value as "all" | "active" | "inactive")} aria-label={t("workflows.list.filterActive")}>
            <option value="all">{t("workflows.list.filterAll")}</option>
            <option value="active">{t("workflows.active.on")}</option>
            <option value="inactive">{t("workflows.active.off")}</option>
          </select>
        </label>
        <label className="wf-inline-field">
          <span className="wf-sr-only">{t("workflows.projects.location")}</span>
          <select className="wf-input" value={location} onChange={(event) => setLocation(event.target.value)} aria-label={t("workflows.projects.location")}>
            <option value="all">{t("workflows.projects.allLocations")}</option>
            <option value="global">{t("workflows.projects.global")}</option>
            {projects.map((project) => <option key={project.cwd} value={project.cwd} title={project.cwd}>{folderName(project.cwd)}</option>)}
          </select>
        </label>
        <button type="button" className="wf-btn" onClick={() => setFoldersOpen(true)}>
          <WfIcon name="folder" size={16} /> {t("workflows.projects.title")}
        </button>
      </div>
      {foldersOpen && <ProjectFolders onClose={() => setFoldersOpen(false)} onChanged={(next) => {
        setProjects(next);
        if (location !== "all" && location !== "global" && !next.some((project) => project.cwd === location)) setLocation("all");
        load();
      }} />}
      {error && <p className="wf-banner wf-banner-error" role="alert">{error}</p>}
      {items === null && !error && <p className="wf-muted">{t("workflows.loading")}</p>}
      {items !== null && items.length === 0 && (
        <div className="wf-empty">
          <div className="wf-empty-art" aria-hidden="true"><span /><span /><span /></div>
          <h2>{t("workflows.list.emptyTitle")}</h2>
          <div className="wf-row">
            <button type="button" className="wf-btn wf-btn-primary" onClick={() => navigate(newHref(false))}><WfIcon name="plus" size={16} /> {t("workflows.list.create")}</button>
            <button type="button" className="wf-btn" onClick={() => navigate(newHref(true))}><WfIcon name="sparkles" size={16} /> {t("workflows.builder.title")}</button>
            <button type="button" className="wf-btn" onClick={() => navigate("/workflows/templates")}><WfIcon name="template" size={16} /> {t("workflows.list.fromTemplate")}</button>
          </div>
        </div>
      )}
      {shown.length > 0 && (
        <ul className="wf-rows" aria-label={t("workflows.nav.workflows")}>
          {shown.map((item) => (
            <li key={item.id} className="wf-row-item">
              <Link href={`/workflows/${encodeURIComponent(item.id)}`} className="wf-row-main" onClick={(event) => {
                if (event.metaKey || event.ctrlKey) return;
                event.preventDefault();
                navigate(`/workflows/${encodeURIComponent(item.id)}`);
              }}>
                <span className="wf-row-title">
                  {item.issueCount > 0 && <span className="wf-warn-mark" title={t("workflows.list.issues", { count: item.issueCount })}><WfIcon name="alert" size={14} label={t("workflows.list.issues", { count: item.issueCount })} /></span>}
                  <span className="wf-row-name">{item.name}</span>
                  {item.scope === "project" && item.projectCwd && <span className="wf-tag wf-tag-project" title={item.projectCwd}><WfIcon name="folder" size={11} /> {folderName(item.projectCwd)}</span>}
                  {item.tags.map((tag) => <span key={tag} className="wf-tag">{tag}</span>)}
                </span>
                <span className="wf-row-meta">
                  {t("workflows.list.updated", { time: formatRelativeTime(item.updatedAt, locale) })}
                  {item.triggerTypes.length > 0 && (
                    <span className="wf-row-triggers">
                      {item.triggerTypes.map((type) => <NodeTypeIcon key={type} icon={typesByName.get(type)?.icon} size={13} label={typesByName.get(type)?.displayName ?? type} />)}
                    </span>
                  )}
                </span>
              </Link>
              <span className="wf-row-side">
                {item.activationError && <span className="wf-warn-mark is-error" title={item.activationError}><WfIcon name="alert" size={14} label={item.activationError} /></span>}
                {item.lastExecution && <ExecutionStatusBadge status={item.lastExecution.status} />}
                <span className="wf-row-cost" title={t("workflows.list.cost7d")}>{formatCost(item.cost7dUsd)}</span>
                <ActiveToggle active={item.active} label={t("workflows.active.labelFor", { name: item.name })} onToggle={(next) => toggleActive(item, next)} />
                <span className="wf-menu-anchor">
                  <button type="button" className="wf-icon-btn" aria-haspopup="menu" aria-expanded={menu === item.id} aria-label={t("workflows.list.actions", { name: item.name })} onClick={() => setMenu(menu === item.id ? null : item.id)}>
                    <WfIcon name="more" size={16} />
                  </button>
                  {menu === item.id && (
                    <span className="wf-menu" role="menu">
                      <button type="button" role="menuitem" onClick={() => navigate(`/workflows/${encodeURIComponent(item.id)}`)}>{t("workflows.list.open")}</button>
                      <button type="button" role="menuitem" onClick={() => void act("duplicate", item)}>{t("workflows.list.duplicate")}</button>
                      <button type="button" role="menuitem" onClick={() => void act("export", item)}>{t("workflows.list.export")}</button>
                      <a role="menuitem" href={`/api/workflows/${encodeURIComponent(item.id)}/export?format=n8n`} download onClick={() => setMenu(null)}>{t("workflows.list.exportN8n")}</a>
                      <button type="button" role="menuitem" className="is-danger" onClick={() => void act("delete", item)}>{t("workflows.list.delete")}</button>
                    </span>
                  )}
                </span>
              </span>
            </li>
          ))}
        </ul>
      )}
      {items !== null && items.length > 0 && shown.length === 0 && <p className="wf-muted">{t("workflows.list.noMatch")}</p>}
      {toast && (
        <div className="wf-toast" role="alert">
          <span>{t("workflows.active.failedFor", { name: toast.name, message: toast.message })}</span>
          <button type="button" className="wf-link" onClick={() => navigate(`/workflows/${encodeURIComponent(toast.id)}`)}>{t("workflows.active.openEditor")}</button>
          <button type="button" className="wf-icon-btn" aria-label={t("workflows.close")} onClick={() => setToast(null)}><WfIcon name="x" size={14} /></button>
        </div>
      )}
    </div>
  );
}
