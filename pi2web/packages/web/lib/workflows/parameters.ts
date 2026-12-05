// [agentic-fork] Parameter helpers shared by engine, validation and the generated NDV forms.

import type { DisplayOptions, NodeProperty, OptionValue } from "./node-types";
import type { ParameterValue, Params } from "./types";

export function isExpressionValue(value: unknown): value is string {
  return typeof value === "string" && value.startsWith("=");
}

function sameValue(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  return JSON.stringify(left) === JSON.stringify(right);
}

/**
 * n8n's displayOptions: every `show` key must match one of its values, no `hide` key may.
 * Keys address sibling parameters; an expression value never matches (it is unknown until run).
 */
export function matchesDisplayOptions(displayOptions: DisplayOptions | undefined, params: Params): boolean {
  if (!displayOptions) return true;
  for (const [key, values] of Object.entries(displayOptions.show ?? {})) {
    const actual = params[key];
    if (!values.some((value) => sameValue(value, actual))) return false;
  }
  for (const [key, values] of Object.entries(displayOptions.hide ?? {})) {
    const actual = params[key];
    if (values.some((value) => sameValue(value, actual))) return false;
  }
  return true;
}

/** Parameters with each visible property's default filled in (n8n keeps only set values). */
export function withDefaults(properties: readonly NodeProperty[], params: Params): Params {
  const result: Params = { ...params };
  for (const property of properties) {
    if (property.type === "notice") continue;
    if (!(property.name in result) && matchesDisplayOptions(property.displayOptions, result)) {
      result[property.name] = structuredClone(property.default);
    }
  }
  return result;
}

/** Visible property for a name (several may share it under different displayOptions). */
export function findVisibleProperty(properties: readonly NodeProperty[], name: string, params: Params): NodeProperty | undefined {
  const candidates = properties.filter((property) => property.name === name);
  return candidates.find((property) => matchesDisplayOptions(property.displayOptions, params)) ?? candidates[0];
}

/** Reads `a.b[0].c` style paths from a parameter object. */
export function getByPath(source: unknown, path: string): unknown {
  if (!path) return source;
  const parts = path.replace(/\[(\d+)\]/g, ".$1").split(".").filter(Boolean);
  let current: unknown = source;
  for (const part of parts) {
    if (current === null || current === undefined || typeof current !== "object") return undefined;
    current = (current as Record<string, unknown>)[part];
  }
  return current;
}

export function isEmptyParameter(value: ParameterValue | undefined): boolean {
  if (value === undefined || value === null) return true;
  if (typeof value === "string") return value.trim() === "" || value === "=";
  if (Array.isArray(value)) return value.length === 0;
  return false;
}

/** A choice of an options property, as opposed to a nested property of a collection. */
export function isOptionValue(option: OptionValue | NodeProperty): option is OptionValue {
  return "value" in option;
}

/** A collection's value as a record; anything else reads as empty. */
export function asRecord(value: ParameterValue | undefined): Record<string, ParameterValue> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, ParameterValue> : {};
}

/** Why a field's value is not valid, or null. */
export function parameterFieldError(property: NodeProperty, value: ParameterValue | undefined, t: (key: string, params?: Record<string, string | number>) => string): string | null {
  if (property.required && isEmptyParameter(value)) return t("workflows.form.required");
  if (property.type === "number" && typeof value === "number") {
    const { minValue, maxValue } = property.typeOptions ?? {};
    if (minValue !== undefined && value < minValue) return t("workflows.form.min", { value: minValue });
    if (maxValue !== undefined && value > maxValue) return t("workflows.form.max", { value: maxValue });
  }
  if (property.type === "json" && typeof value === "string" && !value.startsWith("=") && value.trim()) {
    try {
      JSON.parse(value);
    } catch {
      return t("workflows.form.invalidJson");
    }
  }
  return null;
}
