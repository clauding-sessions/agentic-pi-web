"use client";

// [agentic-fork] Create or edit a credential (09-ui.md §2.3): type choice, then a form generated
// from the credential type. Secrets come back as "__secret__" and stay unchanged unless typed over.

import { useEffect, useMemo, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import { isOAuth2Type, type CredentialTypeDescription } from "@/lib/workflows/credentials/types";
import { workflowApi } from "@/lib/workflows/client/api";
import { withDefaults } from "@/lib/workflows/parameters";
import type { ParameterValue, Params } from "@/lib/workflows/types";
import { ParameterForm } from "../parameters/ParameterForm";
import { Spinner, WfIcon } from "../icons";

const SECRET = "__secret__";

export function CredentialDialog({ id, type: fixedType, onClose, onSaved }: { id?: string; type?: string; onClose: () => void; onSaved: (credential: { id: string; name: string; type: string }) => void }) {
  const { t } = useI18n();
  const [types, setTypes] = useState<CredentialTypeDescription[]>([]);
  const [type, setType] = useState(fixedType ?? "");
  const [name, setName] = useState("");
  const [data, setData] = useState<Params>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [test, setTest] = useState<{ ok: boolean; message: string } | null>(null);
  const [redirectUrl, setRedirectUrl] = useState("");
  // OAuth2 (P7): a saved credential connects in a popup; the callback page reports back.
  const [savedId, setSavedId] = useState(id);
  const [connected, setConnected] = useState(false);

  useEffect(() => {
    workflowApi.credentialTypes().then((body) => {
      setTypes(body.types);
      setRedirectUrl(body.oauthRedirectUrl ?? "");
      if (!fixedType && !id) setType((current) => current || body.types[0]?.name || "");
    }).catch((reason: unknown) => setError(reason instanceof Error ? reason.message : String(reason)));
  }, [fixedType, id]);

  useEffect(() => {
    if (!id) return;
    workflowApi.credential(id).then((body) => {
      setType(body.type);
      setName(body.name);
      setData(body.data as Params);
      setConnected(body.data.oauthTokenData === SECRET);
    }).catch((reason: unknown) => setError(reason instanceof Error ? reason.message : String(reason)));
  }, [id]);

  const description = types.find((entry) => entry.name === type);
  const values = useMemo(() => withDefaults(description?.properties ?? [], data), [description, data]);
  // A stored secret shows as empty with a placeholder; typing replaces it.
  const properties = useMemo(() => (description?.properties ?? []).map((property) => (
    description?.secretFields.includes(property.name) && data[property.name] === SECRET
      ? { ...property, required: false, placeholder: t("workflows.credentials.secretKept") }
      : property
  )), [description, data, t]);
  const shown = useMemo(() => Object.fromEntries(Object.entries(values).map(([key, value]) => [key, value === SECRET ? "" : value])) as Params, [values]);

  // The sign-in popup's last page reports on a channel of this origin: the popup lost its opener when
  // it went to the provider (the pages' Cross-Origin-Opener-Policy), so no window message arrives.
  useEffect(() => {
    if (!savedId) return;
    const channel = new BroadcastChannel("pi-workflow-oauth2");
    channel.onmessage = (event: MessageEvent) => {
      const message = event.data as { type?: string; ok?: boolean; message?: string; credentialId?: string } | null;
      if (message?.type !== "pi-workflow-oauth2" || message.credentialId !== savedId) return;
      setConnected(Boolean(message.ok));
      setTest({ ok: Boolean(message.ok), message: message.message ?? "" });
    };
    return () => channel.close();
  }, [savedId]);
  const oauth2 = isOAuth2Type(description);
  const grantType = description?.oauth2?.grantType ?? String(values.grantType ?? "authorizationCode");
  const needsBrowser = oauth2 && grantType !== "clientCredentials";

  const connect = async () => {
    setError(null);
    let target = savedId;
    if (!target) {
      if (!name.trim()) {
        setError(t("workflows.credentials.nameRequired"));
        return;
      }
      try {
        target = (await workflowApi.createCredential({ name, type, data: values })).id;
        setSavedId(target);
      } catch (reason) {
        setError(reason instanceof Error ? reason.message : String(reason));
        return;
      }
    } else {
      await workflowApi.updateCredential(target, { name, data: values }).catch(() => undefined);
    }
    window.open(`/workflows/oauth2/auth?credentialId=${encodeURIComponent(target)}`, "pi-workflow-oauth2", "popup,width=600,height=720");
  };

  const save = async () => {
    if (!name.trim()) {
      setError(t("workflows.credentials.nameRequired"));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const saved = savedId
        ? await workflowApi.updateCredential(savedId, { name, data: values })
        : await workflowApi.createCredential({ name, type, data: values });
      onSaved(saved);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="wf-modal-backdrop" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <div className="wf-dialog wf-credential-dialog" role="dialog" aria-modal="true" aria-label={id ? t("workflows.credentials.edit") : t("workflows.credentials.create")}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.stopPropagation();
            onClose();
          }
        }}>
        <h2>{id ? t("workflows.credentials.edit") : t("workflows.credentials.create")}</h2>
        <label className="wf-field">
          <span className="wf-field-label">{t("workflows.credentials.name")}</span>
          <input className="wf-input" value={name} autoFocus onChange={(event) => setName(event.target.value)} />
        </label>
        <label className="wf-field">
          <span className="wf-field-label">{t("workflows.credentials.type")}</span>
          <select className="wf-input" value={type} disabled={Boolean(id || fixedType)} onChange={(event) => {
            setType(event.target.value);
            setData({});
          }}>
            {types.map((entry) => <option key={entry.name} value={entry.name}>{entry.displayName}</option>)}
          </select>
        </label>
        {description && (
          <ParameterForm
            properties={properties}
            values={shown}
            nodeType={`credential.${description.name}`}
            noExpressions
            onChange={(field, value: ParameterValue | undefined) => setData((current) => ({ ...current, [field]: value ?? "" }))}
          />
        )}
        {needsBrowser && (
          <div className="wf-oauth-block">
            <label className="wf-field">
              <span className="wf-field-label">{t("workflows.credentials.redirectUrl")}</span>
              <input className="wf-input" readOnly value={redirectUrl} onFocus={(event) => event.currentTarget.select()} />
            </label>
            <div className="wf-row">
              {connected && <span className="wf-badge">{t("workflows.credentials.connected")}</span>}
              <button type="button" className="wf-btn" disabled={busy || !type} onClick={() => void connect()}>
                <WfIcon name="link" size={14} /> {connected ? t("workflows.credentials.reconnect") : t("workflows.credentials.connect")}
              </button>
            </div>
          </div>
        )}
        {error && <p className="wf-banner wf-banner-error" role="alert">{error}</p>}
        {test && <p className={`wf-banner ${test.ok ? "wf-banner-info" : "wf-banner-warning"}`} role="status">{test.message}</p>}
        <div className="wf-row wf-dialog-actions">
          {savedId && (
            <button type="button" className="wf-btn wf-btn-ghost" onClick={() => void workflowApi.testCredential(savedId).then(setTest).catch((reason: unknown) => setError(String(reason)))}>
              {t("workflows.credentials.test")}
            </button>
          )}
          <span className="wf-spacer" />
          <button type="button" className="wf-btn" onClick={onClose}>{t("workflows.cancel")}</button>
          <button type="button" className="wf-btn wf-btn-primary" disabled={busy || !type} onClick={() => void save()}>
            {busy && <Spinner size={14} />} {t("workflows.save")}
          </button>
        </div>
      </div>
    </div>
  );
}
