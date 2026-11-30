"use client";

// [agentic-fork] The workflow area (09-ui.md §1): its own narrow left navigation and the views
// behind /workflows/**, chosen from the URL. Loaded lazily from app/workflows, so the chat bundle
// does not carry it.

import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import { useIsMobile } from "@/hooks/useIsMobile";
import type { NodeTypeDescription } from "@/lib/workflows/node-types";
import { workflowApi } from "@/lib/workflows/client/api";
import { WfIcon } from "./icons";
import { WorkflowList } from "./WorkflowList";
import { ExecutionsPage } from "./executions/ExecutionsPage";
import { SettingsPage } from "./SettingsPage";
import { InsightsPage } from "./InsightsPage";
import { TemplatesPage } from "./TemplatesPage";
import { VariablesPage } from "./VariablesPage";
import { CredentialsPage } from "./credentials/CredentialsPage";
import { WorkflowEditor } from "./editor/WorkflowEditor";

interface WorkflowsContextValue {
  types: NodeTypeDescription[];
  typesByName: Map<string, NodeTypeDescription>;
  typesError: string | null;
  /** Client-side navigation that asks the open editor first when it has unsaved changes. */
  navigate: (href: string, options?: { replace?: boolean; withinEditor?: boolean }) => void;
  /** The editor registers a guard; it resolves false to stay. */
  setLeaveGuard: (guard: (() => boolean | Promise<boolean>) | null) => void;
}

const WorkflowsContext = createContext<WorkflowsContextValue | null>(null);

export function useWorkflows(): WorkflowsContextValue {
  const context = useContext(WorkflowsContext);
  if (!context) throw new Error("useWorkflows must be used inside WorkflowsApp");
  return context;
}

type View =
  | { kind: "list" }
  | { kind: "executions" }
  | { kind: "variables" }
  | { kind: "credentials" }
  | { kind: "settings" }
  | { kind: "new" }
  | { kind: "insights" }
  | { kind: "templates" }
  | { kind: "editor"; id: string; tab: "editor" | "executions" | "evaluations"; executionId?: string };

export function viewFromSlug(slug: readonly string[] | undefined): View {
  const parts = slug ?? [];
  if (parts.length === 0) return { kind: "list" };
  if (parts.length === 1 && parts[0] === "executions") return { kind: "executions" };
  if (parts.length === 1 && parts[0] === "variables") return { kind: "variables" };
  if (parts.length === 1 && parts[0] === "credentials") return { kind: "credentials" };
  if (parts.length === 1 && parts[0] === "settings") return { kind: "settings" };
  if (parts.length === 1 && parts[0] === "new") return { kind: "new" };
  if (parts.length === 1 && parts[0] === "insights") return { kind: "insights" };
  if (parts.length === 1 && parts[0] === "templates") return { kind: "templates" };
  const [id, tab, executionId] = parts;
  return { kind: "editor", id, tab: tab === "executions" || tab === "evaluations" ? tab : "editor", ...(executionId ? { executionId } : {}) };
}

function NewWorkflow() {
  const { t } = useI18n();
  const { navigate } = useWorkflows();
  const [error, setError] = useState<string | null>(null);
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    const search = new URLSearchParams(window.location.search);
    const builder = search.get("builder") === "1";
    workflowApi.create(t("workflows.list.untitled"), undefined, search.get("project") ?? undefined)
      .then(({ workflow }) => navigate(`/workflows/${encodeURIComponent(workflow.id)}${builder ? "?builder=1" : ""}`, { replace: true }))
      .catch((reason: unknown) => setError(reason instanceof Error ? reason.message : String(reason)));
  }, [navigate, t]);
  return <div className="wf-page-center">{error ? <p className="wf-banner wf-banner-error">{error}</p> : <p className="wf-muted">{t("workflows.loading")}</p>}</div>;
}

export function WorkflowsApp() {
  const { t } = useI18n();
  const router = useRouter();
  const params = useParams<{ slug?: string[] }>();
  const view = viewFromSlug(params.slug);
  const mobile = useIsMobile();
  const [collapsed, setCollapsed] = useState(false);
  const [types, setTypes] = useState<NodeTypeDescription[]>([]);
  const [typesError, setTypesError] = useState<string | null>(null);
  const guard = useRef<(() => boolean | Promise<boolean>) | null>(null);
  const [health, setHealth] = useState<{ status: string; lockOwnerPid?: number; unprotectedHost?: string } | null>(null);

  // 07 §1.1: another Pi Web process on this agent directory runs the triggers.
  useEffect(() => {
    let live = true;
    const check = () => workflowApi.health().then((body) => live && setHealth(body)).catch(() => undefined);
    void check();
    const timer = window.setInterval(check, 30_000);
    return () => {
      live = false;
      window.clearInterval(timer);
    };
  }, []);

  useEffect(() => {
    workflowApi.nodeTypes()
      .then((body) => setTypes(body.nodeTypes))
      .catch((reason: unknown) => setTypesError(reason instanceof Error ? reason.message : String(reason)));
  }, []);

  const navigate = useCallback((href: string, options: { replace?: boolean; withinEditor?: boolean } = {}) => {
    const go = () => {
      if (options.replace) router.replace(href);
      else router.push(href);
    };
    // Editor ⇄ Executions of the same workflow keeps the editor (and its unsaved state) mounted.
    if (options.withinEditor || !guard.current) return go();
    void Promise.resolve(guard.current()).then((proceed) => {
      if (!proceed) return;
      guard.current = null;
      go();
    });
  }, [router]);

  const value = useMemo<WorkflowsContextValue>(() => ({
    types,
    typesByName: new Map(types.map((type) => [type.type, type])),
    typesError,
    navigate,
    setLeaveGuard: (next) => {
      guard.current = next;
    },
  }), [types, typesError, navigate]);

  const nav: { href: string; icon: string; label: string; on: boolean }[] = [
    { href: "/workflows", icon: "workflow", label: t("workflows.nav.workflows"), on: view.kind === "list" || view.kind === "editor" || view.kind === "new" },
    { href: "/workflows/executions", icon: "executions", label: t("workflows.nav.executions"), on: view.kind === "executions" },
    { href: "/workflows/insights", icon: "chart", label: t("workflows.nav.insights"), on: view.kind === "insights" },
    { href: "/workflows/templates", icon: "template", label: t("workflows.nav.templates"), on: view.kind === "templates" },
    { href: "/workflows/credentials", icon: "key", label: t("workflows.nav.credentials"), on: view.kind === "credentials" },
    { href: "/workflows/variables", icon: "variables", label: t("workflows.nav.variables"), on: view.kind === "variables" },
    { href: "/workflows/settings", icon: "settings", label: t("workflows.nav.settings"), on: view.kind === "settings" },
  ];

  const onNavClick = (event: React.MouseEvent<HTMLAnchorElement>, href: string) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
    event.preventDefault();
    navigate(href);
  };

  const inEditor = view.kind === "editor";
  return (
    <WorkflowsContext.Provider value={value}>
      <div className={`wf-app${collapsed || (inEditor && !mobile) ? " is-collapsed" : ""}${mobile ? " is-mobile" : ""}`}>
        <nav className="wf-nav" aria-label={t("workflows.nav.label")}>
          <div className="wf-nav-brand">
            <span className="wf-nav-logo" aria-hidden="true">π</span>
            <span className="wf-nav-title">{t("workflows.nav.title")}</span>
          </div>
          <ul className="wf-nav-list">
            {nav.map((entry) => (
              <li key={entry.href}>
                <Link href={entry.href} className={`wf-nav-item${entry.on ? " is-on" : ""}`} aria-current={entry.on ? "page" : undefined} title={entry.label} onClick={(event) => onNavClick(event, entry.href)}>
                  <WfIcon name={entry.icon} size={18} />
                  <span className="wf-nav-label">{entry.label}</span>
                </Link>
              </li>
            ))}
          </ul>
          <span className="wf-spacer" />
          <ul className="wf-nav-list">
            <li>
              <Link href="/" className="wf-nav-item" title={t("workflows.nav.chats")} onClick={(event) => {
                if (!guard.current) return;
                event.preventDefault();
                void Promise.resolve(guard.current()).then((proceed) => {
                  if (!proceed) return;
                  guard.current = null;
                  router.push("/");
                });
              }}>
                <WfIcon name="chat" size={18} />
                <span className="wf-nav-label">{t("workflows.nav.chats")}</span>
              </Link>
            </li>
            {!mobile && (
              <li>
                <button type="button" className="wf-nav-item" onClick={() => setCollapsed((value) => !value)} aria-pressed={collapsed} title={collapsed ? t("workflows.nav.expand") : t("workflows.nav.collapse")}>
                  <WfIcon name="sidebar" size={18} />
                  <span className="wf-nav-label">{collapsed ? t("workflows.nav.expand") : t("workflows.nav.collapse")}</span>
                </button>
              </li>
            )}
          </ul>
        </nav>
        <main className="wf-main">
          {typesError && <p className="wf-banner wf-banner-error">{t("workflows.typesFailed", { message: typesError })}</p>}
          {health?.unprotectedHost && <p className="wf-banner wf-banner-error" role="alert">{t("workflows.manager.unprotected", { host: health.unprotectedHost })}</p>}
          {health?.status === "passive" && !inEditor && <p className="wf-banner wf-banner-warning" role="status">{t("workflows.manager.passive", { pid: health.lockOwnerPid ?? "?" })}</p>}
          {view.kind === "list" && <WorkflowList />}
          {view.kind === "executions" && <ExecutionsPage />}
          {view.kind === "variables" && <VariablesPage />}
          {view.kind === "credentials" && <CredentialsPage />}
          {view.kind === "settings" && <SettingsPage />}
          {view.kind === "insights" && <InsightsPage />}
          {view.kind === "templates" && <TemplatesPage />}
          {view.kind === "new" && <NewWorkflow />}
          {view.kind === "editor" && <WorkflowEditor key={view.id} id={view.id} tab={view.tab} {...(view.executionId ? { executionId: view.executionId } : {})} />}
        </main>
      </div>
    </WorkflowsContext.Provider>
  );
}
