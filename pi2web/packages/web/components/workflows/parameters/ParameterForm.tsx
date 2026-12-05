// [agentic-fork] Forms generated from a node type's `properties` (09-ui.md §6, 11 §2). Every field
// but `noDataExpression` options switches between Fixed and Expression; an expression is stored
// n8n-style with a leading "=".

import { useI18n } from "@/hooks/useI18n";
import type { NodeProperty } from "@/lib/workflows/node-types";
import { matchesDisplayOptions } from "@/lib/workflows/parameters";
import type { ParameterValue, Params } from "@/lib/workflows/types";
import { ParameterField } from "./ParameterField";

export interface ParameterFormProps {
  properties: readonly NodeProperty[];
  values: Params;
  nodeType: string;
  readOnly?: boolean;
  /** Plain values only (credential forms): no Fixed | Expression switch, no field drops. */
  noExpressions?: boolean;
  /** Fields that override an agent profile (06 §13), by name. */
  overrides?: Record<string, { unset: ParameterValue; profileValue?: string }> | undefined;
  /** `coalesceKey` groups keystrokes in one field into one undo step. */
  onChange: (name: string, value: ParameterValue | undefined, coalesceKey: string) => void;
}

export function ParameterForm({ properties, values, nodeType, readOnly, noExpressions, overrides, onChange }: ParameterFormProps) {
  const { t } = useI18n();
  const visible = properties.filter((property) => matchesDisplayOptions(property.displayOptions, values));
  if (!visible.length) return <p className="wf-muted wf-form-empty">{t("workflows.ndv.noParameters")}</p>;
  return (
    <div className="wf-form">
      {visible.map((property) => (
        <ParameterField
          key={`${property.name}:${property.displayName}`}
          property={property}
          value={values[property.name]}
          siblings={values}
          nodeType={nodeType}
          readOnly={readOnly}
          {...(noExpressions ? { noExpressions } : {})}
          {...(overrides?.[property.name] ? { override: overrides[property.name], onReset: () => onChange(property.name, overrides[property.name].unset, property.name) } : {})}
          onChange={(value, key) => onChange(property.name, value, key ?? property.name)}
          path={property.name}
        />
      ))}
    </div>
  );
}
