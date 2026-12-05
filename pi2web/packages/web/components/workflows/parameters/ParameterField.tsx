// [agentic-fork] One field of a node's parameter form: its label, the Fixed | Expression switch, field drops, and the
// fixed control for its type. Collections nest further fields.

import { useEffect, useId, useRef, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import { useDynamicOptions } from "@/hooks/workflows/useDynamicOptions";
import type { NodeProperty } from "@/lib/workflows/node-types";
import { asRecord, isEmptyParameter, isExpressionValue, isOptionValue, matchesDisplayOptions, parameterFieldError } from "@/lib/workflows/parameters";
import type { ParameterValue, Params } from "@/lib/workflows/types";
import { insertIntoValue } from "@/lib/workflows/client/expression-complete";
import { WfIcon } from "../icons";
import { AssignmentEditor } from "./AssignmentEditor";
import { CodeEditor } from "./CodeEditor";
import { droppedSnippet, ExpressionInput, isFieldDrag } from "./ExpressionInput";
import { ColorPicker, NumberInput } from "./FieldInputs";
import { FilterEditor, storedValue } from "./FilterEditor";
import { FolderField, ModelField } from "./PiPickers";

export interface FieldProps {
  /** The field overrides the agent's profile (06 §13): a marker and "Reset to profile". */
  override?: { unset: ParameterValue; profileValue?: string };
  onReset?: () => void;
  property: NodeProperty;
  value: ParameterValue | undefined;
  siblings: Params;
  nodeType: string;
  readOnly?: boolean;
  noExpressions?: boolean;
  path: string;
  onChange: (value: ParameterValue | undefined, coalesceKey?: string) => void;
}

export function ParameterField({ property, value, siblings, nodeType, readOnly, noExpressions, path, override, onReset, onChange }: FieldProps) {
  const { t } = useI18n();
  const id = useId();
  const expression = isExpressionValue(value);
  const canExpress = !noExpressions && !property.noDataExpression && !["notice", "collection", "fixedCollection", "filter", "assignmentCollection"].includes(property.type);
  const [dropping, setDropping] = useState(false);
  const error = parameterFieldError(property, value, t);
  // Typing "{{" in a fixed field turns it into an expression; the editor keeps the caret.
  const focusExpression = useRef(false);
  const focusNow = focusExpression.current;
  useEffect(() => {
    focusExpression.current = false;
  });
  const fixedChange = (next: ParameterValue | undefined, key?: string) => {
    if (isExpressionValue(next) && !expression) focusExpression.current = true;
    onChange(next, key);
  };

  if (property.type === "notice") return <p className="wf-notice">{property.displayName}</p>;

  const toggle = (toExpression: boolean) => {
    if (toExpression) {
      const text = value === undefined || value === null ? "" : typeof value === "string" ? value : JSON.stringify(value);
      onChange(`=${text}`);
    } else {
      const text = typeof value === "string" ? value.slice(1) : "";
      if (property.type === "number") onChange(text.trim() === "" || Number.isNaN(Number(text)) ? property.default : Number(text));
      else if (property.type === "boolean") onChange(text.trim() === "true");
      else onChange(text.includes("{{") ? property.default : text);
    }
  };

  return (
    <div
      className={`wf-field${error ? " has-error" : ""}${dropping ? " is-drop" : ""}`}
      data-param={path}
      // A field dragged from INPUT onto a fixed field makes it an expression (03 §5).
      onDragOver={canExpress && !readOnly && !expression ? (event) => {
        if (!isFieldDrag(event)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "copy";
        setDropping(true);
      } : undefined}
      onDragLeave={canExpress && !expression ? () => setDropping(false) : undefined}
      onDrop={canExpress && !readOnly && !expression ? (event) => {
        setDropping(false);
        const snippet = droppedSnippet(event);
        if (!snippet) return;
        event.preventDefault();
        focusExpression.current = true;
        const keep = value === property.default || isEmptyParameter(value) ? "" : value;
        onChange(insertIntoValue(keep, snippet));
      } : undefined}
    >
      <div className="wf-field-head">
        <label htmlFor={id} className="wf-field-label">
          {property.displayName}
          {property.required && <span className="wf-required" aria-label={t("workflows.form.requiredMark")}>*</span>}
          {override && (
            <span className="wf-override-dot" role="img"
              aria-label={override.profileValue ? t("workflows.form.overridesProfileValue", { value: override.profileValue }) : t("workflows.form.overridesProfile")}
              title={override.profileValue ? t("workflows.form.overridesProfileValue", { value: override.profileValue }) : t("workflows.form.overridesProfile")} />
          )}
        </label>
        {override && onReset && !readOnly && (
          <button type="button" className="wf-link wf-reset-profile" onClick={onReset}>{t("workflows.form.resetToProfile")}</button>
        )}
        {canExpress && !readOnly && (
          <div className="wf-seg wf-seg-sm" role="group" aria-label={t("workflows.form.mode")}>
            <button type="button" className={!expression ? "is-on" : ""} aria-pressed={!expression} onClick={() => expression && toggle(false)}>{t("workflows.form.fixed")}</button>
            <button type="button" className={expression ? "is-on" : ""} aria-pressed={expression} onClick={() => !expression && toggle(true)}>{t("workflows.form.expression")}</button>
          </div>
        )}
      </div>
      {expression ? (
        <ExpressionInput
          id={id}
          value={String(value).slice(1)}
          readOnly={readOnly}
          autoFocusEnd={focusNow}
          onChange={(text) => onChange(`=${text}`)}
        />
      ) : (
        <FixedControl id={id} property={property} value={value} siblings={siblings} nodeType={nodeType} readOnly={readOnly} {...(noExpressions ? { noExpressions } : {})} path={path} onChange={fixedChange} />
      )}
      {error ? <p className="wf-field-error" role="alert">{error}</p> : property.hint ? <p className="wf-field-hint">{property.hint}</p> : null}
    </div>
  );
}

function FixedControl({ id, property, value, siblings, nodeType, readOnly, path, onChange }: FieldProps & { id: string }) {
  const { t } = useI18n();
  const loadMethod = property.typeOptions?.loadOptionsMethod;
  const dynamic = useDynamicOptions(loadMethod, nodeType, siblings);
  switch (property.type) {
    case "string": {
      const rows = property.typeOptions?.rows ?? 1;
      const text = value === undefined || value === null ? "" : String(value);
      if (rows > 1) {
        return <textarea id={id} className="wf-input" rows={rows} value={text} placeholder={property.placeholder} readOnly={readOnly} onChange={(event) => onChange(storedValue(event.target.value))} />;
      }
      // Pi Web's own pickers: the chat's model selector, the folder browser.
      if (loadMethod === "models") {
        const cwd = typeof siblings.cwd === "string" && !siblings.cwd.startsWith("=") ? siblings.cwd : undefined;
        return <ModelField id={id} value={text} {...(property.placeholder ? { placeholder: property.placeholder } : {})} {...(readOnly ? { readOnly } : {})} {...(cwd ? { cwd } : {})} onChange={(next) => onChange(storedValue(next))} />;
      }
      if (loadMethod === "projects" && property.type === "string") {
        return <FolderField id={id} value={text} {...(property.placeholder ? { placeholder: property.placeholder } : {})} {...(readOnly ? { readOnly } : {})} suggestions={dynamic.options.map((option) => String(option.value))} onChange={(next) => onChange(storedValue(next))} />;
      }
      const listId = dynamic.options.length ? `${id}-list` : undefined;
      return (
        <>
          <input
            id={id}
            className="wf-input"
            type={property.typeOptions?.password ? "password" : "text"}
            value={text}
            placeholder={property.placeholder}
            readOnly={readOnly}
            list={listId}
            autoComplete="off"
            onChange={(event) => onChange(storedValue(event.target.value))}
          />
          {listId && (
            <datalist id={listId}>
              {dynamic.options.map((option) => <option key={String(option.value)} value={String(option.value)}>{option.description ?? option.name}</option>)}
            </datalist>
          )}
        </>
      );
    }
    case "number":
      return <NumberInput id={id} property={property} value={value} readOnly={readOnly} onChange={onChange} />;
    case "boolean":
      return (
        <label className="wf-switch">
          <input id={id} type="checkbox" role="switch" checked={value === true} disabled={readOnly} onChange={(event) => onChange(event.target.checked)} />
          <span className="wf-switch-track" aria-hidden="true" />
        </label>
      );
    case "options": {
      const options = [...(property.options ?? []).filter(isOptionValue), ...dynamic.options];
      return (
        <select id={id} className="wf-input" value={String(value ?? "")} disabled={readOnly} onChange={(event) => {
          const picked = options.find((option) => String(option.value) === event.target.value);
          onChange(picked ? picked.value : event.target.value);
        }}>
          {options.map((option) => <option key={String(option.value)} value={String(option.value)}>{option.name}</option>)}
        </select>
      );
    }
    case "multiOptions": {
      const selected = Array.isArray(value) ? value : [];
      const options = [...(property.options ?? []).filter(isOptionValue), ...dynamic.options];
      return (
        <div className="wf-chips" id={id}>
          {options.map((option) => {
            const on = selected.some((entry) => entry === option.value);
            return (
              <button key={String(option.value)} type="button" className={`wf-chip${on ? " is-on" : ""}`} aria-pressed={on} disabled={readOnly}
                onClick={() => onChange(on ? selected.filter((entry) => entry !== option.value) : [...selected, option.value])}>
                {option.name}
              </button>
            );
          })}
        </div>
      );
    }
    case "json":
    case "code": {
      const editor = property.typeOptions?.editor;
      const language = editor === "javaScript" ? "javascript" : editor === "python" ? "python" : editor === "markdown" ? "markdown" : property.type === "json" || editor === "json" ? "json" : "text";
      return (
        <CodeEditor id={id} label={property.displayName} language={language} rows={property.typeOptions?.rows ?? 8} value={typeof value === "string" ? value : JSON.stringify(value ?? null, null, 2)} readOnly={readOnly} onChange={onChange} />
      );
    }
    case "dateTime":
      return <input id={id} className="wf-input" type="datetime-local" value={typeof value === "string" ? value.slice(0, 16) : ""} readOnly={readOnly} onChange={(event) => onChange(event.target.value)} />;
    case "color":
      return <ColorPicker value={Number(value) || 1} readOnly={readOnly} onChange={onChange} />;
    case "resourceLocator": {
      const locator = value && typeof value === "object" && !Array.isArray(value) ? value as { mode?: string; value?: string } : { mode: "id", value: "" };
      return (
        <div className="wf-row">
          <select className="wf-input wf-input-narrow" value={locator.mode ?? "id"} disabled={readOnly} aria-label={t("workflows.form.mode")}
            onChange={(event) => onChange({ __rl: true, mode: event.target.value, value: locator.value ?? "" })}>
            <option value="list">{t("workflows.form.fromList")}</option>
            <option value="id">{t("workflows.form.byId")}</option>
            <option value="url">{t("workflows.form.byUrl")}</option>
          </select>
          <input id={id} className="wf-input" value={locator.value ?? ""} readOnly={readOnly} onChange={(event) => onChange({ __rl: true, mode: locator.mode ?? "id", value: event.target.value })} />
        </div>
      );
    }
    case "collection":
      return <CollectionEditor property={property} value={value} nodeType={nodeType} readOnly={readOnly} path={path} onChange={onChange} />;
    case "fixedCollection":
      return <FixedCollectionEditor property={property} value={value} nodeType={nodeType} readOnly={readOnly} path={path} onChange={onChange} />;
    case "filter":
      return <FilterEditor value={value} readOnly={readOnly} onChange={onChange} />;
    case "assignmentCollection":
      return <AssignmentEditor value={value} readOnly={readOnly} onChange={onChange} />;
    default:
      return <input id={id} className="wf-input" value={value === undefined ? "" : String(value)} readOnly={readOnly} onChange={(event) => onChange(event.target.value)} />;
  }
}

function CollectionEditor({ property, value, nodeType, readOnly, path, onChange }: { property: NodeProperty; value: ParameterValue | undefined; nodeType: string; readOnly?: boolean; path: string; onChange: (value: ParameterValue | undefined, key?: string) => void }) {
  const { t } = useI18n();
  const current = asRecord(value);
  const children = (property.options ?? []).filter((option): option is NodeProperty => !isOptionValue(option));
  const present = children.filter((child) => child.name in current);
  const missing = children.filter((child) => !(child.name in current));
  return (
    <div className="wf-collection">
      {present.length === 0 && <p className="wf-muted">{t("workflows.form.noOptions")}</p>}
      {present.map((child) => (
        <div key={child.name} className="wf-collection-row">
          <ParameterField
            property={child}
            value={current[child.name]}
            siblings={current}
            nodeType={nodeType}
            readOnly={readOnly}
            path={`${path}.${child.name}`}
            onChange={(next) => onChange({ ...current, [child.name]: next as ParameterValue }, `${path}.${child.name}`)}
          />
          {!readOnly && (
            <button type="button" className="wf-icon-btn" aria-label={t("workflows.form.removeOption", { name: child.displayName })}
              onClick={() => {
                const next = { ...current };
                delete next[child.name];
                onChange(next);
              }}>
              <WfIcon name="trash" size={14} />
            </button>
          )}
        </div>
      ))}
      {!readOnly && missing.length > 0 && (
        <select className="wf-input wf-add-select" value="" aria-label={t("workflows.form.addOption")}
          onChange={(event) => {
            const child = missing.find((entry) => entry.name === event.target.value);
            if (child) onChange({ ...current, [child.name]: structuredClone(child.default) });
          }}>
          <option value="">{t("workflows.form.addOption")}</option>
          {missing.map((child) => <option key={child.name} value={child.name}>{child.displayName}</option>)}
        </select>
      )}
    </div>
  );
}

function FixedCollectionEditor({ property, value, nodeType, readOnly, path, onChange }: { property: NodeProperty; value: ParameterValue | undefined; nodeType: string; readOnly?: boolean; path: string; onChange: (value: ParameterValue | undefined, key?: string) => void }) {
  const { t } = useI18n();
  const current = asRecord(value);
  const groups = (property.options ?? []).filter((option): option is NodeProperty => !isOptionValue(option));
  const multiple = property.typeOptions?.multipleValues === true;
  return (
    <div className="wf-fixed-collection">
      {groups.map((group) => {
        const fields = (group.options ?? []).filter((option): option is NodeProperty => !isOptionValue(option));
        const raw = current[group.name];
        const entries: Record<string, ParameterValue>[] = multiple ? (Array.isArray(raw) ? raw.map(asRecord) : []) : raw ? [asRecord(raw)] : [];
        const write = (next: Record<string, ParameterValue>[], key?: string) => onChange({ ...current, [group.name]: multiple ? next : (next[0] ?? {}) }, key);
        const blank = () => Object.fromEntries(fields.map((field) => [field.name, structuredClone(field.default)]));
        return (
          <fieldset key={group.name} className="wf-group">
            <legend className="wf-group-legend">{group.displayName}</legend>
            {entries.map((entry, index) => (
              <div key={index} className="wf-group-entry">
                {fields.filter((field) => matchesDisplayOptions(field.displayOptions, entry)).map((field) => (
                  <ParameterField key={field.name} property={field} value={entry[field.name]} siblings={entry} nodeType={nodeType} readOnly={readOnly}
                    path={`${path}.${group.name}[${index}].${field.name}`}
                    onChange={(next) => write(entries.map((item, at) => (at === index ? { ...item, [field.name]: next as ParameterValue } : item)), `${path}.${group.name}[${index}].${field.name}`)} />
                ))}
                {!readOnly && (
                  <button type="button" className="wf-icon-btn wf-group-remove" aria-label={t("workflows.form.removeEntry")} onClick={() => write(entries.filter((_, at) => at !== index))}>
                    <WfIcon name="trash" size={14} />
                  </button>
                )}
              </div>
            ))}
            {!readOnly && (multiple || entries.length === 0) && (
              <button type="button" className="wf-btn wf-btn-ghost wf-btn-sm" onClick={() => write([...entries, blank()])}>
                <WfIcon name="plus" size={14} /> {t("workflows.form.addEntry")}
              </button>
            )}
          </fieldset>
        );
      })}
    </div>
  );
}
