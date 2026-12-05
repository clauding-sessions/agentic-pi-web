// File conversion nodes of P4 (05 "Daten-Nodes"): Convert to File, Extract from File
// (CSV, TSV, JSON, text, HTML table, ICS, XLSX, ODS), Compression (zip, gzip). The spreadsheet
// formats are read and written in ./spreadsheet.ts.

import { WorkflowError } from "../errors.ts";
import type { ExecuteContext, NodeType } from "../node-types.ts";
import type { BinaryRef, Item } from "../types.ts";
import { getField } from "./item-fields.ts";
import { itemsFromRows, rowsFromItems } from "./spreadsheet.ts";
import { ODS_MIME, readOds, writeOds } from "./ods.ts";
import { readXlsx, writeXlsx, XLSX_MIME } from "./xlsx.ts";

// ---- CSV -----------------------------------------------------------------------------------

export function toCsv(rows: Record<string, unknown>[], delimiter: string, header = true): string {
  const columns = [...new Set(rows.flatMap((row) => Object.keys(row)))];
  const cell = (value: unknown) => {
    const text = value === null || value === undefined ? "" : typeof value === "object" ? JSON.stringify(value) : String(value);
    return /["\r\n]/.test(text) || text.includes(delimiter) ? `"${text.replace(/"/g, '""')}"` : text;
  };
  const lines = rows.map((row) => columns.map((column) => cell(row[column])).join(delimiter));
  return `${[...(header ? [columns.map(cell).join(delimiter)] : []), ...lines].join("\r\n")}\r\n`;
}

/** RFC 4180 with any delimiter: quoted fields, doubled quotes, CRLF or LF. */
export function parseCsv(text: string, delimiter: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  const source = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index];
    if (quoted) {
      if (char === '"' && source[index + 1] === '"') {
        field += '"';
        index += 1;
      } else if (char === '"') quoted = false;
      else field += char;
      continue;
    }
    if (char === '"' && field === "") quoted = true;
    else if (char === delimiter) {
      row.push(field);
      field = "";
    } else if (char === "\n" || char === "\r") {
      if (char === "\r" && source[index + 1] === "\n") index += 1;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else field += char;
  }
  if (field !== "" || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((entry) => !(entry.length === 1 && entry[0] === ""));
}

// ---- ICS -----------------------------------------------------------------------------------

function icsDate(value: unknown): string {
  const date = new Date(String(value ?? ""));
  if (Number.isNaN(date.getTime())) throw new WorkflowError("invalid_parameter", `"${String(value)}" is not a date`);
  return date.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
}

function icsText(value: unknown): string {
  return String(value ?? "").replace(/\\/g, "\\\\").replace(/\n/g, "\\n").replace(/[,;]/g, (match) => `\\${match}`);
}

function toIcs(items: Item[]): string {
  const events = items.map((item, index) => [
    "BEGIN:VEVENT",
    `UID:${icsText(item.json.uid ?? `${Date.now().toString(36)}-${index}@pi-web`)}`,
    `DTSTAMP:${icsDate(new Date().toISOString())}`,
    `DTSTART:${icsDate(item.json.start)}`,
    ...(item.json.end ? [`DTEND:${icsDate(item.json.end)}`] : []),
    `SUMMARY:${icsText(item.json.title ?? item.json.summary ?? "")}`,
    ...(item.json.description ? [`DESCRIPTION:${icsText(item.json.description)}`] : []),
    ...(item.json.location ? [`LOCATION:${icsText(item.json.location)}`] : []),
    "END:VEVENT",
  ].join("\r\n"));
  return ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Pi2Web//Workflows//EN", ...events, "END:VCALENDAR", ""].join("\r\n");
}

function parseIcs(text: string): Record<string, unknown>[] {
  const lines = text.replace(/\r?\n[ \t]/g, "").split(/\r?\n/);
  const events: Record<string, unknown>[] = [];
  let current: Record<string, unknown> | null = null;
  const unescape = (value: string) => value.replace(/\\n/gi, "\n").replace(/\\([,;\\])/g, "$1");
  for (const line of lines) {
    if (line === "BEGIN:VEVENT") current = {};
    else if (line === "END:VEVENT" && current) {
      events.push(current);
      current = null;
    } else if (current) {
      const colon = line.indexOf(":");
      if (colon < 0) continue;
      const name = (line.slice(0, colon).split(";")[0] ?? "").toLowerCase();
      current[name === "summary" ? "title" : name === "dtstart" ? "start" : name === "dtend" ? "end" : name] = unescape(line.slice(colon + 1));
    }
  }
  return events;
}

// ---- Convert to File -----------------------------------------------------------------------

const FORMATS = [
  { name: "CSV", value: "csv" }, { name: "TSV", value: "tsv" }, { name: "JSON", value: "json" }, { name: "Text", value: "text" },
  { name: "HTML table", value: "html" }, { name: "iCalendar (ICS)", value: "ics" },
  { name: "Excel (XLSX)", value: "xlsx" }, { name: "OpenDocument spreadsheet (ODS)", value: "ods" },
];
const SPREADSHEETS = ["xlsx", "ods"];

export const convertToFileNode: NodeType = {
  apiVersion: 1,
  name: "convertToFile",
  displayName: "Convert to File",
  description: "Turns items into a CSV, TSV, JSON, text, HTML, ICS, XLSX or ODS file",
  icon: "builtin:file",
  group: ["transform"],
  aliases: ["csv", "export", "spreadsheet", "file"],
  versions: [1],
  defaultVersion: 1,
  inputs: [{ type: "main" }],
  outputs: [{ type: "main" }],
  properties: [
    { name: "operation", displayName: "Format", type: "options", default: "csv", noDataExpression: true, options: FORMATS },
    { name: "mode", displayName: "Mode", type: "options", default: "allItems", displayOptions: { show: { operation: ["json", "text"] } }, options: [
      { name: "All items into one file", value: "allItems" },
      { name: "One file per item", value: "eachItem" },
    ] },
    { name: "sourceProperty", displayName: "Text field", type: "string", default: "data", displayOptions: { show: { operation: ["text"] } } },
    { name: "binaryPropertyName", displayName: "Put the file in", type: "string", default: "data" },
    { name: "options", displayName: "Options", type: "collection", default: {}, options: [
      { name: "fileName", displayName: "File name", type: "string", default: "" },
      { name: "headerRow", displayName: "Header row (CSV/TSV/XLSX/ODS)", type: "boolean", default: true },
      { name: "delimiter", displayName: "Delimiter (CSV)", type: "string", default: "," },
      { name: "sheetName", displayName: "Sheet name (XLSX/ODS)", type: "string", default: "Sheet1" },
    ] },
  ],
  async execute(ctx) {
    const items = ctx.getInputData();
    const format = ctx.getNodeParameter<string>("operation", 0, "csv");
    const property = ctx.getNodeParameter<string>("binaryPropertyName", 0, "data") || "data";
    const options = ctx.getNodeParameter<{ fileName?: string; headerRow?: boolean; delimiter?: string; sheetName?: string }>("options", 0, {}) ?? {};
    const all = items.map((_, index) => ({ item: index }));
    if (SPREADSHEETS.includes(format)) {
      const rows = rowsFromItems(items.map((item) => item.json), options.headerRow !== false);
      const data = format === "xlsx" ? writeXlsx(rows, options.sheetName) : writeOds(rows, options.sheetName);
      const binary = await ctx.helpers.prepareBinaryData(Buffer.from(data), options.fileName?.trim() || `data.${format}`, format === "xlsx" ? XLSX_MIME : ODS_MIME);
      return [[{ json: {}, binary: { [property]: binary }, pairedItem: all }]];
    }
    const file = async (content: string, defaultName: string, mime: string): Promise<Record<string, BinaryRef>> => ({
      [property]: await ctx.helpers.prepareBinaryData(Buffer.from(content, "utf8"), options.fileName?.trim() || defaultName, mime),
    });
    if (format === "csv" || format === "tsv") {
      const delimiter = format === "tsv" ? "\t" : options.delimiter || ",";
      return [[{ json: {}, binary: await file(toCsv(items.map((item) => item.json), delimiter, options.headerRow !== false), `data.${format}`, format === "tsv" ? "text/tab-separated-values" : "text/csv"), pairedItem: all }]];
    }
    if (format === "html") {
      const columns = [...new Set(items.flatMap((item) => Object.keys(item.json)))];
      const escape = (value: unknown) => String(value ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
      const html = `<!doctype html><meta charset="utf-8"><table><thead><tr>${columns.map((column) => `<th>${escape(column)}</th>`).join("")}</tr></thead><tbody>${items.map((item) => `<tr>${columns.map((column) => `<td>${escape(typeof item.json[column] === "object" ? JSON.stringify(item.json[column]) : item.json[column])}</td>`).join("")}</tr>`).join("")}</tbody></table>`;
      return [[{ json: {}, binary: await file(html, "data.html", "text/html"), pairedItem: all }]];
    }
    if (format === "ics") return [[{ json: {}, binary: await file(toIcs(items), "calendar.ics", "text/calendar"), pairedItem: all }]];
    const each = ctx.getNodeParameter<string>("mode", 0, "allItems") === "eachItem";
    const text = (item: Item, itemIndex: number) => {
      if (format === "json") return JSON.stringify(item.json, null, 2);
      const value = getField(item.json, ctx.getNodeParameter<string>("sourceProperty", itemIndex, "data"));
      return typeof value === "string" ? value : JSON.stringify(value ?? "");
    };
    const extension = format === "json" ? "json" : "txt";
    const mime = format === "json" ? "application/json" : "text/plain";
    if (each) return [await Promise.all(items.map(async (item, itemIndex) => ({ json: item.json, binary: { ...(item.binary ?? {}), ...(await file(text(item, itemIndex), `data-${itemIndex + 1}.${extension}`, mime)) }, pairedItem: { item: itemIndex } })))];
    const content = format === "json" ? JSON.stringify(items.map((item) => item.json), null, 2) : items.map(text).join("\n");
    return [[{ json: {}, binary: await file(content, `data.${extension}`, mime), pairedItem: all }]];
  },
};

// ---- Extract from File ---------------------------------------------------------------------

export const extractFromFileNode: NodeType = {
  apiVersion: 1,
  name: "extractFromFile",
  displayName: "Extract from File",
  description: "Reads rows or data out of a CSV, TSV, JSON, text, ICS, XLSX or ODS file",
  icon: "builtin:file",
  group: ["transform"],
  aliases: ["csv", "import", "parse file", "read csv", "excel", "xlsx", "spreadsheet"],
  versions: [1],
  defaultVersion: 1,
  inputs: [{ type: "main" }],
  outputs: [{ type: "main" }],
  properties: [
    { name: "operation", displayName: "Format", type: "options", default: "csv", noDataExpression: true, options: FORMATS.filter((format) => format.value !== "html") },
    { name: "binaryPropertyName", displayName: "File in", type: "string", default: "data" },
    { name: "options", displayName: "Options", type: "collection", default: {}, options: [
      { name: "headerRow", displayName: "First row is the header (CSV/TSV/XLSX/ODS)", type: "boolean", default: true },
      { name: "delimiter", displayName: "Delimiter (CSV)", type: "string", default: "," },
      { name: "sheetName", displayName: "Sheet name (XLSX/ODS; empty: the first)", type: "string", default: "" },
      { name: "destinationKey", displayName: "Field for text", type: "string", default: "data" },
    ] },
  ],
  async execute(ctx: ExecuteContext) {
    const format = ctx.getNodeParameter<string>("operation", 0, "csv");
    const property = ctx.getNodeParameter<string>("binaryPropertyName", 0, "data") || "data";
    const options = ctx.getNodeParameter<{ headerRow?: boolean; delimiter?: string; sheetName?: string; destinationKey?: string }>("options", 0, {}) ?? {};
    const output: Item[] = [];
    for (const itemIndex of ctx.getInputData().keys()) {
      const buffer = await ctx.helpers.getBinaryDataBuffer(itemIndex, property);
      if (SPREADSHEETS.includes(format)) {
        let sheet;
        try {
          sheet = format === "xlsx" ? await readXlsx(buffer, options.sheetName?.trim() || undefined) : await readOds(buffer, options.sheetName?.trim() || undefined);
        } catch (error) {
          if (error instanceof WorkflowError) error.itemIndex ??= itemIndex;
          throw error;
        }
        for (const json of itemsFromRows(sheet.rows, options.headerRow !== false)) output.push({ json: json as Item["json"], pairedItem: { item: itemIndex } });
        continue;
      }
      const text = buffer.toString("utf8");
      if (format === "csv" || format === "tsv") {
        const rows = parseCsv(text, format === "tsv" ? "\t" : options.delimiter || ",");
        const header = options.headerRow !== false ? rows.shift() ?? [] : [];
        for (const row of rows) {
          const json: Record<string, unknown> = {};
          row.forEach((value, index) => {
            json[header[index] || `field_${index + 1}`] = value;
          });
          output.push({ json, pairedItem: { item: itemIndex } });
        }
      } else if (format === "json") {
        let parsed: unknown;
        try {
          parsed = JSON.parse(text);
        } catch {
          throw new WorkflowError("invalid_parameter", "The file is not valid JSON", { itemIndex });
        }
        for (const entry of Array.isArray(parsed) ? parsed : [parsed]) {
          output.push({ json: entry && typeof entry === "object" && !Array.isArray(entry) ? entry as Record<string, unknown> : { value: entry as never }, pairedItem: { item: itemIndex } });
        }
      } else if (format === "ics") {
        for (const event of parseIcs(text)) output.push({ json: event, pairedItem: { item: itemIndex } });
      } else {
        output.push({ json: { [options.destinationKey || "data"]: text }, pairedItem: { item: itemIndex } });
      }
    }
    return [output];
  },
};

// ---- Compression ---------------------------------------------------------------------------

export const compressionNode: NodeType = {
  apiVersion: 1,
  name: "compression",
  displayName: "Compression",
  description: "Packs files into zip or gzip, or unpacks them",
  icon: "builtin:file",
  group: ["transform"],
  aliases: ["zip", "unzip", "gzip", "archive"],
  versions: [1],
  defaultVersion: 1,
  inputs: [{ type: "main" }],
  outputs: [{ type: "main" }],
  properties: [
    { name: "operation", displayName: "Operation", type: "options", default: "compress", noDataExpression: true, options: [{ name: "Compress", value: "compress" }, { name: "Decompress", value: "decompress" }] },
    { name: "binaryPropertyName", displayName: "Binary properties", type: "string", default: "data", description: "Comma-separated for several files" },
    { name: "outputFormat", displayName: "Format", type: "options", default: "zip", displayOptions: { show: { operation: ["compress"] } }, options: [{ name: "Zip", value: "zip" }, { name: "Gzip", value: "gzip" }] },
    { name: "fileName", displayName: "File name", type: "string", default: "data.zip", displayOptions: { show: { operation: ["compress"], outputFormat: ["zip"] } } },
    { name: "outputPrefix", displayName: "Output property prefix", type: "string", default: "file_", displayOptions: { show: { operation: ["decompress"] } } },
  ],
  async execute(ctx) {
    const { gzipSync, gunzipSync, zipSync, unzipSync } = await import("fflate");
    const output: Item[] = [];
    for (const [itemIndex, item] of ctx.getInputData().entries()) {
      const properties = String(ctx.getNodeParameter("binaryPropertyName", itemIndex, "data") ?? "data").split(",").map((entry) => entry.trim()).filter(Boolean);
      if (ctx.getNodeParameter<string>("operation", itemIndex, "compress") === "compress") {
        if (ctx.getNodeParameter<string>("outputFormat", itemIndex, "zip") === "gzip") {
          const binary: Record<string, BinaryRef> = {};
          for (const property of properties) {
            const source = item.binary?.[property];
            const data = await ctx.helpers.getBinaryDataBuffer(itemIndex, property);
            binary[property] = await ctx.helpers.prepareBinaryData(Buffer.from(gzipSync(data)), `${source?.fileName ?? property}.gz`, "application/gzip");
          }
          output.push({ json: item.json, binary, pairedItem: { item: itemIndex } });
          continue;
        }
        const files: Record<string, Uint8Array> = {};
        for (const property of properties) {
          const name = item.binary?.[property]?.fileName ?? property;
          files[files[name] ? `${property}-${name}` : name] = await ctx.helpers.getBinaryDataBuffer(itemIndex, property);
        }
        const zipped = Buffer.from(zipSync(files));
        output.push({ json: item.json, binary: { data: await ctx.helpers.prepareBinaryData(zipped, ctx.getNodeParameter<string>("fileName", itemIndex, "data.zip") || "data.zip", "application/zip") }, pairedItem: { item: itemIndex } });
        continue;
      }
      const prefix = ctx.getNodeParameter<string>("outputPrefix", itemIndex, "file_") || "file_";
      const binary: Record<string, BinaryRef> = {};
      let count = 0;
      for (const property of properties) {
        const source = item.binary?.[property];
        const data = await ctx.helpers.getBinaryDataBuffer(itemIndex, property);
        const isZip = data[0] === 0x50 && data[1] === 0x4b;
        const isGzip = data[0] === 0x1f && data[1] === 0x8b;
        if (isZip) {
          for (const [name, content] of Object.entries(unzipSync(data))) {
            if (name.endsWith("/")) continue;
            binary[`${prefix}${count++}`] = await ctx.helpers.prepareBinaryData(Buffer.from(content), name);
          }
        } else if (isGzip) {
          binary[`${prefix}${count++}`] = await ctx.helpers.prepareBinaryData(Buffer.from(gunzipSync(data)), source?.fileName?.replace(/\.gz$/i, ""));
        } else {
          throw new WorkflowError("invalid_parameter", `"${property}" is neither zip nor gzip`, { itemIndex });
        }
      }
      output.push({ json: item.json, binary, pairedItem: { item: itemIndex } });
    }
    return [output];
  },
};

export const FILE_CONVERSION_NODES: readonly NodeType[] = [convertToFileNode, extractFromFileNode, compressionNode];
