"use client";

// [agentic-fork] Field assignments of Edit Fields (`assignmentCollection`): name, type, value; the
// value may be an expression ("=…").

import { useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import { newId } from "@/lib/workflows/ids";
import type { ParameterValue } from "@/lib/workflows/types";
import { WfIcon } from "../icons";
import { isExpressionText, storedValue } from "./FilterEditor";
import { ExpressionInput, fieldDropProps } from "./ExpressionInput";

const TYPES = ["string", "number", "boolean", "array", "object"] as const;

interface Assignment {
  id?: string;
  name: string;
  type: (typeof TYPES)[number];
  value: unknown;
}

function asAssignments(value: ParameterValue | undefined): Assignment[] {
  const record = value && typeof value === "object" && !Array.isArray(value) ? value as { assignments?: unknown } : {};
  return Array.isArray(record.assignments) ? record.assignments as Assignment[] : [];
}

export function AssignmentEditor({ value, readOnly, onChange }: { value: ParameterValue | undefined; readOnly?: boolean; onChange: (value: ParameterValue, key?: string) => void }) {
  const { t } = useI18n();
  const assignments = asAssignments(value);
  // The value that just became an expression keeps the caret (its field switches).
  const [converted, setConverted] = useState<number | null>(null);
  const write = (next: Assignment[], key?: string) => onChange({ assignments: next } as unknown as ParameterValue, key);
  const update = (index: number, patch: Partial<Assignment>, key?: string) => write(assignments.map((entry, at) => (at === index ? { ...entry, ...patch } : entry)), key);
  return (
    <div className="wf-assignments">
      {assignments.length === 0 && <p className="wf-muted">{t("workflows.assign.empty")}</p>}
      {assignments.map((assignment, index) => {
        const raw = assignment.value === undefined || assignment.value === null ? "" : typeof assignment.value === "string" ? assignment.value : JSON.stringify(assignment.value);
        const expression = isExpressionText(assignment.value);
        return (
          <div key={assignment.id ?? index} className="wf-assignment">
            <input className="wf-input" value={assignment.name} placeholder={t("workflows.assign.name")} aria-label={t("workflows.assign.name")} readOnly={readOnly}
              onChange={(event) => update(index, { name: event.target.value }, `assign.${index}.name`)} />
            <select className="wf-input wf-input-narrow" value={assignment.type} aria-label={t("workflows.assign.type")} disabled={readOnly}
              onChange={(event) => update(index, { type: event.target.value as Assignment["type"] })}>
              {TYPES.map((type) => <option key={type} value={type}>{t(`workflows.filter.type.${type}`)}</option>)}
            </select>
            {assignment.type === "boolean" && !expression ? (
              <select className="wf-input" value={String(raw === "true" || assignment.value === true)} aria-label={t("workflows.assign.value")} disabled={readOnly}
                onChange={(event) => update(index, { value: event.target.value === "true" })}>
                <option value="true">true</option>
                <option value="false">false</option>
              </select>
            ) : expression ? (
              <div className="wf-assignment-expr">
                <ExpressionInput id={`assign-${assignment.id ?? index}`} label={t("workflows.assign.value")} value={raw.slice(1)} {...(readOnly ? { readOnly } : {})}
                  autoFocusEnd={converted === index} onChange={(next) => update(index, { value: `=${next}` }, `assign.${index}.value`)} />
              </div>
            ) : (
              <input className="wf-input wf-mono" value={raw} placeholder={t("workflows.assign.valuePlaceholder")} aria-label={t("workflows.assign.value")} readOnly={readOnly}
                onChange={(event) => {
                  const next = storedValue(event.target.value);
                  if (isExpressionText(next)) setConverted(index);
                  update(index, { value: next }, `assign.${index}.value`);
                }}
                {...fieldDropProps(assignment.value, readOnly, (next) => update(index, { value: next }))} />
            )}
            {!readOnly && (
              <button type="button" className="wf-icon-btn" aria-label={t("workflows.assign.remove")} onClick={() => write(assignments.filter((_, at) => at !== index))}>
                <WfIcon name="trash" size={14} />
              </button>
            )}
          </div>
        );
      })}
      {!readOnly && (
        <button type="button" className="wf-btn wf-btn-ghost wf-btn-sm" onClick={() => write([...assignments, { id: newId(8), name: "", type: "string", value: "" }])}>
          <WfIcon name="plus" size={14} /> {t("workflows.assign.add")}
        </button>
      )}
    </div>
  );
}
