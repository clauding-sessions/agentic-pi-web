// Settings › MCP pane of the Code mode row: the choice, the mode and the inline budget, with why each applies.

import { useEffect, useId, useRef, useState } from "react";
import type { CodemodeMode, McpCodemodePreference } from "@pi2web/shared/mcp-api-types";
import type { McpCodemodeInfo, McpCodemodeInlineBudget, McpCodemodeMode } from "@pi2web/shared/mcp-api-responses";
import { useI18n } from "@/hooks/useI18n";
import { revealHiddenCharacters } from "@/lib/mcp-settings/mcp-server-display";
import { focusIfLost } from "@/lib/layout/stacked-dialog";
import { ConfigButton } from "@/components/settings-ui/ConfigControls";
import { ConfigDetailGrid, ConfigDetailGridRow, ConfigDetailHeader, ConfigDetailHeaderInfo, ConfigDetailStack, ConfigDetailTitle } from "@/components/SettingsUi";
import { ConfigScopeSwitch } from "@/components/settings-ui/ConfigScope";
import {
  MCP_CODEMODE_MODE_DESCRIPTION_KEYS,
  MCP_CODEMODE_MODE_KEYS,
  MCP_CODEMODE_STATE_KEYS,
  type McpAutoEnableCodemode,
  mcpCodemodeAlwaysUnavailableNotice,
  mcpCodemodeAutomaticNotice,
  mcpCodemodeBuiltinNotice,
  mcpCodemodeInlineBudgetNotices,
  mcpCodemodeModeChanges,
  mcpCodemodeModeNotices,
  mcpCodemodeProjectOverrideNotice,
  mcpInlineBudgetDraftChanges,
  mcpInlineBudgetDraftOf,
  parseMcpInlineBudgetDraft,
} from "@/lib/mcp-settings/codemode";
import type { McpLoadFailure } from "@/lib/api/mcp";
import type { McpCodemodeSaveState } from "@/lib/mcp-settings/view-state";
import { noticeText } from "@/lib/mcp-settings/messages";

/**
 * Code mode: the one choice, Automatic or Always on, saved to the global
 * `defaultTools` and read by sessions started afterwards (pi applies
 * `defaultTools` when it creates a session, so nothing reloads); a trusted
 * project whose own `defaultTools` decides it there; the global
 * `codemode.mode` and `codemode.inlineBudget` rows; whether its sandbox can
 * run; and whether a setting turns it off. Always on is disabled, with the
 * reason as text under the switch, while no session could offer Code mode.
 */
export function McpCodemodeDetail({
  codemode,
  autoEnable,
  save,
  serverBusy,
  onChange,
  onModeChange,
  onInlineBudgetSave,
}: {
  codemode: McpCodemodeInfo;
  autoEnable: McpAutoEnableCodemode;
  save: McpCodemodeSaveState;
  /** A server change is on its way; its answer carries the Code mode choice as read before this save. */
  serverBusy: boolean;
  onChange: (preference: McpCodemodePreference) => void;
  onModeChange: (mode: CodemodeMode) => void;
  onInlineBudgetSave: (budget: number | null) => void;
}) {
  const { t } = useI18n();
  const sandbox = codemode.sandbox;
  const preference = codemode.preference;
  const waiting = save.saving || serverBusy;
  // A save shows its progress and failure in the row it was made from.
  const choiceSave = save.target === undefined || save.target === "preference" ? save : { saving: false, error: null };
  const automaticNotice = mcpCodemodeAutomaticNotice(codemode, autoEnable);
  const alwaysUnavailable = mcpCodemodeAlwaysUnavailableNotice(codemode);
  const builtinNotice = mcpCodemodeBuiltinNotice(codemode);
  const projectOverride = mcpCodemodeProjectOverrideNotice(codemode);
  return (
    <ConfigDetailStack>
      <ConfigDetailHeader>
        <ConfigDetailHeaderInfo>
          <ConfigDetailTitle>{t("mcp.codemode.title")}</ConfigDetailTitle>
        </ConfigDetailHeaderInfo>
      </ConfigDetailHeader>
      <p className="mcp-config-line">{t("mcp.codemode.intro")}</p>

      <ConfigDetailGrid>
        <ConfigDetailGridRow label={t("mcp.codemode.mode")} tone="plain">
          <div className="mcp-config-lines">
            {preference ? (
              <>
                <ConfigScopeSwitch
                  value={preference}
                  label={t("mcp.codemode.title")}
                  options={[
                    { value: "automatic", label: t(MCP_CODEMODE_STATE_KEYS.automatic), disabled: waiting },
                    {
                      value: "always",
                      label: t(MCP_CODEMODE_STATE_KEYS.always),
                      disabled: waiting || alwaysUnavailable !== undefined,
                    },
                  ]}
                  disabledReason={alwaysUnavailable ? noticeText(alwaysUnavailable, t) : null}
                  onChange={(value) => {
                    if (value !== preference) onChange(value);
                  }}
                >
                  {choiceSave.saving && <span role="status" className="mcp-config-line is-dim">{t("i18n.saving")}</span>}
                </ConfigScopeSwitch>
                <span className="mcp-config-line">
                  {t(preference === "always" ? "mcp.codemode.alwaysDescription" : "mcp.codemode.automaticDescription")}
                </span>
              </>
            ) : (
              <span className="mcp-config-line is-warning">
                {t("mcp.codemode.preferenceError")}{" "}
                <code className="mcp-config-chip">{revealHiddenCharacters(codemode.preferenceError ?? "")}</code>
              </span>
            )}
            {/* Shown on every platform: unlike the PowerShell switch, Code mode is not Windows-only. */}
            {choiceSave.error && (
              <span role="alert" className="mcp-config-line is-error">
                {t("mcp.codemode.saveFailed")}{" "}
                <McpCodemodeSaveFailure error={choiceSave.error} />
              </span>
            )}
            {projectOverride && <span className="mcp-config-line is-warning">{noticeText(projectOverride, t)}</span>}
            {automaticNotice && <span className="mcp-config-line is-warning">{noticeText(automaticNotice, t)}</span>}
          </div>
        </ConfigDetailGridRow>
        {codemode.mode ? (
          <McpCodemodeModeRow mode={codemode.mode} codemode={codemode} save={save} waiting={waiting} onChange={onModeChange} />
        ) : codemode.modeError !== undefined && (
          <ConfigDetailGridRow label={t("mcp.codemode.toolMode")} tone="plain">
            <span className="mcp-config-line is-warning">
              {t("mcp.codemode.preferenceError")}{" "}
              <code className="mcp-config-chip">{revealHiddenCharacters(codemode.modeError)}</code>
            </span>
          </ConfigDetailGridRow>
        )}
        {codemode.inlineBudget ? (
          <McpCodemodeInlineBudgetRow
            budget={codemode.inlineBudget}
            save={save}
            waiting={waiting}
            onSave={onInlineBudgetSave}
          />
        ) : codemode.inlineBudgetError !== undefined && (
          <ConfigDetailGridRow label={t("mcp.codemode.inlineBudget")} tone="plain">
            <span className="mcp-config-line is-warning">
              {t("mcp.codemode.preferenceError")}{" "}
              <code className="mcp-config-chip">{revealHiddenCharacters(codemode.inlineBudgetError)}</code>
            </span>
          </ConfigDetailGridRow>
        )}
        {/* Pi2Web runs no self-test of its own: a sandbox nobody checked has no row (T6.5/2). */}
        {sandbox.state !== "not-checked" && (
          <ConfigDetailGridRow label={t("mcp.codemode.sandbox")} tone="plain">
            {sandbox.state === "unavailable" ? (
              <span className="mcp-config-line is-warning">
                {t("mcp.codemode.sandbox.unavailable")}{" "}
                <code className="mcp-config-chip">{revealHiddenCharacters(sandbox.error)}</code>
              </span>
            ) : (
              <span className="mcp-config-line">{t("mcp.codemode.sandbox.available")}</span>
            )}
          </ConfigDetailGridRow>
        )}
        {builtinNotice && (
          <ConfigDetailGridRow label={t("mcp.codemode.builtin")} tone="error">
            {noticeText(builtinNotice, t)}
          </ConfigDetailGridRow>
        )}
      </ConfigDetailGrid>
    </ConfigDetailStack>
  );
}

/** Why a Code mode save failed: a timeout may have landed, a refusal is translated, an internal failure shows its diagnostic. */
function McpCodemodeSaveFailure({ error }: { error: McpLoadFailure }) {
  const { t } = useI18n();
  if (error.timedOut) return <>{t("mcp.codemode.saveTimedOut")}</>;
  if (error.reason && error.reason !== "internal") return <>{t(`mcp.reason.${error.reason}`)}</>;
  return <code className="mcp-config-chip">{revealHiddenCharacters(error.error)}</code>;
}

/**
 * The mode row of the Code mode pane: the global `codemode.mode`, whether the
 * active built-in and extension tools stay declared to the model while Code
 * mode is on ("on", pi's default) or are reached only from scripts ("only").
 * Sessions read it when they start, like the choice. Choosing the pressed
 * option saves too while the stored value is not a mode, which that replaces.
 */
function McpCodemodeModeRow({
  mode,
  codemode,
  save,
  waiting,
  onChange,
}: {
  mode: McpCodemodeMode;
  /** The rest of the pane's Code mode, which the notices weigh the mode against. */
  codemode: McpCodemodeInfo;
  save: McpCodemodeSaveState;
  /** A Code mode save or a server change is on its way. */
  waiting: boolean;
  onChange: (mode: CodemodeMode) => void;
}) {
  const { t } = useI18n();
  const own = save.target === "mode";
  const notices = mcpCodemodeModeNotices(codemode);
  return (
    <ConfigDetailGridRow label={t("mcp.codemode.toolMode")} tone="plain">
      <div className="mcp-config-lines">
        <ConfigScopeSwitch
          value={mode.value}
          label={t("mcp.codemode.toolMode")}
          options={[
            { value: "on", label: t(MCP_CODEMODE_MODE_KEYS.on), disabled: waiting },
            { value: "only", label: t(MCP_CODEMODE_MODE_KEYS.only), disabled: waiting },
          ]}
          onChange={(value) => {
            if (mcpCodemodeModeChanges(mode, value)) onChange(value);
          }}
        >
          {own && save.saving && <span role="status" className="mcp-config-line is-dim">{t("i18n.saving")}</span>}
        </ConfigScopeSwitch>
        <span className="mcp-config-line">{t(MCP_CODEMODE_MODE_DESCRIPTION_KEYS[mode.value])}</span>
        {notices.map((notice) => (
          <span key={notice.key} className="mcp-config-line is-warning">{noticeText(notice, t)}</span>
        ))}
        {own && save.error && (
          <span role="alert" className="mcp-config-line is-error">
            {t("mcp.codemode.toolMode.saveFailed")}{" "}
            <McpCodemodeSaveFailure error={save.error} />
          </span>
        )}
      </div>
    </ConfigDetailGridRow>
  );
}

/**
 * The budget row of the Code mode pane: the global `codemode.inlineBudget`,
 * the estimated tokens the codemode tool's description may spend declaring
 * tools. The field is empty for pi's default, which its placeholder shows;
 * Save (or Enter) writes the change, and saving it empty removes the key.
 * Sessions read it when they start, like the choice. While any Code mode or
 * server write is on its way the field is read-only rather than disabled, so
 * it keeps focus, and Save, which is disabled then, gives focus back to the
 * field once its answer is in.
 */
function McpCodemodeInlineBudgetRow({
  budget,
  save,
  waiting,
  onSave,
}: {
  budget: McpCodemodeInlineBudget;
  save: McpCodemodeSaveState;
  /** A Code mode save or a server change is on its way. */
  waiting: boolean;
  onSave: (budget: number | null) => void;
}) {
  const { t } = useI18n();
  const inputRef = useRef<HTMLInputElement>(null);
  const hintId = useId();
  const stored = mcpInlineBudgetDraftOf(budget);
  const [draft, setDraft] = useState(stored);
  // A newly stored value (this save, or a reload after an edit elsewhere) replaces what was typed.
  useEffect(() => {
    setDraft(stored);
  }, [stored]);
  const parsed = parseMcpInlineBudgetDraft(draft, budget.max);
  const changes = mcpInlineBudgetDraftChanges(budget, parsed);
  const own = save.target === "inlineBudget";
  const saving = own && save.saving;
  const wasSavingRef = useRef(saving);
  useEffect(() => {
    const wasSaving = wasSavingRef.current;
    wasSavingRef.current = saving;
    if (wasSaving && !saving) focusIfLost(document, inputRef.current);
  }, [saving]);
  const notices = mcpCodemodeInlineBudgetNotices(budget);
  return (
    <ConfigDetailGridRow label={t("mcp.codemode.inlineBudget")} tone="plain">
      <div className="mcp-config-lines">
        <form
          className="mcp-codemode-budget"
          onSubmit={(event) => {
            event.preventDefault();
            if (parsed.ok && changes && !waiting) onSave(parsed.value);
          }}
        >
          <input
            ref={inputRef}
            className="mcp-add-input mcp-codemode-budget-input"
            inputMode="numeric"
            aria-label={t("mcp.codemode.inlineBudget")}
            aria-describedby={hintId}
            aria-invalid={parsed.ok ? undefined : true}
            value={draft}
            placeholder={String(budget.default)}
            readOnly={waiting}
            autoComplete="off"
            spellCheck={false}
            onChange={(event) => setDraft(event.target.value)}
          />
          <span className="mcp-config-line">{t("mcp.codemode.inlineBudget.unit")}</span>
          <ConfigButton type="submit" size="small" disabled={!changes || waiting}>
            {t("mcp.codemode.inlineBudget.save")}
          </ConfigButton>
          {saving && <span role="status" className="mcp-config-line is-dim">{t("i18n.saving")}</span>}
        </form>
        {!parsed.ok && (
          <span className="mcp-config-line is-error">{t("mcp.codemode.inlineBudget.invalidDraft", { max: String(budget.max) })}</span>
        )}
        <span id={hintId} className="mcp-config-line">
          {t("mcp.codemode.inlineBudget.description", { default: String(budget.default) })}
        </span>
        {notices.map((notice) => (
          <span key={notice.key} className="mcp-config-line is-warning">{noticeText(notice, t)}</span>
        ))}
        {own && save.error && (
          <span role="alert" className="mcp-config-line is-error">
            {t("mcp.codemode.inlineBudget.saveFailed")}{" "}
            <McpCodemodeSaveFailure error={save.error} />
          </span>
        )}
      </div>
    </ConfigDetailGridRow>
  );
}
