"use client";

// [agentic-fork] NDV blocks above the parameters: the node's credentials (choose or create one)
// and a webhook node's Test / Production URLs with "Listen for test event" (07 §4, 09 §5).

import { useEffect, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import { useCredentialTypes } from "../credentials/useCredentialTypes";
import type { CredentialListItem } from "@/lib/workflows/client/api";
import type { NodeTypeDescription } from "@/lib/workflows/node-types";
import { matchesDisplayOptions, withDefaults } from "@/lib/workflows/parameters";
import type { WorkflowNode } from "@/lib/workflows/types";
import { CredentialDialog } from "../credentials/CredentialDialog";
import { Spinner, WfIcon } from "../icons";

export function CredentialsBlock({ node, description, credentials, readOnly, onChange, onCreated }: {
  node: WorkflowNode;
  description: NodeTypeDescription | undefined;
  credentials: CredentialListItem[];
  readOnly?: boolean;
  onChange: (name: string, reference: { id: string; name: string } | undefined) => void;
  onCreated: () => void;
}) {
  const { t } = useI18n();
  const [creating, setCreating] = useState<string | null>(null);
  const credentialTypes = useCredentialTypes();
  const params = withDefaults(description?.properties ?? [], node.parameters);
  const visible = (description?.credentials ?? []).filter((credential) => matchesDisplayOptions(credential.displayOptions, params));
  if (!visible.length) return null;
  return (
    <div className="wf-credentials-block">
      {visible.map((credential) => {
        const options = credentials.filter((entry) => entry.type === credential.name);
        const current = node.credentials?.[credential.name];
        const missing = current && !options.some((entry) => entry.id === current.id);
        const typeName = credentialTypes.find((entry) => entry.name === credential.name)?.displayName ?? credential.name;
        return (
          <label key={credential.name} className="wf-field">
            <span className="wf-field-label">
              <WfIcon name="key" size={12} /> {t("workflows.credentials.forNode", { type: typeName })}
              {credential.required && <span className="wf-required" aria-label={t("workflows.form.requiredMark")}>*</span>}
            </span>
            <span className="wf-row">
              <select className="wf-input" value={current?.id ?? ""} disabled={readOnly} onChange={(event) => {
                const picked = options.find((entry) => entry.id === event.target.value);
                onChange(credential.name, picked ? { id: picked.id, name: picked.name } : undefined);
              }}>
                <option value="">{t("workflows.credentials.choose")}</option>
                {options.map((entry) => <option key={entry.id} value={entry.id}>{entry.name}</option>)}
                {missing && <option value={current.id}>{t("workflows.credentials.missing", { name: current.name })}</option>}
              </select>
              {!readOnly && (
                <button type="button" className="wf-btn wf-btn-sm" onClick={() => setCreating(credential.name)}>
                  <WfIcon name="plus" size={14} /> {t("workflows.credentials.new")}
                </button>
              )}
            </span>
          </label>
        );
      })}
      {creating && (
        <CredentialDialog type={creating} onClose={() => setCreating(null)} onSaved={(saved) => {
          onChange(creating, { id: saved.id, name: saved.name });
          setCreating(null);
          onCreated();
        }} />
      )}
    </div>
  );
}

export interface WebhookInfo {
  path: string;
  methods: string[];
  baseUrl: string;
  /** Hosted form and chat pages have their own addresses (P6); a link opens them. */
  testUrl: string;
  productionUrl: string;
  hosted?: boolean;
  active: boolean;
  listening?: { url: string; expiresAt: string };
  onListen: () => void;
  onStop: () => void;
}

function CopyField({ label, url, open }: { label: string; url: string; open?: boolean }) {
  const { t } = useI18n();
  const [copied, setCopied] = useState(false);
  return (
    <div className="wf-webhook-url">
      <span className="wf-webhook-kind">{label}</span>
      {open ? <a className="wf-mono" href={url} target="_blank" rel="noreferrer">{url}</a> : <code className="wf-mono">{url}</code>}
      <button type="button" className="wf-icon-btn" aria-label={t("workflows.webhook.copy", { label })} onClick={() => {
        void navigator.clipboard?.writeText(url).then(() => {
          setCopied(true);
          window.setTimeout(() => setCopied(false), 1500);
        }).catch(() => undefined);
      }}>
        <WfIcon name={copied ? "check" : "copy"} size={14} />
      </button>
    </div>
  );
}

export function WebhookBlock({ info, readOnly }: { info: WebhookInfo; readOnly?: boolean }) {
  const { t } = useI18n();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!info.listening) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [info.listening]);
  const left = info.listening ? Math.max(0, Math.round((Date.parse(info.listening.expiresAt) - now) / 1000)) : 0;
  const methods = info.methods.join(", ");
  return (
    <div className="wf-webhook-block">
      <CopyField label={info.hosted ? t("workflows.webhook.test") : `${t("workflows.webhook.test")} · ${methods}`} url={info.testUrl} open={info.hosted && Boolean(info.listening)} />
      <CopyField label={info.hosted ? t("workflows.webhook.production") : `${t("workflows.webhook.production")} · ${methods}`} url={info.productionUrl} open={info.hosted && info.active} />
      {!info.active && <p className="wf-field-hint">{t("workflows.webhook.productionInactive")}</p>}
      {!readOnly && (
        info.listening && left > 0 ? (
          <div className="wf-row wf-webhook-listen" role="status">
            <Spinner size={14} />
            <span>{t("workflows.webhook.listening", { seconds: left })}</span>
            <span className="wf-spacer" />
            <button type="button" className="wf-btn wf-btn-sm" onClick={info.onStop}>{t("workflows.webhook.stopListening")}</button>
          </div>
        ) : (
          <button type="button" className="wf-btn wf-btn-sm" onClick={info.onListen}>
            <WfIcon name="webhook" size={14} /> {t("workflows.webhook.listen")}
          </button>
        )
      )}
    </div>
  );
}
