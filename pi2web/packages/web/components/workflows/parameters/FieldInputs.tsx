// [agentic-fork] Fixed controls of the parameter form that keep state of their own: a number field that lets a
// half-typed value stand, and the sticky note's colour swatches.

import { useEffect, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import type { NodeProperty } from "@/lib/workflows/node-types";
import type { ParameterValue } from "@/lib/workflows/types";

export function NumberInput({ id, property, value, readOnly, onChange }: { id: string; property: NodeProperty; value: ParameterValue | undefined; readOnly?: boolean; onChange: (value: ParameterValue | undefined) => void }) {
  const [text, setText] = useState(value === undefined || value === null ? "" : String(value));
  useEffect(() => {
    setText((current) => (Number(current) === value ? current : value === undefined || value === null ? "" : String(value)));
  }, [value]);
  const precision = property.typeOptions?.numberPrecision;
  return (
    <input
      id={id}
      className="wf-input"
      type="number"
      inputMode="decimal"
      step={precision ? 1 / 10 ** precision : 1}
      min={property.typeOptions?.minValue}
      max={property.typeOptions?.maxValue}
      value={text}
      readOnly={readOnly}
      onChange={(event) => {
        setText(event.target.value);
        if (event.target.value.trim() === "") onChange(undefined);
        else if (!Number.isNaN(Number(event.target.value))) onChange(Number(event.target.value));
      }}
    />
  );
}

const STICKY_COLORS = [1, 2, 3, 4, 5, 6, 7] as const;

export function ColorPicker({ value, readOnly, onChange }: { value: number; readOnly?: boolean; onChange: (value: ParameterValue) => void }) {
  const { t } = useI18n();
  return (
    <div className="wf-colors" role="radiogroup" aria-label={t("workflows.form.color")}>
      {STICKY_COLORS.map((color) => (
        <button key={color} type="button" role="radio" aria-checked={value === color} aria-label={t("workflows.form.colorN", { n: color })}
          className={`wf-color-swatch wf-sticky-c${color}${value === color ? " is-on" : ""}`} disabled={readOnly} onClick={() => onChange(color)} />
      ))}
    </div>
  );
}
