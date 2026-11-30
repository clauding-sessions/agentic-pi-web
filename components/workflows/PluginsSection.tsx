"use client";

// [agentic-fork] Workflows › Settings › Workflow plugins (11 §4, P7): what loaded, from where, with
// which node types, and why a plugin did not load. Packages are installed in Settings › Plugins.

import { useCallback, useEffect, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import { workflowApi, type WorkflowPluginInfo } from "@/lib/workflows/client/api";
import { useWorkflows } from "./WorkflowsApp";
import { Spinner } from "./icons";

export function PluginsSection() {
  const { t } = useI18n();
  const { typesByName } = useWorkflows();
  const [plugins, setPlugins] = useState<WorkflowPluginInfo[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const apply = useCallback((promise: Promise<{ plugins: WorkflowPluginInfo[] }>) => {
    setBusy(true);
    promise
      .then((body) => {
        setPlugins(body.plugins);
        setError(null);
      })
      .catch((reason: unknown) => setError(reason instanceof Error ? reason.message : String(reason)))
      .finally(() => setBusy(false));
  }, []);
  useEffect(() => apply(workflowApi.plugins()), [apply]);

  return (
    <section className="wf-card" aria-labelledby="wf-set-plugins">
      <div className="wf-row">
        <h2 id="wf-set-plugins">{t("workflows.plugins.title")}</h2>
        <span className="wf-spacer" />
        <button type="button" className="wf-btn wf-btn-sm" disabled={busy} onClick={() => apply(workflowApi.reloadPlugins())}>
          {busy && <Spinner size={13} />} {t("workflows.plugins.reload")}
        </button>
      </div>
      {error && <p className="wf-banner wf-banner-error" role="alert">{error}</p>}
      {plugins !== null && plugins.length === 0 && <p className="wf-muted">{t("workflows.plugins.none")}</p>}
      {plugins !== null && plugins.length > 0 && (
        <ul className="wf-plugins">
          {plugins.map((plugin) => (
            <li key={plugin.dir} className="wf-plugin-row">
              <div className="wf-row">
                <strong>{plugin.name}</strong>
                <span className="wf-muted">{plugin.version}</span>
                <span className="wf-badge">{plugin.origin === "package" ? t("workflows.plugins.package") : t("workflows.plugins.bundled")}</span>
                {plugin.errors.length > 0 && <span className="wf-badge wf-badge-danger">{t("workflows.plugins.failed")}</span>}
              </div>
              {plugin.nodeTypes.length > 0 && (
                <div className="wf-chips">
                  {plugin.nodeTypes.map((type) => <span key={type} className="wf-chip" title={type}>{typesByName.get(type)?.displayName ?? type}</span>)}
                </div>
              )}
              {plugin.errors.map((message) => <p key={message} className="wf-field-error">{message}</p>)}
            </li>
          ))}
        </ul>
      )}
      <p className="wf-muted wf-small">{t("workflows.plugins.trust")}</p>
    </section>
  );
}
