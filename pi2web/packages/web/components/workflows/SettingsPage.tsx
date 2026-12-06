// [agentic-fork] Workflows › Settings (08 §6, 12 §3, §7, §8.5): global settings, retention and
// pruning, provider rate limits, the credential key's state, a backup, and the audit log.

import { useCallback, useEffect, useMemo, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import { workflowApi, type AuditEntry, type GlobalSettings } from "@/lib/api/workflows";
import { formatTime } from "@/lib/workflows/client/format";
import { Spinner, WfIcon } from "./icons";
import { PluginsSection } from "./PluginsSection";

function NumberField({ label, value, onChange, min, max }: { label: string; value: number; onChange: (value: number) => void; min: number; max: number }) {
  return (
    <label className="wf-field">
      <span className="wf-field-label">{label}</span>
      <input className="wf-input wf-input-narrow" type="number" min={min} max={max} value={value} onChange={(event) => onChange(Number(event.target.value))} />
    </label>
  );
}

export function SettingsPage() {
  const { t, locale } = useI18n();
  const [settings, setSettings] = useState<GlobalSettings | null>(null);
  const [saved, setSaved] = useState("");
  const [keyStatus, setKeyStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState<"prune" | "backup" | null>(null);
  const [backupTarget, setBackupTarget] = useState("");
  const [audit, setAudit] = useState<AuditEntry[]>([]);
  const [auditFilter, setAuditFilter] = useState("");
  const [moreAudit, setMoreAudit] = useState(true);
  const zones = useMemo(() => {
    try {
      return (Intl as unknown as { supportedValuesOf?: (key: string) => string[] }).supportedValuesOf?.("timeZone") ?? [];
    } catch {
      return [];
    }
  }, []);

  useEffect(() => {
    workflowApi.globalSettings().then((value) => {
      setSettings(value);
      setSaved(JSON.stringify(value));
    }).catch((reason: unknown) => setError(reason instanceof Error ? reason.message : String(reason)));
    workflowApi.credentials().then((body) => setKeyStatus(body.keyStatus)).catch(() => undefined);
  }, []);

  const loadAudit = useCallback(async (before?: number) => {
    try {
      const { items } = await workflowApi.audit({ ...(auditFilter ? { action: auditFilter } : {}), ...(before ? { before } : {}) });
      setAudit((current) => (before ? [...current, ...items] : items));
      setMoreAudit(items.length === 100);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  }, [auditFilter]);
  useEffect(() => {
    void loadAudit();
  }, [loadAudit]);

  const flash = (text: string) => {
    setNotice(text);
    window.setTimeout(() => setNotice(null), 3000);
  };
  const patch = (next: Partial<GlobalSettings>) => setSettings((current) => (current ? { ...current, ...next } : current));
  const dirty = settings !== null && JSON.stringify(settings) !== saved;

  const save = async () => {
    if (!settings) return;
    try {
      const next = await workflowApi.saveGlobalSettings(settings);
      setSettings(next);
      setSaved(JSON.stringify(next));
      setError(null);
      flash(t("workflows.saved"));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  };

  const prune = async () => {
    setBusy("prune");
    try {
      const result = await workflowApi.prune();
      flash(t("workflows.settings.pruned", { executions: result.executions, versions: result.versions }));
      void loadAudit();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(null);
    }
  };

  const backup = async () => {
    setBusy("backup");
    try {
      await workflowApi.backup(backupTarget.trim(), true);
      flash(t("workflows.settings.backupDone", { target: backupTarget.trim() }));
      void loadAudit();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(null);
    }
  };

  const limits = Object.entries(settings?.providerRateLimits ?? {});
  return (
    <div className="wf-page wf-settings-page">
      <header className="wf-page-head">
        <h1>{t("workflows.nav.settings")}</h1>
        <span className="wf-spacer" />
        {notice && <span className="wf-muted" role="status">{notice}</span>}
        <button type="button" className="wf-btn wf-btn-primary" disabled={!dirty} onClick={() => void save()}>{t("workflows.save")}</button>
      </header>
      {error && <p className="wf-banner wf-banner-error" role="alert">{error}</p>}
      {!settings ? <p className="wf-muted">{t("workflows.loading")}</p> : (
        <div className="wf-settings-grid">
          <section className="wf-card" aria-labelledby="wf-set-general">
            <h2 id="wf-set-general">{t("workflows.settings.general")}</h2>
            <label className="wf-field">
              <span className="wf-field-label">{t("workflows.settings.timezone")}</span>
              <input className="wf-input" list="wf-timezones" value={settings.timezone} onChange={(event) => patch({ timezone: event.target.value })} />
              <datalist id="wf-timezones">{zones.map((zone) => <option key={zone} value={zone} />)}</datalist>
            </label>
            <label className="wf-field">
              <span className="wf-field-label">{t("workflows.settings.publicUrl")}</span>
              <input className="wf-input" placeholder="https://pi.example.com" value={settings.publicUrl ?? ""} onChange={(event) => patch({ publicUrl: event.target.value })} />
              <span className="wf-field-hint">{t("workflows.settings.publicUrlHint")}</span>
            </label>
          </section>

          <section className="wf-card" aria-labelledby="wf-set-exec">
            <h2 id="wf-set-exec">{t("workflows.settings.executions")}</h2>
            <NumberField label={t("workflows.settings.maxConcurrent")} value={settings.maxConcurrentExecutions} min={1} max={64} onChange={(value) => patch({ maxConcurrentExecutions: value })} />
            <NumberField label={t("workflows.settings.maxQueue")} value={settings.maxQueueLength} min={1} max={100_000} onChange={(value) => patch({ maxQueueLength: value })} />
            <NumberField label={t("workflows.settings.maxTimeout")} value={settings.maxExecutionTimeout} min={1} max={7 * 86_400} onChange={(value) => patch({ maxExecutionTimeout: value })} />
            <NumberField label={t("workflows.settings.maxAgentProcesses")} value={settings.maxAgentProcesses} min={1} max={64} onChange={(value) => patch({ maxAgentProcesses: value })} />
          </section>

          <section className="wf-card" aria-labelledby="wf-set-retention">
            <h2 id="wf-set-retention">{t("workflows.settings.retention")}</h2>
            <NumberField label={t("workflows.settings.pruneDays")} value={settings.pruneMaxAgeDays} min={1} max={3650} onChange={(value) => patch({ pruneMaxAgeDays: value })} />
            <NumberField label={t("workflows.settings.pruneCount")} value={settings.pruneMaxCount} min={10} max={10_000_000} onChange={(value) => patch({ pruneMaxCount: value })} />
            <NumberField label={t("workflows.settings.versions")} value={settings.versionsMaxPerWorkflow} min={1} max={10_000} onChange={(value) => patch({ versionsMaxPerWorkflow: value })} />
            <label className="wf-check">
              <input type="checkbox" checked={settings.pruneAgentSessions} onChange={(event) => patch({ pruneAgentSessions: event.target.checked })} />
              <span>{t("workflows.settings.pruneSessions")}</span>
            </label>
            <button type="button" className="wf-btn wf-btn-sm" disabled={busy !== null} onClick={() => void prune()}>{busy === "prune" && <Spinner size={13} />} {t("workflows.settings.pruneNow")}</button>
          </section>

          <section className="wf-card" aria-labelledby="wf-set-limits">
            <h2 id="wf-set-limits">{t("workflows.settings.rateLimits")}</h2>
            <p className="wf-muted wf-small">{t("workflows.settings.rateLimitsHint")}</p>
            {limits.map(([provider, limit], index) => (
              <div className="wf-row" key={index}>
                <input className="wf-input" aria-label={t("workflows.settings.provider")} value={provider} onChange={(event) => {
                  const next = Object.fromEntries(limits.map(([name, value], position) => (position === index ? [event.target.value, value] : [name, value])));
                  patch({ providerRateLimits: next });
                }} />
                <input className="wf-input wf-input-narrow" type="number" min={1} aria-label={t("workflows.settings.perMinute")} value={limit.requestsPerMinute} onChange={(event) => {
                  patch({ providerRateLimits: { ...settings.providerRateLimits, [provider]: { requestsPerMinute: Number(event.target.value) } } });
                }} />
                <button type="button" className="wf-icon-btn" aria-label={t("workflows.settings.removeLimit")} onClick={() => patch({ providerRateLimits: Object.fromEntries(limits.filter((_, position) => position !== index)) })}><WfIcon name="x" size={14} /></button>
              </div>
            ))}
            <button type="button" className="wf-btn wf-btn-ghost wf-btn-sm" onClick={() => patch({ providerRateLimits: { ...settings.providerRateLimits, [""]: { requestsPerMinute: 30 } } })}><WfIcon name="plus" size={14} /> {t("workflows.settings.addLimit")}</button>
          </section>

          <section className="wf-card" aria-labelledby="wf-set-key">
            <h2 id="wf-set-key">{t("workflows.settings.key")}</h2>
            <p className={keyStatus === "ok" || keyStatus === "missing" ? "wf-muted" : "wf-banner wf-banner-error"}>{keyStatus ? t(`workflows.settings.key.${keyStatus}`) : "…"}</p>
            <p className="wf-muted wf-small">{t("workflows.settings.keyHint")}</p>
            <h3>{t("workflows.settings.backup")}</h3>
            <div className="wf-row">
              <input className="wf-input" placeholder="/home/me/backups/workflows-2026-12-01" value={backupTarget} aria-label={t("workflows.settings.backupTarget")} onChange={(event) => setBackupTarget(event.target.value)} />
              <button type="button" className="wf-btn wf-btn-sm" disabled={busy !== null || !backupTarget.trim().startsWith("/")} onClick={() => void backup()}>{busy === "backup" && <Spinner size={13} />} {t("workflows.settings.backupNow")}</button>
            </div>
            <p className="wf-muted wf-small">{t("workflows.settings.backupHint")}</p>
          </section>
        </div>
      )}

      <PluginsSection />

      <section className="wf-card wf-audit" aria-labelledby="wf-set-audit">
        <div className="wf-row">
          <h2 id="wf-set-audit">{t("workflows.settings.audit")}</h2>
          <span className="wf-spacer" />
          <input className="wf-input wf-input-narrow" placeholder={t("workflows.settings.auditFilter")} aria-label={t("workflows.settings.auditFilter")} value={auditFilter} onChange={(event) => setAuditFilter(event.target.value.trim())} />
        </div>
        <div className="wf-table-wrap">
          <table className="wf-table">
            <thead><tr><th>{t("workflows.settings.auditTime")}</th><th>{t("workflows.settings.auditAction")}</th><th>{t("workflows.settings.auditSubject")}</th><th>{t("workflows.settings.auditDetails")}</th></tr></thead>
            <tbody>
              {audit.map((entry) => (
                <tr key={entry.id}>
                  <td>{formatTime(entry.at, locale)}</td>
                  <td><code>{entry.action}</code></td>
                  <td className="wf-mono">{[entry.workflowId && `wf ${entry.workflowId.slice(0, 8)}`, entry.executionId && `exec ${entry.executionId.slice(0, 8)}`, entry.credentialId && `cred ${entry.credentialId.slice(0, 8)}`].filter(Boolean).join(" · ")}</td>
                  <td className="wf-mono" title={entry.details ? JSON.stringify(entry.details) : ""}>{entry.details ? JSON.stringify(entry.details) : ""}</td>
                </tr>
              ))}
              {audit.length === 0 && <tr><td colSpan={4} className="wf-muted">{t("workflows.settings.auditEmpty")}</td></tr>}
            </tbody>
          </table>
        </div>
        {moreAudit && audit.length > 0 && <button type="button" className="wf-btn wf-btn-ghost wf-btn-sm" onClick={() => void loadAudit(audit[audit.length - 1].id)}>{t("workflows.settings.auditMore")}</button>}
      </section>
    </div>
  );
}
