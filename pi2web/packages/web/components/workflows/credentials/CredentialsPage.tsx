// [agentic-fork] Overview › Credentials (09-ui.md §2.3): name, type, used in N workflows, changed;
// create and edit through the generated form, test, delete (asks again while in use).

import { useCallback, useEffect, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import { formatRelativeTime } from "@/lib/i18n/format";
import { workflowApi, WorkflowApiError, type CredentialListItem } from "@/lib/api/workflows";
import { useCredentialTypes } from "../../../hooks/workflows/useCredentialTypes";
import { WfIcon } from "../icons";
import { CredentialDialog } from "./CredentialDialog";

export function CredentialsPage() {
  const { t, locale } = useI18n();
  const [items, setItems] = useState<CredentialListItem[] | null>(null);
  const [keyStatus, setKeyStatus] = useState("ok");
  const [error, setError] = useState<string | null>(null);
  const [dialog, setDialog] = useState<{ id?: string } | null>(null);

  const load = useCallback(() => {
    workflowApi.credentials()
      .then((body) => {
        setItems(body.items);
        setKeyStatus(body.keyStatus);
        setError(null);
      })
      .catch((reason: unknown) => setError(reason instanceof Error ? reason.message : String(reason)));
  }, []);
  useEffect(load, [load]);

  const remove = async (item: CredentialListItem) => {
    if (!window.confirm(t("workflows.credentials.confirmDelete", { name: item.name }))) return;
    try {
      await workflowApi.deleteCredential(item.id);
    } catch (reason) {
      if (reason instanceof WorkflowApiError && reason.code === "credential_in_use") {
        if (!window.confirm(t("workflows.credentials.confirmInUse", { count: item.usedBy.length }))) return;
        await workflowApi.deleteCredential(item.id, true).catch((inner: unknown) => setError(String(inner)));
      } else {
        setError(reason instanceof Error ? reason.message : String(reason));
      }
    }
    load();
  };

  const credentialTypes = useCredentialTypes();
  const typeName = (type: string) => credentialTypes.find((entry) => entry.name === type)?.displayName ?? type;

  return (
    <div className="wf-page">
      <header className="wf-page-head">
        <h1>{t("workflows.nav.credentials")}</h1>
        <span className="wf-spacer" />
        <button type="button" className="wf-btn wf-btn-primary" onClick={() => setDialog({})}>
          <WfIcon name="plus" size={16} /> {t("workflows.credentials.create")}
        </button>
      </header>
      {keyStatus !== "ok" && <p className="wf-banner wf-banner-error" role="alert">{t("workflows.credentials.keyMismatch")}</p>}
      {error && <p className="wf-banner wf-banner-error" role="alert">{error}</p>}
      {items === null && !error && <p className="wf-muted">{t("workflows.loading")}</p>}
      {items !== null && items.length === 0 && (
        <div className="wf-empty">
          <div className="wf-empty-art" aria-hidden="true"><span /><span /><span /></div>
          <h2>{t("workflows.credentials.empty")}</h2>
        </div>
      )}
      {items !== null && items.length > 0 && (
        <ul className="wf-rows" aria-label={t("workflows.nav.credentials")}>
          {items.map((item) => (
            <li key={item.id} className="wf-row-item">
              <button type="button" className="wf-row-main wf-row-button" onClick={() => setDialog({ id: item.id })}>
                <span className="wf-row-title">
                  <WfIcon name="key" size={14} />
                  <span className="wf-row-name">{item.name}</span>
                  <span className="wf-tag">{typeName(item.type)}</span>
                </span>
                <span className="wf-row-meta">
                  {t("workflows.credentials.usedBy", { count: item.usedBy.length })} · {t("workflows.list.updated", { time: formatRelativeTime(item.updatedAt, locale) })}
                </span>
              </button>
              <span className="wf-row-side">
                <button type="button" className="wf-icon-btn" aria-label={t("workflows.credentials.delete", { name: item.name })} onClick={() => void remove(item)}>
                  <WfIcon name="trash" size={16} />
                </button>
              </span>
            </li>
          ))}
        </ul>
      )}
      {dialog && <CredentialDialog {...(dialog.id ? { id: dialog.id } : {})} onClose={() => setDialog(null)} onSaved={() => {
        setDialog(null);
        load();
      }} />}
    </div>
  );
}
