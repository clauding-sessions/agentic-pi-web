"use client";

// Settings › Permissions (T7.4): the rules every tool call is checked against
// before it runs (GET/PUT /api/tool-permissions). A rule names a tool (with
// `*` wildcards) and, for bash and pi's file tools, a command or path pattern;
// deny beats ask beats allow, and calls no rule names get the default.
import { useEffect, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import { errorMessage } from "@/lib/errors";
import { readJsonOrThrow } from "@/lib/fetch-json";
import { ConfigButton, ConfigSwitch } from "./SettingsUi";

type Action = "allow" | "ask" | "deny";

interface Rule {
  tool: string;
  pattern?: string;
  action: Action;
}

interface PermissionSettings {
  version: 1;
  enabled: boolean;
  defaultAction: "allow" | "ask";
  rules: Rule[];
}

interface PermissionsResponse {
  settings: PermissionSettings;
  defaults: PermissionSettings;
  unreadable?: boolean;
}

const ACTIONS: readonly Action[] = ["allow", "ask", "deny"];
const PATTERN_TOOLS = new Set(["bash", "read", "write", "edit", "ls", "grep", "find"]);

/** What the server gets: trimmed fields, no empty pattern. */
function cleaned(settings: PermissionSettings): PermissionSettings {
  return {
    ...settings,
    rules: settings.rules.map(({ tool, pattern, action }) => ({ tool: tool.trim(), action, ...(pattern?.trim() ? { pattern: pattern.trim() } : {}) })),
  };
}

export function PermissionsConfig() {
  const { t } = useI18n();
  const [loaded, setLoaded] = useState<PermissionsResponse | null>(null);
  const [draft, setDraft] = useState<PermissionSettings | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    fetch("/api/tool-permissions", { cache: "no-store" })
      .then((response) => readJsonOrThrow<PermissionsResponse>(response))
      .then((body) => {
        if (!live) return;
        setLoaded(body);
        setDraft(body.settings);
      })
      .catch((cause: unknown) => live && setError(errorMessage(cause)));
    return () => {
      live = false;
    };
  }, []);

  const save = async () => {
    if (!draft) return;
    setSaving(true);
    setError(null);
    try {
      const response = await fetch("/api/tool-permissions", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ settings: cleaned(draft) }),
      });
      const body = await readJsonOrThrow<PermissionsResponse>(response);
      setLoaded(body);
      setDraft(body.settings);
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setSaving(false);
    }
  };

  const update = (next: Partial<PermissionSettings>) => setDraft((current) => (current ? { ...current, ...next } : current));
  const updateRule = (index: number, next: Partial<Rule>) => draft && update({ rules: draft.rules.map((rule, i) => (i === index ? { ...rule, ...next } : rule)) });
  const dirty = draft !== null && loaded !== null && JSON.stringify(cleaned(draft)) !== JSON.stringify(loaded.settings);

  return (
    <div className="settings-general">
      {loaded?.unreadable && <p role="alert" className="settings-general-error">{t("permissions.unreadable")}</p>}
      <section className="settings-general-section">
        <div className="settings-chat-options">
          <div className="settings-chat-option settings-chat-switch-option">
            <span>{t("permissions.enabled")}</span>
            <ConfigSwitch checked={draft?.enabled ?? false} loading={draft === null && !error} label={t("permissions.enabled")} onChange={(enabled) => update({ enabled })} />
          </div>
          <div className="settings-chat-option settings-chat-switch-option" role="radiogroup" aria-label={t("permissions.default")}>
            <span>{t("permissions.default")}</span>
            <div className="settings-send-mode-options">
              {(["allow", "ask"] as const).map((action) => (
                <label key={action} className="settings-send-mode-option">
                  <input type="radio" name="permissions-default" value={action} checked={draft?.defaultAction === action} disabled={draft === null} onChange={() => update({ defaultAction: action })} className="sr-only" />
                  <span className="settings-send-mode-label">{t(`permissions.action.${action}`)}</span>
                </label>
              ))}
            </div>
          </div>
        </div>
      </section>

      <section className="settings-general-section">
        <h3 className="settings-general-heading">{t("permissions.rules")}</h3>
        <p className="settings-general-description">{t("permissions.rulesDescription")}</p>
        <div className="permissions-rules" role="table" aria-label={t("permissions.rules")}>
          {draft?.rules.map((rule, index) => (
            <div key={index} className="permissions-rule" role="row">
              <input
                className="permissions-rule-tool"
                value={rule.tool}
                aria-label={t("permissions.tool")}
                placeholder={t("permissions.tool")}
                onChange={(event) => updateRule(index, { tool: event.target.value })}
              />
              <input
                className="permissions-rule-pattern"
                value={rule.pattern ?? ""}
                aria-label={t("permissions.pattern")}
                placeholder={PATTERN_TOOLS.has(rule.tool.trim()) ? t("permissions.pattern") : ""}
                disabled={!PATTERN_TOOLS.has(rule.tool.trim())}
                onChange={(event) => updateRule(index, { pattern: event.target.value })}
              />
              <select className="permissions-rule-action" value={rule.action} aria-label={t("permissions.action")} onChange={(event) => updateRule(index, { action: event.target.value as Action })}>
                {ACTIONS.map((action) => <option key={action} value={action}>{t(`permissions.action.${action}`)}</option>)}
              </select>
              <ConfigButton size="small" variant="ghost" aria-label={t("permissions.remove")} title={t("permissions.remove")} onClick={() => update({ rules: draft.rules.filter((_, i) => i !== index) })}>×</ConfigButton>
            </div>
          ))}
        </div>
        <div className="permissions-actions">
          <ConfigButton size="small" disabled={draft === null} onClick={() => draft && update({ rules: [...draft.rules, { tool: "bash", pattern: "", action: "ask" }] })}>{t("permissions.add")}</ConfigButton>
          <ConfigButton size="small" variant="ghost" disabled={loaded === null} onClick={() => loaded && setDraft(loaded.defaults)}>{t("permissions.restoreDefaults")}</ConfigButton>
          <ConfigButton size="small" variant="primary" disabled={!dirty || saving} onClick={() => void save()}>{t("permissions.save")}</ConfigButton>
        </div>
        {error && <p role="alert" className="settings-general-error">{error}</p>}
      </section>
    </div>
  );
}
