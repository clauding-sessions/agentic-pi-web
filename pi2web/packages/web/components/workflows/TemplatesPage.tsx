"use client";

// [agentic-fork] Overview › Templates (plan §2.1, P6): the workflows that ship with Pi Web. "Use"
// creates an inactive copy and opens it in the editor.

import { useEffect, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import { workflowApi, type TemplateSummary } from "@/lib/workflows/client/api";
import { NodeTypeIcon, WfIcon } from "./icons";
import { useWorkflows } from "./WorkflowsApp";

const CATEGORIES = ["all", "agents", "triggers", "forms", "quality"] as const;

export function TemplatesPage() {
  const { t } = useI18n();
  const { navigate, typesByName } = useWorkflows();
  const [templates, setTemplates] = useState<TemplateSummary[] | null>(null);
  const [category, setCategory] = useState<(typeof CATEGORIES)[number]>("all");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    workflowApi.templates()
      .then((body) => setTemplates(body.templates))
      .catch((reason: unknown) => setError(reason instanceof Error ? reason.message : String(reason)));
  }, []);

  const use = async (template: TemplateSummary) => {
    setBusy(template.id);
    try {
      const { workflow } = await workflowApi.useTemplate(template.id, t(`workflows.template.${template.id}.name`));
      navigate(`/workflows/${encodeURIComponent(workflow.id)}`);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
      setBusy(null);
    }
  };

  const shown = (templates ?? []).filter((template) => category === "all" || template.category === category);
  return (
    <div className="wf-page wf-templates-page">
      <header className="wf-page-head">
        <h1>{t("workflows.nav.templates")}</h1>
        <span className="wf-spacer" />
        <div className="wf-segmented" role="radiogroup" aria-label={t("workflows.templates.category")}>
          {CATEGORIES.map((entry) => (
            <button key={entry} type="button" role="radio" aria-checked={category === entry} className={`wf-segment${category === entry ? " is-on" : ""}`} onClick={() => setCategory(entry)}>{t(`workflows.templates.category.${entry}`)}</button>
          ))}
        </div>
      </header>
      {error && <p className="wf-banner wf-banner-error" role="alert">{error}</p>}
      {!templates ? <p className="wf-muted">{t("workflows.loading")}</p> : (
        <ul className="wf-template-grid">
          {shown.map((template) => (
            <li key={template.id} className="wf-card wf-template-card">
              <div className="wf-template-icons" aria-hidden="true">
                {template.nodeTypes.slice(0, 5).map((type) => <span key={type} className="wf-template-icon"><NodeTypeIcon icon={typesByName.get(type)?.icon} size={16} /></span>)}
              </div>
              <h2>{t(`workflows.template.${template.id}.name`)}</h2>
              <p className="wf-muted">{t(`workflows.template.${template.id}.description`)}</p>
              <span className="wf-spacer" />
              <button type="button" className="wf-btn wf-btn-primary" disabled={busy !== null} onClick={() => void use(template)}>
                <WfIcon name="plus" size={14} /> {busy === template.id ? t("workflows.loading") : t("workflows.templates.use")}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
