"use client";

// [agentic-fork] Overview › Variables (09-ui.md §2.3): an editable key/value table, saved as a
// whole (PUT /api/workflows/variables), read in expressions as `$vars.<key>`.

import { useEffect, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import { workflowApi } from "@/lib/workflows/client/api";
import { WfIcon } from "./icons";

const KEY = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;

export function VariablesPage() {
  const { t } = useI18n();
  const [rows, setRows] = useState<{ key: string; value: string }[] | null>(null);
  const [saved, setSaved] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    workflowApi.variables()
      .then((body) => {
        const list = body.items.map(({ key, value }) => ({ key, value }));
        setRows(list);
        setSaved(JSON.stringify(list));
      })
      .catch((reason: unknown) => setError(reason instanceof Error ? reason.message : String(reason)));
  }, []);

  const invalid = (rows ?? []).some((row) => !KEY.test(row.key));
  const duplicate = new Set((rows ?? []).map((row) => row.key)).size !== (rows ?? []).length;
  const dirty = rows !== null && JSON.stringify(rows) !== saved;

  const save = async () => {
    if (!rows) return;
    try {
      const body = await workflowApi.saveVariables(rows);
      const list = body.items.map(({ key, value }) => ({ key, value }));
      setRows(list);
      setSaved(JSON.stringify(list));
      setError(null);
      setNotice(t("workflows.saved"));
      window.setTimeout(() => setNotice(null), 2000);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  };

  return (
    <div className="wf-page">
      <header className="wf-page-head">
        <h1>{t("workflows.nav.variables")}</h1>
        <span className="wf-spacer" />
        {notice && <span className="wf-muted" role="status">{notice}</span>}
        <button type="button" className="wf-btn wf-btn-primary" disabled={!dirty || invalid || duplicate} onClick={() => void save()}>{t("workflows.save")}</button>
      </header>
      {error && <p className="wf-banner wf-banner-error" role="alert">{error}</p>}
      {rows && (
        <>
          <table className="wf-table wf-vars">
            <thead>
              <tr>
                <th scope="col">{t("workflows.vars.key")}</th>
                <th scope="col">{t("workflows.vars.value")}</th>
                <th scope="col" className="wf-sr-only">{t("workflows.vars.actions")}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row, index) => (
                <tr key={index}>
                  <td>
                    <input className={`wf-input wf-mono${KEY.test(row.key) ? "" : " is-invalid"}`} value={row.key} aria-label={t("workflows.vars.key")} aria-invalid={!KEY.test(row.key)}
                      onChange={(event) => setRows(rows.map((entry, at) => (at === index ? { ...entry, key: event.target.value } : entry)))} />
                    <span className="wf-var-usage wf-mono">{KEY.test(row.key) ? `$vars.${row.key}` : t("workflows.vars.invalidKey")}</span>
                  </td>
                  <td>
                    <input className="wf-input" value={row.value} aria-label={t("workflows.vars.value")}
                      onChange={(event) => setRows(rows.map((entry, at) => (at === index ? { ...entry, value: event.target.value } : entry)))} />
                  </td>
                  <td>
                    <button type="button" className="wf-icon-btn" aria-label={t("workflows.vars.remove", { key: row.key })} onClick={() => setRows(rows.filter((_, at) => at !== index))}>
                      <WfIcon name="trash" size={14} />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {duplicate && <p className="wf-field-error">{t("workflows.vars.duplicate")}</p>}
          <button type="button" className="wf-btn wf-btn-ghost" onClick={() => setRows([...rows, { key: "", value: "" }])}><WfIcon name="plus" size={14} /> {t("workflows.vars.add")}</button>
        </>
      )}
    </div>
  );
}
