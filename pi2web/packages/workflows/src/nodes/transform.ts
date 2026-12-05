// Transformation nodes of P4 (05 "Daten-Nodes"): Date & Time, Crypto, Compare Datasets,
// HTML, Markdown, XML. Libraries run on the server only (luxon, node-html-parser, marked, turndown,
// fast-xml-parser), never in a client chunk.

import { createHash, createHmac, createSign, randomBytes, randomUUID } from "node:crypto";
import { DateTime, Duration, type DateTimeUnit, type DurationLikeObject } from "luxon";
import { WorkflowError } from "../errors.ts";
import type { ExecuteContext, NodeType, PortSpec } from "../node-types.ts";
import type { Item } from "../types.ts";
import { getField, setField } from "./item-fields.ts";

function withItem<T>(itemIndex: number, run: () => T): T {
  try {
    return run();
  } catch (error) {
    if (error && typeof error === "object") (error as { itemIndex?: number }).itemIndex ??= itemIndex;
    throw error;
  }
}

function toDateTime(value: unknown, zone: string, label = "The date"): DateTime {
  if (DateTime.isDateTime(value)) return value.setZone(zone);
  if (value instanceof Date) return DateTime.fromJSDate(value, { zone });
  if (typeof value === "number") return DateTime.fromMillis(value > 1e11 ? value : value * 1000, { zone });
  const text = String(value ?? "").trim();
  if (!text) throw new WorkflowError("invalid_parameter", `${label} is empty`);
  for (const parse of [DateTime.fromISO, DateTime.fromRFC2822, DateTime.fromHTTP, DateTime.fromSQL]) {
    const parsed = parse(text, { zone, setZone: true });
    if (parsed.isValid) return parsed;
  }
  const loose = Date.parse(text);
  if (Number.isFinite(loose)) return DateTime.fromMillis(loose, { zone });
  throw new WorkflowError("invalid_parameter", `${label} "${text}" is not a date`);
}

const UNITS = [
  { name: "Years", value: "years" }, { name: "Quarters", value: "quarters" }, { name: "Months", value: "months" }, { name: "Weeks", value: "weeks" },
  { name: "Days", value: "days" }, { name: "Hours", value: "hours" }, { name: "Minutes", value: "minutes" }, { name: "Seconds", value: "seconds" },
  { name: "Milliseconds", value: "milliseconds" },
];

const node = (name: string, displayName: string, description: string, aliases: string[], icon: string, properties: NodeType["properties"], execute: NonNullable<NodeType["execute"]>, extra: Partial<NodeType> = {}): NodeType => ({
  apiVersion: 1, name, displayName, description, icon, group: ["transform"], aliases, versions: [1], defaultVersion: 1,
  inputs: [{ type: "main" }], outputs: [{ type: "main" }], properties, execute, ...extra,
});

// ---- Date & Time ---------------------------------------------------------------------------

export const dateTimeNode = node("dateTime", "Date & Time", "Adds, subtracts, formats, compares and rounds dates", ["date", "time", "format date", "luxon"], "builtin:clock", [
  { name: "operation", displayName: "Operation", type: "options", default: "formatDate", noDataExpression: true, options: [
    { name: "Get current date", value: "getCurrentDate" },
    { name: "Add to a date", value: "addToDate" },
    { name: "Subtract from a date", value: "subtractFromDate" },
    { name: "Format a date", value: "formatDate" },
    { name: "Get time between dates", value: "getTimeBetweenDates" },
    { name: "Extract part of a date", value: "extractDate" },
    { name: "Round a date", value: "roundDate" },
  ] },
  { name: "date", displayName: "Date", type: "string", default: "={{ $json.date }}", displayOptions: { hide: { operation: ["getCurrentDate", "getTimeBetweenDates"] } } },
  { name: "includeTime", displayName: "Include the time", type: "boolean", default: true, displayOptions: { show: { operation: ["getCurrentDate"] } } },
  { name: "duration", displayName: "Duration", type: "number", default: 1, displayOptions: { show: { operation: ["addToDate", "subtractFromDate"] } } },
  { name: "timeUnit", displayName: "Unit", type: "options", default: "days", options: UNITS, displayOptions: { show: { operation: ["addToDate", "subtractFromDate"] } } },
  { name: "format", displayName: "Format", type: "options", default: "iso", displayOptions: { show: { operation: ["formatDate"] } }, options: [
    { name: "ISO 8601", value: "iso" },
    { name: "Date (2026-11-30)", value: "yyyy-MM-dd" },
    { name: "Date and time (2026-11-30 14:05)", value: "yyyy-MM-dd HH:mm" },
    { name: "Unix seconds", value: "unixSeconds" },
    { name: "Unix milliseconds", value: "unixMs" },
    { name: "Custom", value: "custom" },
  ] },
  { name: "customFormat", displayName: "Custom format (Luxon tokens)", type: "string", default: "dd.MM.yyyy", displayOptions: { show: { operation: ["formatDate"], format: ["custom"] } } },
  { name: "startDate", displayName: "Start date", type: "string", default: "", displayOptions: { show: { operation: ["getTimeBetweenDates"] } } },
  { name: "endDate", displayName: "End date", type: "string", default: "={{ $now }}", displayOptions: { show: { operation: ["getTimeBetweenDates"] } } },
  { name: "units", displayName: "Units", type: "multiOptions", default: ["days"], options: UNITS, displayOptions: { show: { operation: ["getTimeBetweenDates"] } } },
  { name: "part", displayName: "Part", type: "options", default: "month", displayOptions: { show: { operation: ["extractDate"] } }, options: [
    { name: "Year", value: "year" }, { name: "Month", value: "month" }, { name: "Week", value: "weekNumber" }, { name: "Day", value: "day" },
    { name: "Weekday (1 = Monday)", value: "weekday" }, { name: "Hour", value: "hour" }, { name: "Minute", value: "minute" }, { name: "Second", value: "second" },
  ] },
  { name: "mode", displayName: "Round", type: "options", default: "roundDown", displayOptions: { show: { operation: ["roundDate"] } }, options: [
    { name: "Down (start of)", value: "roundDown" }, { name: "Up (end of)", value: "roundUp" },
  ] },
  { name: "toNearest", displayName: "To the", type: "options", default: "day", displayOptions: { show: { operation: ["roundDate"] } }, options: [
    { name: "Year", value: "year" }, { name: "Month", value: "month" }, { name: "Week", value: "week" }, { name: "Day", value: "day" }, { name: "Hour", value: "hour" }, { name: "Minute", value: "minute" },
  ] },
  { name: "outputFieldName", displayName: "Output field", type: "string", default: "result" },
], async (ctx) => {
  const zone = ctx.workflow.timezone || "UTC";
  return [ctx.getInputData().map((item, itemIndex) => withItem(itemIndex, () => {
    const operation = ctx.getNodeParameter<string>("operation", itemIndex, "formatDate");
    const field = ctx.getNodeParameter<string>("outputFieldName", itemIndex, "result") || "result";
    let result: unknown;
    if (operation === "getCurrentDate") {
      const now = DateTime.now().setZone(zone);
      result = ctx.getNodeParameter<boolean>("includeTime", itemIndex, true) ? now.toISO() : now.toISODate();
    } else if (operation === "getTimeBetweenDates") {
      const start = toDateTime(ctx.getNodeParameter("startDate", itemIndex, ""), zone, "The start date");
      const end = toDateTime(ctx.getNodeParameter("endDate", itemIndex, ""), zone, "The end date");
      const units = (ctx.getNodeParameter<string[]>("units", itemIndex, ["days"]) ?? ["days"]) as (keyof DurationLikeObject)[];
      result = end.diff(start, units.length ? units : ["days"]).toObject();
    } else {
      const date = toDateTime(ctx.getNodeParameter("date", itemIndex, ""), zone);
      switch (operation) {
        case "addToDate":
        case "subtractFromDate": {
          const amount = Number(ctx.getNodeParameter<number>("duration", itemIndex, 1));
          const unit = ctx.getNodeParameter<string>("timeUnit", itemIndex, "days");
          const duration = Duration.fromObject({ [unit]: amount });
          result = (operation === "addToDate" ? date.plus(duration) : date.minus(duration)).toISO();
          break;
        }
        case "formatDate": {
          const format = ctx.getNodeParameter<string>("format", itemIndex, "iso");
          result = format === "iso" ? date.toISO()
            : format === "unixSeconds" ? Math.floor(date.toSeconds())
            : format === "unixMs" ? date.toMillis()
            : date.toFormat(format === "custom" ? ctx.getNodeParameter<string>("customFormat", itemIndex, "dd.MM.yyyy") : format);
          break;
        }
        case "extractDate":
          result = date.get(ctx.getNodeParameter<string>("part", itemIndex, "month") as keyof DateTime);
          break;
        case "roundDate": {
          const unit = ctx.getNodeParameter<string>("toNearest", itemIndex, "day") as DateTimeUnit;
          result = (ctx.getNodeParameter<string>("mode", itemIndex, "roundDown") === "roundUp" ? date.endOf(unit) : date.startOf(unit)).toISO();
          break;
        }
        default:
          throw new WorkflowError("invalid_parameter", `Unknown operation "${operation}"`);
      }
    }
    const json = structuredClone(item.json);
    setField(json, field, result);
    return { json, ...(item.binary ? { binary: item.binary } : {}), pairedItem: { item: itemIndex } };
  }))];
});

// ---- Crypto --------------------------------------------------------------------------------

export const cryptoNode = node("crypto", "Crypto", "Hashes, signs with HMAC or a key, or generates random values", ["hash", "hmac", "uuid", "md5", "sha256", "random"], "builtin:key", [
  { name: "action", displayName: "Action", type: "options", default: "hash", noDataExpression: true, options: [
    { name: "Hash", value: "hash" }, { name: "HMAC", value: "hmac" }, { name: "Sign", value: "sign" }, { name: "Generate", value: "generate" },
  ] },
  { name: "type", displayName: "Algorithm", type: "options", default: "SHA256", displayOptions: { show: { action: ["hash", "hmac"] } }, options: [
    { name: "MD5", value: "MD5" }, { name: "SHA1", value: "SHA1" }, { name: "SHA256", value: "SHA256" }, { name: "SHA384", value: "SHA384" }, { name: "SHA512", value: "SHA512" },
  ] },
  { name: "value", displayName: "Value", type: "string", default: "", displayOptions: { hide: { action: ["generate"] } } },
  { name: "secret", displayName: "Secret", type: "string", default: "", typeOptions: { password: true }, displayOptions: { show: { action: ["hmac"] } } },
  { name: "algorithm", displayName: "Algorithm", type: "options", default: "RSA-SHA256", displayOptions: { show: { action: ["sign"] } }, options: [{ name: "RSA-SHA256", value: "RSA-SHA256" }, { name: "RSA-SHA512", value: "RSA-SHA512" }] },
  { name: "privateKey", displayName: "Private key (PEM)", type: "string", default: "", typeOptions: { password: true, rows: 4 }, displayOptions: { show: { action: ["sign"] } } },
  { name: "encoding", displayName: "Encoding", type: "options", default: "hex", displayOptions: { hide: { action: ["generate"] } }, options: [{ name: "Hex", value: "hex" }, { name: "Base64", value: "base64" }] },
  { name: "encodingType", displayName: "Generate", type: "options", default: "uuid", displayOptions: { show: { action: ["generate"] } }, options: [
    { name: "UUID", value: "uuid" }, { name: "Hex string", value: "hex" }, { name: "Base64 string", value: "base64" }, { name: "Alphanumeric string", value: "ascii" },
  ] },
  { name: "stringLength", displayName: "Length", type: "number", default: 32, typeOptions: { minValue: 1, maxValue: 4096 }, displayOptions: { show: { action: ["generate"], encodingType: ["hex", "base64", "ascii"] } } },
  { name: "dataPropertyName", displayName: "Output field", type: "string", default: "data" },
], async (ctx) => {
  return [ctx.getInputData().map((item, itemIndex) => withItem(itemIndex, () => {
    const action = ctx.getNodeParameter<string>("action", itemIndex, "hash");
    const field = ctx.getNodeParameter<string>("dataPropertyName", itemIndex, "data") || "data";
    const encoding = ctx.getNodeParameter<string>("encoding", itemIndex, "hex") === "base64" ? "base64" : "hex";
    const value = String(ctx.getNodeParameter("value", itemIndex, "") ?? "");
    let result: string;
    if (action === "hash") result = createHash(ctx.getNodeParameter<string>("type", itemIndex, "SHA256").toLowerCase()).update(value).digest(encoding);
    else if (action === "hmac") result = createHmac(ctx.getNodeParameter<string>("type", itemIndex, "SHA256").toLowerCase(), String(ctx.getNodeParameter("secret", itemIndex, ""))).update(value).digest(encoding);
    else if (action === "sign") {
      const key = String(ctx.getNodeParameter("privateKey", itemIndex, ""));
      if (!key.trim()) throw new WorkflowError("invalid_parameter", "A private key is required");
      result = createSign(ctx.getNodeParameter<string>("algorithm", itemIndex, "RSA-SHA256")).update(value).sign(key, encoding);
    } else {
      const kind = ctx.getNodeParameter<string>("encodingType", itemIndex, "uuid");
      const length = Math.min(4096, Math.max(1, Math.floor(Number(ctx.getNodeParameter<number>("stringLength", itemIndex, 32))) || 32));
      if (kind === "uuid") result = randomUUID();
      else if (kind === "ascii") {
        const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
        const bytes = randomBytes(length);
        result = Array.from(bytes, (byte) => alphabet[byte % alphabet.length]).join("");
      } else result = randomBytes(length).toString(kind === "hex" ? "hex" : "base64").slice(0, length);
    }
    const json = structuredClone(item.json);
    setField(json, field, result);
    return { json, ...(item.binary ? { binary: item.binary } : {}), pairedItem: { item: itemIndex } };
  }))];
});

// ---- Compare Datasets ----------------------------------------------------------------------

export const compareDatasetsNode = node("compareDatasets", "Compare Datasets", "Compares two inputs by key fields: only in A, the same, different, only in B", ["diff", "compare", "sync"], "builtin:merge", [
  {
    name: "mergeByFields",
    displayName: "Match by fields",
    type: "fixedCollection",
    typeOptions: { multipleValues: true },
    default: { values: [{ field1: "id", field2: "id" }] },
    options: [{ name: "values", displayName: "Fields", type: "collection", default: {}, options: [
      { name: "field1", displayName: "Field in input A", type: "string", default: "" },
      { name: "field2", displayName: "Field in input B", type: "string", default: "" },
    ] }],
  },
  { name: "skipFields", displayName: "Fields to ignore when comparing", type: "string", default: "" },
], async (ctx) => {
  const inputA = ctx.getInputData(0);
  const inputB = ctx.getInputData(1);
  const fields = (ctx.getNodeParameter<{ values?: { field1?: string; field2?: string }[] }>("mergeByFields", 0, {})?.values ?? []).flatMap((field) => field.field1 && field.field2 ? [{ field1: field.field1, field2: field.field2 }] : []);
  if (!fields.length) throw new WorkflowError("invalid_parameter", "Add the fields to match by");
  const skip = new Set(String(ctx.getNodeParameter("skipFields", 0, "") ?? "").split(",").map((entry) => entry.trim()).filter(Boolean));
  const keyOf = (item: Item, side: "field1" | "field2") => JSON.stringify(fields.map((field) => getField(item.json, field[side])));
  const bByKey = new Map<string, { item: Item; index: number }>();
  inputB.forEach((item, index) => {
    if (!bByKey.has(keyOf(item, "field2"))) bByKey.set(keyOf(item, "field2"), { item, index });
  });
  const onlyA: Item[] = [];
  const same: Item[] = [];
  const different: Item[] = [];
  const matchedB = new Set<number>();
  inputA.forEach((item, index) => {
    const match = bByKey.get(keyOf(item, "field1"));
    if (!match) {
      onlyA.push({ ...item, pairedItem: { item: index, input: 0 } });
      return;
    }
    matchedB.add(match.index);
    const keys = new Set([...Object.keys(item.json), ...Object.keys(match.item.json)].filter((key) => !skip.has(key)));
    const differences: Record<string, { inputA: unknown; inputB: unknown }> = {};
    for (const key of keys) {
      if (JSON.stringify(item.json[key]) !== JSON.stringify(match.item.json[key])) differences[key] = { inputA: item.json[key] ?? null, inputB: match.item.json[key] ?? null };
    }
    if (Object.keys(differences).length) {
      different.push({ json: { keys: Object.fromEntries(fields.map((field) => [field.field1, getField(item.json, field.field1)])), different: differences }, pairedItem: [{ item: index, input: 0 }, { item: match.index, input: 1 }] });
    } else same.push({ ...item, pairedItem: [{ item: index, input: 0 }, { item: match.index, input: 1 }] });
  });
  const onlyB = inputB.map((item, index) => ({ item, index })).filter(({ index }) => !matchedB.has(index)).map(({ item, index }) => ({ ...item, pairedItem: { item: index, input: 1 } }));
  return [onlyA, same, different, onlyB];
}, {
  group: ["flow"],
  inputs: [{ type: "main", displayName: "Input A" }, { type: "main", displayName: "Input B" }] as PortSpec[],
  outputs: [{ type: "main", displayName: "In A only" }, { type: "main", displayName: "Same" }, { type: "main", displayName: "Different" }, { type: "main", displayName: "In B only" }],
  outputNames: ["In A only", "Same", "Different", "In B only"],
});

// ---- HTML ----------------------------------------------------------------------------------

function escapeHtml(value: unknown): string {
  return String(value ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

async function sourceText(ctx: ExecuteContext, itemIndex: number, item: Item, source: string, property: string): Promise<string> {
  if (source === "binary") return (await ctx.helpers.getBinaryDataBuffer(itemIndex, property)).toString("utf8");
  const value = getField(item.json, property);
  if (typeof value !== "string") throw new WorkflowError("invalid_parameter", `Field "${property}" holds no text`, { itemIndex });
  return value;
}

export const htmlNode = node("html", "HTML", "Extracts content with CSS selectors, renders a template, or turns items into a table", ["scrape", "css selector", "extract", "table"], "builtin:file", [
  { name: "operation", displayName: "Operation", type: "options", default: "extractHtmlContent", noDataExpression: true, options: [
    { name: "Extract content", value: "extractHtmlContent" },
    { name: "Generate from a template", value: "generateHtmlTemplate" },
    { name: "Convert items to a table", value: "convertToHtmlTable" },
  ] },
  { name: "sourceData", displayName: "Source", type: "options", default: "json", displayOptions: { show: { operation: ["extractHtmlContent"] } }, options: [{ name: "A field", value: "json" }, { name: "A file (binary)", value: "binary" }] },
  { name: "dataPropertyName", displayName: "Field or binary property", type: "string", default: "data", displayOptions: { show: { operation: ["extractHtmlContent"] } } },
  {
    name: "extractionValues",
    displayName: "Values to extract",
    type: "fixedCollection",
    typeOptions: { multipleValues: true },
    default: { values: [{ key: "", cssSelector: "", returnValue: "text" }] },
    displayOptions: { show: { operation: ["extractHtmlContent"] } },
    options: [{ name: "values", displayName: "Value", type: "collection", default: {}, options: [
      { name: "key", displayName: "Key", type: "string", default: "" },
      { name: "cssSelector", displayName: "CSS selector", type: "string", default: "" },
      { name: "returnValue", displayName: "Return", type: "options", default: "text", options: [
        { name: "Text", value: "text" }, { name: "HTML", value: "html" }, { name: "Attribute", value: "attribute" }, { name: "Input value", value: "value" },
      ] },
      { name: "attribute", displayName: "Attribute", type: "string", default: "href", displayOptions: { show: { returnValue: ["attribute"] } } },
      { name: "returnArray", displayName: "All matches (list)", type: "boolean", default: false },
    ] }],
  },
  { name: "html", displayName: "HTML template", type: "string", default: "<p>{{ $json.text }}</p>", typeOptions: { rows: 6 }, displayOptions: { show: { operation: ["generateHtmlTemplate"] } } },
], async (ctx) => {
  const items = ctx.getInputData();
  const operation = ctx.getNodeParameter<string>("operation", 0, "extractHtmlContent");
  if (operation === "convertToHtmlTable") {
    const columns = [...new Set(items.flatMap((item) => Object.keys(item.json)))];
    const rows = items.map((item) => `<tr>${columns.map((column) => `<td>${escapeHtml(typeof item.json[column] === "object" ? JSON.stringify(item.json[column]) : item.json[column])}</td>`).join("")}</tr>`).join("");
    return [[{ json: { table: `<table><thead><tr>${columns.map((column) => `<th>${escapeHtml(column)}</th>`).join("")}</tr></thead><tbody>${rows}</tbody></table>` }, pairedItem: items.map((_, index) => ({ item: index })) }]];
  }
  if (operation === "generateHtmlTemplate") {
    return [items.map((item, itemIndex) => ({ json: { html: String(ctx.getNodeParameter("html", itemIndex, "") ?? "") }, pairedItem: { item: itemIndex } }))];
  }
  const { parse } = await import("node-html-parser");
  const output: Item[] = [];
  for (const [itemIndex, item] of items.entries()) {
    const text = await sourceText(ctx, itemIndex, item, ctx.getNodeParameter<string>("sourceData", itemIndex, "json"), ctx.getNodeParameter<string>("dataPropertyName", itemIndex, "data"));
    const root = parse(text);
    const json: Record<string, unknown> = {};
    for (const value of ctx.getNodeParameter<{ values?: { key?: string; cssSelector?: string; returnValue?: string; attribute?: string; returnArray?: boolean }[] }>("extractionValues", itemIndex, {})?.values ?? []) {
      if (!value.key || !value.cssSelector) continue;
      let matches;
      try {
        matches = root.querySelectorAll(value.cssSelector);
      } catch {
        throw new WorkflowError("invalid_parameter", `"${value.cssSelector}" is not a valid CSS selector`, { itemIndex });
      }
      const read = (element: (typeof matches)[number]) => value.returnValue === "html" ? element.innerHTML
        : value.returnValue === "attribute" ? element.getAttribute(value.attribute || "href") ?? null
        : value.returnValue === "value" ? element.getAttribute("value") ?? null
        : element.textContent.replace(/\s+/g, " ").trim();
      json[value.key] = value.returnArray ? matches.map(read) : matches[0] ? read(matches[0]) : null;
    }
    output.push({ json, pairedItem: { item: itemIndex } });
  }
  return [output];
});

// ---- Markdown ------------------------------------------------------------------------------

export const markdownNode = node("markdown", "Markdown", "Converts Markdown to HTML or HTML to Markdown", ["md", "html to markdown"], "builtin:note", [
  { name: "mode", displayName: "Mode", type: "options", default: "markdownToHtml", noDataExpression: true, options: [
    { name: "Markdown to HTML", value: "markdownToHtml" },
    { name: "HTML to Markdown", value: "htmlToMarkdown" },
  ] },
  { name: "input", displayName: "Input", type: "string", default: "={{ $json.text }}", typeOptions: { rows: 4 } },
  { name: "destinationKey", displayName: "Output field", type: "string", default: "data" },
], async (ctx) => {
  const toHtml = ctx.getNodeParameter<string>("mode", 0, "markdownToHtml") === "markdownToHtml";
  const { marked } = await import("marked");
  const TurndownService = toHtml ? undefined : (await import("turndown")).default;
  const turndown = TurndownService ? new TurndownService({ headingStyle: "atx", codeBlockStyle: "fenced" }) : undefined;
  const convert = async (input: string) => turndown ? turndown.turndown(input) : await marked.parse(input);
  return [await Promise.all(ctx.getInputData().map(async (item, itemIndex) => {
    const input = String(ctx.getNodeParameter("input", itemIndex, "") ?? "");
    const json = structuredClone(item.json);
    setField(json, ctx.getNodeParameter<string>("destinationKey", itemIndex, "data") || "data", await convert(input));
    return { json, ...(item.binary ? { binary: item.binary } : {}), pairedItem: { item: itemIndex } };
  }))];
});

// ---- XML -----------------------------------------------------------------------------------

export const xmlNode = node("xml", "XML", "Converts XML to JSON or JSON to XML", ["xml", "parse xml"], "builtin:braces", [
  { name: "mode", displayName: "Mode", type: "options", default: "xmlToJson", noDataExpression: true, options: [
    { name: "XML to JSON", value: "xmlToJson" },
    { name: "JSON to XML", value: "jsonToXml" },
  ] },
  { name: "dataPropertyName", displayName: "Field", type: "string", default: "data", description: "XML to JSON: the field with the XML; JSON to XML: where the XML goes" },
  { name: "options", displayName: "Options", type: "collection", default: {}, options: [
    { name: "attributePrefix", displayName: "Attribute prefix", type: "string", default: "@_" },
    { name: "ignoreAttributes", displayName: "Ignore attributes", type: "boolean", default: false },
    { name: "rootName", displayName: "Root element (JSON to XML)", type: "string", default: "root" },
  ] },
], async (ctx) => {
  const { XMLParser, XMLBuilder } = await import("fast-xml-parser");
  return [ctx.getInputData().map((item, itemIndex) => withItem(itemIndex, () => {
    const field = ctx.getNodeParameter<string>("dataPropertyName", itemIndex, "data") || "data";
    const options = ctx.getNodeParameter<{ attributePrefix?: string; ignoreAttributes?: boolean; rootName?: string }>("options", itemIndex, {}) ?? {};
    const config = { attributeNamePrefix: options.attributePrefix ?? "@_", ignoreAttributes: options.ignoreAttributes === true, processEntities: true };
    if (ctx.getNodeParameter<string>("mode", itemIndex, "xmlToJson") === "xmlToJson") {
      const xml = getField(item.json, field);
      if (typeof xml !== "string") throw new WorkflowError("invalid_parameter", `Field "${field}" holds no XML text`);
      let parsed: unknown;
      try {
        parsed = new XMLParser(config).parse(xml, true);
      } catch (error) {
        throw new WorkflowError("invalid_parameter", `The XML is not valid: ${error instanceof Error ? error.message : String(error)}`);
      }
      return { json: (parsed && typeof parsed === "object" ? parsed : { value: parsed }) as Record<string, unknown>, pairedItem: { item: itemIndex } };
    }
    const xml = new XMLBuilder({ ...config, format: true }).build({ [options.rootName || "root"]: item.json }) as string;
    const json: Record<string, unknown> = {};
    setField(json, field, xml);
    return { json, pairedItem: { item: itemIndex } };
  }))];
});

export const TRANSFORM_NODES: readonly NodeType[] = [dateTimeNode, cryptoNode, compareDatasetsNode, htmlNode, markdownNode, xmlNode];
