"use client";

// [agentic-fork] Condition editor of the `filter` parameter type (If, later Filter and Switch). The
// value keeps n8n's filter shape, so conditions copy between n8n and Pi Web.

import { useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import { newId } from "@/lib/workflows/ids";
import type { ParameterValue } from "@/lib/workflows/types";
import { WfIcon } from "../icons";
import { ExpressionInput, fieldDropProps } from "./ExpressionInput";

type ConditionType = "string" | "number" | "boolean" | "dateTime" | "array" | "object";

interface Condition {
  id?: string;
  leftValue: unknown;
  rightValue?: unknown;
  operator: { type: ConditionType; operation: string; singleValue?: boolean };
}

interface Group {
  conditions: Condition[];
  combinator: "and" | "or";
  options?: { caseSensitive?: boolean; typeValidation?: "strict" | "loose" };
}

/** Mirrors OPERATIONS in lib/workflows/nodes/conditions.ts (that module imports Luxon, the server's). */
export const FILTER_OPERATIONS: Record<ConditionType, readonly string[]> = {
  string: ["exists", "notExists", "isEmpty", "isNotEmpty", "equals", "notEquals", "contains", "notContains", "startsWith", "notStartsWith", "endsWith", "notEndsWith", "regex", "notRegex"],
  number: ["exists", "notExists", "equals", "notEquals", "gt", "lt", "gte", "lte"],
  boolean: ["exists", "notExists", "true", "false", "equals", "notEquals"],
  dateTime: ["exists", "notExists", "equals", "notEquals", "after", "before", "afterOrEquals", "beforeOrEquals"],
  array: ["exists", "notExists", "isEmpty", "isNotEmpty", "contains", "notContains", "lengthEquals", "lengthNotEquals", "lengthGt", "lengthLt", "lengthGte", "lengthLte"],
  object: ["exists", "notExists", "isEmpty", "isNotEmpty"],
};

const SINGLE_VALUE = new Set(["exists", "notExists", "isEmpty", "isNotEmpty", "true", "false"]);

function asGroup(value: ParameterValue | undefined): Group {
  const record = value && typeof value === "object" && !Array.isArray(value) ? value as unknown as Partial<Group> : {};
  return {
    conditions: Array.isArray(record.conditions) ? record.conditions : [],
    combinator: record.combinator === "or" ? "or" : "and",
    options: record.options ?? { caseSensitive: true, typeValidation: "strict" },
  };
}

function text(value: unknown): string {
  if (value === undefined || value === null) return "";
  if (typeof value === "string") return value.startsWith("=") ? value.slice(1) : value;
  return JSON.stringify(value);
}

/** Typing `{{` makes the value an expression, as in n8n (stored with a leading "="). */
export function storedValue(input: string): string {
  return input.includes("{{") ? `=${input}` : input;
}

export function isExpressionText(value: unknown): boolean {
  return typeof value === "string" && value.startsWith("=");
}

export function FilterEditor({ value, readOnly, onChange }: { value: ParameterValue | undefined; readOnly?: boolean; onChange: (value: ParameterValue, key?: string) => void }) {
  const { t } = useI18n();
  const group = asGroup(value);
  // The value that just became an expression keeps the caret (its field switches).
  const [converted, setConverted] = useState<string | null>(null);
  const write = (next: Group, key?: string) => onChange(next as unknown as ParameterValue, key);
  const update = (index: number, patch: Partial<Condition>, key?: string) =>
    write({ ...group, conditions: group.conditions.map((condition, at) => (at === index ? { ...condition, ...patch } : condition)) }, key);
  return (
    <div className="wf-filter">
      {group.conditions.map((condition, index) => {
        const single = SINGLE_VALUE.has(condition.operator.operation);
        return (
          <div key={condition.id ?? index} className="wf-condition">
            {index > 0 && <span className="wf-combinator-label">{t(`workflows.filter.${group.combinator}`)}</span>}
            <div className="wf-condition-row">
              {isExpressionText(condition.leftValue) ? (
                <div className="wf-condition-expr">
                  <ExpressionInput id={`cond-${condition.id ?? index}-left`} label={t("workflows.filter.value1")} value={String(condition.leftValue).slice(1)} {...(readOnly ? { readOnly } : {})}
                    autoFocusEnd={converted === `${index}.left`} onChange={(next) => update(index, { leftValue: `=${next}` }, `cond.${index}.left`)} />
                </div>
              ) : (
                <input className="wf-input wf-mono" value={text(condition.leftValue)} placeholder={t("workflows.filter.value1")} aria-label={t("workflows.filter.value1")} readOnly={readOnly}
                  onChange={(event) => {
                    const next = storedValue(event.target.value);
                    if (isExpressionText(next)) setConverted(`${index}.left`);
                    update(index, { leftValue: next }, `cond.${index}.left`);
                  }}
                  {...fieldDropProps(condition.leftValue, readOnly, (next) => update(index, { leftValue: next }))} />
              )}
              <select className="wf-input wf-input-narrow" aria-label={t("workflows.filter.operator")} disabled={readOnly}
                value={`${condition.operator.type}:${condition.operator.operation}`}
                onChange={(event) => {
                  const [type, operation] = event.target.value.split(":") as [ConditionType, string];
                  update(index, { operator: { type, operation, ...(SINGLE_VALUE.has(operation) ? { singleValue: true } : {}) } });
                }}>
                {(Object.keys(FILTER_OPERATIONS) as ConditionType[]).map((type) => (
                  <optgroup key={type} label={t(`workflows.filter.type.${type}`)}>
                    {FILTER_OPERATIONS[type].map((operation) => <option key={operation} value={`${type}:${operation}`}>{t(`workflows.filter.op.${operation}`)}</option>)}
                  </optgroup>
                ))}
              </select>
              {!single && (isExpressionText(condition.rightValue) ? (
                <div className="wf-condition-expr">
                  <ExpressionInput id={`cond-${condition.id ?? index}-right`} label={t("workflows.filter.value2")} value={String(condition.rightValue).slice(1)} {...(readOnly ? { readOnly } : {})}
                    autoFocusEnd={converted === `${index}.right`} onChange={(next) => update(index, { rightValue: `=${next}` }, `cond.${index}.right`)} />
                </div>
              ) : (
                <input className="wf-input wf-mono" value={text(condition.rightValue)} placeholder={t("workflows.filter.value2")} aria-label={t("workflows.filter.value2")} readOnly={readOnly}
                  onChange={(event) => {
                    const next = storedValue(event.target.value);
                    if (isExpressionText(next)) setConverted(`${index}.right`);
                    update(index, { rightValue: next }, `cond.${index}.right`);
                  }}
                  {...fieldDropProps(condition.rightValue, readOnly, (next) => update(index, { rightValue: next }))} />
              ))}
              {!readOnly && (
                <button type="button" className="wf-icon-btn" aria-label={t("workflows.filter.remove")} onClick={() => write({ ...group, conditions: group.conditions.filter((_, at) => at !== index) })}>
                  <WfIcon name="trash" size={14} />
                </button>
              )}
            </div>
          </div>
        );
      })}
      {!readOnly && (
        <div className="wf-row">
          <button type="button" className="wf-btn wf-btn-ghost wf-btn-sm" onClick={() => write({
            ...group,
            conditions: [...group.conditions, { id: newId(8), leftValue: "", rightValue: "", operator: { type: "string", operation: "equals" } }],
          })}>
            <WfIcon name="plus" size={14} /> {t("workflows.filter.add")}
          </button>
          {group.conditions.length > 1 && (
            <select className="wf-input wf-input-narrow" aria-label={t("workflows.filter.combinator")} value={group.combinator}
              onChange={(event) => write({ ...group, combinator: event.target.value === "or" ? "or" : "and" })}>
              <option value="and">{t("workflows.filter.and")}</option>
              <option value="or">{t("workflows.filter.or")}</option>
            </select>
          )}
          <label className="wf-check">
            <input type="checkbox" checked={group.options?.typeValidation === "loose"} disabled={readOnly}
              onChange={(event) => write({ ...group, options: { ...group.options, typeValidation: event.target.checked ? "loose" : "strict" } })} />
            {t("workflows.filter.loose")}
          </label>
        </div>
      )}
    </div>
  );
}
