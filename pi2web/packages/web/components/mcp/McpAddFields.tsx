// The add pane's inputs (components/mcp/McpAddServer.tsx): the importer's notes on a paste, the name, and each field or
// secret with where it is stored and the variable it may take.

import { useId } from "react";
import type { McpServerConfig } from "@pi2web/shared/mcp-types";
import { useI18n } from "@/hooks/useI18n";
import type { McpImportField, McpImportNote } from "@pi2web/shared/mcp-import-types";
import { isReferenceOnly } from "@pi2web/shared/mcp-secrets";
import { revealHiddenCharacters } from "@/lib/mcp-server-display";
import { ConfigField } from "@/components/SettingsUi";
import type { McpAddDraft } from "@/lib/mcp-settings/add-draft";
import { mcpFieldOptionalHeader, mcpFieldStoredAs, mcpFieldTakesVariable } from "@/lib/mcp-settings/add-fields";
import { MCP_IMPORT_FIELD_REASON_KEYS, mcpImportNoteSeverity, mcpImportNoteText } from "@/lib/mcp-settings/add-notes";

/** The importer's notes about the server's name, shown under the name box instead of with the rest. */
export const NAME_NOTE_CODES: ReadonlySet<string> = new Set(["name-derived", "name-sanitized", "name-deduplicated", "name-taken"]);

/** The importer's notes as a list, errors first; each says what it is about in words. */
export function McpImportNotes({ notes, fields = [] }: { notes: readonly McpImportNote[]; fields?: readonly McpImportField[] }) {
  const { t } = useI18n();
  if (notes.length === 0) return null;
  const order = { error: 0, warning: 1, info: 2 } as const;
  const sorted = [...notes].sort((a, b) => order[mcpImportNoteSeverity(a)] - order[mcpImportNoteSeverity(b)]);
  return (
    <ul className="mcp-add-notes">
      {sorted.map((note, index) => (
        <li key={`${index}\0${note.code}`} className={`mcp-add-note is-${mcpImportNoteSeverity(note)}`}>
          {mcpImportNoteText(note, t, fields)}
        </li>
      ))}
    </ul>
  );
}

/** Env or header names; their values are never shown. */
export function McpAddNames({ names }: { names: readonly string[] }) {
  const { t } = useI18n();
  return (
    <span className="mcp-config-lines">
      <span className="mcp-config-chips">
        {names.map((name) => <code key={name} className="mcp-config-chip">{revealHiddenCharacters(name)}</code>)}
      </span>
      <span className="mcp-config-line is-dim">{t("mcp.detail.valuesHidden")}</span>
    </span>
  );
}

/**
 * One value the paste left to fill in: its label and description as the
 * source gave them, a box (a password box for a secret, a list for a choice)
 * showing what the paste held there, why it is asked for unless that is a
 * plain placeholder, and what is stored around it (`Bearer ‹your value›`).
 * Where pi resolves every value it fills, the user may name a host variable
 * instead, stored as `${NAME}`, which keeps a secret out of the file; its box
 * opens with the name the pane suggests. That a typed secret keeps the server
 * global is said once, under the scope switch.
 */
export function McpAddFieldInput({
  field,
  fields,
  draft,
  suggestedName,
  problem,
  onDraftChange,
}: {
  field: McpImportField;
  /** Every field of the server, for another field's slot in a value this one is part of. */
  fields: readonly McpImportField[];
  draft: McpAddDraft;
  /** The variable the box opens with (`mcpFieldSuggestedVariableName()`), always a valid name. */
  suggestedName?: string;
  /** Why what was filled in cannot be used, shown under the box it is about. */
  problem?: McpImportNote;
  onDraftChange: (draft: McpAddDraft) => void;
}) {
  const { t } = useI18n();
  const problemId = useId();
  const invalid = problem ? { "aria-invalid": true as const, "aria-describedby": problemId } : {};
  const takesVariable = mcpFieldTakesVariable(field);
  const reference = takesVariable ? draft.references[field.id] : undefined;
  const usesVariable = reference !== undefined;
  const label = revealHiddenCharacters(field.label);
  const value = draft.values[field.id] ?? field.defaultValue ?? "";
  const reasonKey = MCP_IMPORT_FIELD_REASON_KEYS[field.reason];
  const optionalHeader = field.optional ? mcpFieldOptionalHeader(field) : undefined;
  const storedAs = usesVariable
    ? (reference && !problem ? mcpFieldStoredAs(field, fields, "${" + reference + "}", true) : undefined)
    : mcpFieldStoredAs(field, fields, `‹${t("mcp.add.field.slot")}›`);
  const setValue = (next: string) => onDraftChange({ ...draft, values: { ...draft.values, [field.id]: next } });
  const setReference = (next: string | undefined) => {
    const references = { ...draft.references };
    if (next === undefined) delete references[field.id];
    else references[field.id] = next;
    onDraftChange({ ...draft, references });
  };
  return (
    <div className="mcp-add-field">
      <ConfigField label={label}>
        {usesVariable ? (
          <input
            className="mcp-add-input"
            aria-label={t("mcp.add.field.variableName", { field: label })}
            value={reference}
            placeholder={suggestedName ?? "GITHUB_TOKEN"}
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            {...invalid}
            onChange={(event) => setReference(event.target.value)}
          />
        ) : field.kind === "select" ? (
          <select className="mcp-add-input" aria-label={label} value={value} {...invalid} onChange={(event) => setValue(event.target.value)}>
            {!field.options?.includes(value) && <option value="">{t("mcp.add.field.choose")}</option>}
            {(field.options ?? []).map((option) => <option key={option} value={option}>{revealHiddenCharacters(option)}</option>)}
          </select>
        ) : (
          <input
            className="mcp-add-input"
            type={field.kind === "password" ? "password" : "text"}
            aria-label={label}
            value={value}
            autoComplete="off"
            placeholder={field.placeholder ? revealHiddenCharacters(field.placeholder) : undefined}
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            {...invalid}
            onChange={(event) => setValue(event.target.value)}
          />
        )}
      </ConfigField>
      {problem && <span id={problemId} className="mcp-config-line is-error">{mcpImportNoteText(problem, t, [field])}</span>}
      <span className="mcp-config-lines">
        {field.description && <span className="mcp-config-line is-dim">{revealHiddenCharacters(field.description)}</span>}
        {reasonKey && <span className="mcp-config-line is-dim">{t(reasonKey)}</span>}
        {usesVariable ? (
          <span className="mcp-config-line is-dim">
            {storedAs ? t("mcp.add.field.storedAsVariable", { value: storedAs }) : t("mcp.add.field.variableHint")}
          </span>
        ) : (
          <>
            {storedAs && <span className="mcp-config-line is-dim">{t("mcp.add.field.storedAs", { value: storedAs })}</span>}
            {field.optional && (
              <span className="mcp-config-line is-dim">
                {optionalHeader
                  ? t("mcp.add.field.optionalHeader", { name: revealHiddenCharacters(optionalHeader) })
                  : t("mcp.add.field.optional")}
              </span>
            )}
          </>
        )}
      </span>
      {takesVariable && (
        <label className="mcp-add-toggle">
          <input type="checkbox" checked={usesVariable} onChange={(event) => setReference(event.target.checked ? suggestedName ?? "" : undefined)} />
          <span className="mcp-config-line">{t("mcp.add.field.useVariable")}</span>
        </label>
      )}
    </div>
  );
}

/** A stored value where it is safe to show: a reference the user chose (`Bearer ${API_TOKEN}`), never a literal. */
export function storedValue(config: McpServerConfig, label: string): string | undefined {
  const value = label === "oauth.clientSecret"
    ? ("url" in config ? config.oauth?.clientSecret : undefined)
    : label.startsWith("headers.")
      ? ("url" in config ? config.headers?.[label.slice("headers.".length)] : undefined)
      : label.startsWith("env.") && "command" in config
        ? config.env?.[label.slice("env.".length)]
        : undefined;
  return value !== undefined && isReferenceOnly(value) ? value : undefined;
}

/**
 * One of the paste's own literal secrets, in a value pi resolves (ADR 0006,
 * "Secrets typed in the panel"): saved as written it keeps the server global,
 * so it can be read from a variable of the computer running Pi Web instead,
 * stored as `${NAME}` (after a header's `Bearer `), which lets the server go
 * to the project. Its box opens with the name the pane suggests. The secret
 * itself is never shown.
 */
export function McpAddSecretInput({
  label,
  draft,
  suggestedName,
  stored,
  problem,
  onDraftChange,
}: {
  label: string;
  draft: McpAddDraft;
  /** The variable the box opens with (`mcpSuggestedVariableName()`), always a valid name. */
  suggestedName?: string;
  /** The value as it will be stored, once it reads a variable. */
  stored?: string;
  problem?: McpImportNote;
  onDraftChange: (draft: McpAddDraft) => void;
}) {
  const { t } = useI18n();
  const problemId = useId();
  const reference = draft.secretReferences[label];
  const usesVariable = reference !== undefined;
  const shown = revealHiddenCharacters(label);
  const setReference = (next: string | undefined) => {
    const secretReferences = { ...draft.secretReferences };
    if (next === undefined) delete secretReferences[label];
    else secretReferences[label] = next;
    onDraftChange({ ...draft, secretReferences });
  };
  return (
    <div className="mcp-add-field">
      <span className="mcp-config-lines">
        <span className="mcp-config-line">
          <code className="mcp-config-chip">{shown}</code> {t("mcp.add.secret.holds")}
        </span>
      </span>
      <label className="mcp-add-toggle">
        <input type="checkbox" checked={usesVariable} onChange={(event) => setReference(event.target.checked ? suggestedName ?? "" : undefined)} />
        <span className="mcp-config-line">{t("mcp.add.field.useVariable")}</span>
      </label>
      {usesVariable && (
        <ConfigField label={t("mcp.add.field.variableName", { field: shown })}>
          <input
            className="mcp-add-input"
            aria-label={t("mcp.add.field.variableName", { field: shown })}
            value={reference}
            placeholder={suggestedName ?? "API_TOKEN"}
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            {...(problem ? { "aria-invalid": true as const, "aria-describedby": problemId } : {})}
            onChange={(event) => setReference(event.target.value)}
          />
        </ConfigField>
      )}
      {problem && <span id={problemId} className="mcp-config-line is-error">{mcpImportNoteText(problem, t)}</span>}
      <span className="mcp-config-line is-dim">
        {usesVariable
          ? stored !== undefined
            ? t("mcp.add.secret.storedAs", { value: revealHiddenCharacters(stored) })
            : t("mcp.add.field.variableHint")
          : t("mcp.add.secret.asPasted")}
      </span>
    </div>
  );
}
