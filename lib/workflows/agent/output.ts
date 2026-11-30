// [agentic-fork] Structured output (06 §11): the last JSON block of the answer, checked against a
// JSON Schema subset; provider error classes for fallback models (06 §5.3).

import type { FallbackTrigger } from "./plan";

/** The last ```json fenced block, else the last fenced block, else the whole text. */
export function extractJson(text: string): { value?: unknown; error?: string } {
  const fences = [...text.matchAll(/```(?:json|JSON)?[ \t]*\n([\s\S]*?)```/g)].map((match) => match[1]);
  const candidates = fences.length ? [fences[fences.length - 1]] : [text.trim()];
  // A bare answer may wrap the JSON in prose: try the outermost braces too.
  const first = text.indexOf("{");
  const last = text.lastIndexOf("}");
  if (!fences.length && first !== -1 && last > first) candidates.push(text.slice(first, last + 1));
  let error = "The answer holds no JSON";
  for (const candidate of candidates) {
    try {
      return { value: JSON.parse(candidate) };
    } catch (parseError) {
      error = `The JSON does not parse: ${parseError instanceof Error ? parseError.message : String(parseError)}`;
    }
  }
  return { error };
}

type Schema = Record<string, unknown>;

function typeMatches(value: unknown, type: string): boolean {
  switch (type) {
    case "object": return typeof value === "object" && value !== null && !Array.isArray(value);
    case "array": return Array.isArray(value);
    case "string": return typeof value === "string";
    case "integer": return typeof value === "number" && Number.isInteger(value);
    case "number": return typeof value === "number" && Number.isFinite(value);
    case "boolean": return typeof value === "boolean";
    case "null": return value === null;
    default: return true;
  }
}

/** Errors as `path: message`; the subset of 06 §5.3. */
export function validateJsonSchema(value: unknown, schema: Schema, path = "$"): string[] {
  const errors: string[] = [];
  if (!schema || typeof schema !== "object") return errors;
  if (Array.isArray(schema.anyOf)) {
    const ok = (schema.anyOf as Schema[]).some((option) => validateJsonSchema(value, option, path).length === 0);
    if (!ok) errors.push(`${path}: matches none of the allowed shapes`);
  }
  if (Array.isArray(schema.oneOf)) {
    const matches = (schema.oneOf as Schema[]).filter((option) => validateJsonSchema(value, option, path).length === 0).length;
    if (matches !== 1) errors.push(`${path}: must match exactly one allowed shape (matches ${matches})`);
  }
  if ("const" in schema && JSON.stringify(value) !== JSON.stringify(schema.const)) errors.push(`${path}: must be ${JSON.stringify(schema.const)}`);
  if (Array.isArray(schema.enum) && !schema.enum.some((option) => JSON.stringify(option) === JSON.stringify(value))) {
    errors.push(`${path}: must be one of ${schema.enum.map((option) => JSON.stringify(option)).join(", ")}`);
  }
  const types = Array.isArray(schema.type) ? schema.type as string[] : typeof schema.type === "string" ? [schema.type] : [];
  if (types.length && !types.some((type) => typeMatches(value, type))) {
    errors.push(`${path}: must be ${types.join(" or ")}`);
    return errors;
  }
  if (typeof value === "string") {
    if (typeof schema.minLength === "number" && value.length < schema.minLength) errors.push(`${path}: at least ${schema.minLength} characters`);
    if (typeof schema.maxLength === "number" && value.length > schema.maxLength) errors.push(`${path}: at most ${schema.maxLength} characters`);
    if (typeof schema.pattern === "string") {
      try {
        if (!new RegExp(schema.pattern).test(value)) errors.push(`${path}: must match /${schema.pattern}/`);
      } catch {
        // an invalid pattern in the schema checks nothing
      }
    }
  }
  if (typeof value === "number") {
    if (typeof schema.minimum === "number" && value < schema.minimum) errors.push(`${path}: at least ${schema.minimum}`);
    if (typeof schema.maximum === "number" && value > schema.maximum) errors.push(`${path}: at most ${schema.maximum}`);
  }
  if (Array.isArray(value) && schema.items && typeof schema.items === "object") {
    value.forEach((entry, index) => errors.push(...validateJsonSchema(entry, schema.items as Schema, `${path}[${index}]`)));
  }
  if (typeMatches(value, "object")) {
    const record = value as Record<string, unknown>;
    const properties = (schema.properties && typeof schema.properties === "object" ? schema.properties : {}) as Record<string, Schema>;
    for (const key of Array.isArray(schema.required) ? schema.required as string[] : []) {
      if (!(key in record)) errors.push(`${path}.${key}: is required`);
    }
    for (const [key, entry] of Object.entries(record)) {
      if (properties[key]) errors.push(...validateJsonSchema(entry, properties[key], `${path}.${key}`));
      else if (schema.additionalProperties === false) errors.push(`${path}.${key}: is not allowed`);
      else if (schema.additionalProperties && typeof schema.additionalProperties === "object") {
        errors.push(...validateJsonSchema(entry, schema.additionalProperties as Schema, `${path}.${key}`));
      }
    }
  }
  return errors.slice(0, 50);
}

export function structuredOutputInstruction(schema: Schema): string {
  return [
    "",
    "When you are done, end your answer with exactly one JSON code block (```json … ```) that matches this JSON Schema:",
    "```json",
    JSON.stringify(schema, null, 2),
    "```",
  ].join("\n");
}

export function correctionPrompt(errors: readonly string[], schema: Schema): string {
  return [
    "Your JSON does not match the required schema:",
    ...errors.map((error) => `- ${error}`),
    "",
    "Answer again with only one corrected JSON code block that matches:",
    "```json",
    JSON.stringify(schema, null, 2),
    "```",
  ].join("\n");
}

/** The fallback class of a provider error message (06 §5.3). */
export function classifyProviderError(message: string): FallbackTrigger {
  if (/\b429\b|rate.?limit|too many requests|quota/i.test(message)) return "rate_limit";
  if (/overload|\b529\b|\b503\b|capacity|unavailable/i.test(message)) return "overloaded";
  if (/context.{0,20}(length|window|overflow|too long|exceed)|maximum context|prompt is too long|too many tokens/i.test(message)) return "context_overflow";
  return "provider_error";
}
