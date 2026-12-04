// XLSX and ODS for Convert to File / Extract from File (05 "Daten-Nodes"). Both
// formats are a ZIP of XML parts, so this reads and writes them with the dependencies the file
// nodes already use (fflate, fast-xml-parser) instead of a spreadsheet library. Server-only.
//
// Reading covers what a workflow needs from a sheet: cell values (shared and inline strings,
// numbers, booleans, errors, formulas' cached values), dates by number format (XLSX) or value
// type (ODS), one sheet picked by name, merged-cell placeholders and repeated cells (ODS).

import { unzipSync, zipSync, type Unzipped, type Zippable } from "fflate";
import { WorkflowError } from "../errors.ts";

export type CellValue = string | number | boolean | null;
export interface Sheet {
  name: string;
  rows: CellValue[][];
}

/** Parts larger than this are refused before inflating (a ZIP bomb stays a ZIP). */
const MAX_PART_BYTES = 200 * 1024 * 1024;
const MAX_CELLS = 2_000_000;
const MAX_COLUMNS = 16_384;
const MAX_ROW_REPEAT = 10_000;

// ---- XML helpers (fast-xml-parser with preserveOrder) ----------------------------------------

type XmlNode = Record<string, unknown> & { ":@"?: Record<string, string> };

async function parseXml(text: string): Promise<XmlNode[]> {
  const { XMLParser } = await import("fast-xml-parser");
  const parser = new XMLParser({
    preserveOrder: true,
    ignoreAttributes: false,
    attributeNamePrefix: "",
    parseTagValue: false,
    parseAttributeValue: false,
    trimValues: false,
    processEntities: true,
    // Numeric character references (`&#10;` for a line break in a cell).
    htmlEntities: true,
  });
  return parser.parse(text) as XmlNode[];
}

function tagOf(node: XmlNode): string {
  for (const key of Object.keys(node)) if (key !== ":@") return key;
  return "";
}

function kids(node: XmlNode): XmlNode[] {
  const value = node[tagOf(node)];
  return Array.isArray(value) ? (value as XmlNode[]) : [];
}

function attr(node: XmlNode, name: string): string | undefined {
  return node[":@"]?.[name];
}

/** Local name without the namespace prefix, so `x:row` and `row` match alike. */
function local(tag: string): string {
  const index = tag.indexOf(":");
  return index < 0 ? tag : tag.slice(index + 1);
}

function child(nodes: XmlNode[], name: string): XmlNode | undefined {
  return nodes.find((node) => tagOf(node) === name || local(tagOf(node)) === name);
}

function children(nodes: XmlNode[], name: string): XmlNode[] {
  return nodes.filter((node) => tagOf(node) === name || local(tagOf(node)) === name);
}

function descend(nodes: XmlNode[], path: string[]): XmlNode[] {
  let current = nodes;
  for (const name of path) {
    const next = child(current, name);
    if (!next) return [];
    current = kids(next);
  }
  return current;
}

/** All text below the nodes, leaving out phonetic runs (`rPh`) of XLSX. */
function textOf(nodes: XmlNode[]): string {
  let out = "";
  for (const node of nodes) {
    const tag = tagOf(node);
    if (tag === "#text") out += String(node[tag] ?? "");
    else if (local(tag) !== "rPh") out += textOf(kids(node));
  }
  return out;
}

function escapeXml(value: string): string {
  return value
    // Characters XML 1.0 cannot hold at all.
    // eslint-disable-next-line no-control-regex -- stripping control characters is the point
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function readZip(data: Uint8Array, wanted: (name: string) => boolean): Unzipped {
  if (data[0] !== 0x50 || data[1] !== 0x4b) throw new WorkflowError("invalid_parameter", "The file is not a spreadsheet (no ZIP container)");
  try {
    return unzipSync(data, {
      filter: (file) => {
        if (!wanted(file.name)) return false;
        if (file.originalSize > MAX_PART_BYTES) throw new WorkflowError("invalid_parameter", `"${file.name}" in the spreadsheet is too large`);
        return true;
      },
    });
  } catch (error) {
    if (error instanceof WorkflowError) throw error;
    throw new WorkflowError("invalid_parameter", `The spreadsheet could not be read: ${error instanceof Error ? error.message : String(error)}`);
  }
}

const decoder = new TextDecoder();

function cellBudget(): (count: number) => void {
  let cells = 0;
  return (count) => {
    cells += count;
    if (cells > MAX_CELLS) throw new WorkflowError("invalid_parameter", `The sheet has more than ${MAX_CELLS} cells`);
  };
}

// ---- XLSX ----------------------------------------------------------------------------------

export function columnName(index: number): string {
  let name = "";
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) name = String.fromCharCode(65 + ((n - 1) % 26)) + name;
  return name;
}

function columnIndex(ref: string): number {
  let index = 0;
  for (const char of ref) {
    const code = char.charCodeAt(0);
    if (code < 65 || code > 90) break;
    index = index * 26 + (code - 64);
  }
  return index - 1;
}

// Built-in number formats that are dates or times (ECMA-376 §18.8.30).
const BUILTIN_DATE_FORMATS = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 27, 30, 36, 45, 46, 47, 50, 57]);

function isDateFormat(code: string): boolean {
  // Drop quoted text, escapes and colours/conditions, then look for date or time tokens.
  const bare = code.replace(/"[^"]*"/g, "").replace(/\\./g, "").replace(/\[[^\]]*\]/g, "");
  return /[dmyhs]/i.test(bare) && !/^[#0.,%E+\-\s]*$/i.test(bare);
}

function serialToIso(serial: number, date1904: boolean): string {
  const epoch = date1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, 30);
  const ms = Math.round(serial * 86_400_000);
  const iso = new Date(epoch + ms).toISOString();
  return Number.isInteger(serial) ? iso.slice(0, 10) : iso.slice(0, 19);
}

export async function readXlsx(data: Uint8Array, sheetName?: string): Promise<Sheet> {
  const files = readZip(data, (name) => name === "xl/workbook.xml" || name === "xl/_rels/workbook.xml.rels" || name === "xl/sharedStrings.xml" || name === "xl/styles.xml" || name.startsWith("xl/worksheets/"));
  const part = (name: string) => (files[name] ? decoder.decode(files[name]) : undefined);
  const workbookXml = part("xl/workbook.xml");
  if (!workbookXml) throw new WorkflowError("invalid_parameter", "The file is not an XLSX workbook");
  const workbook = descend(await parseXml(workbookXml), ["workbook"]);
  const date1904 = ["1", "true"].includes(attr(child(workbook, "workbookPr") ?? {}, "date1904") ?? "");
  const sheets = children(descend(workbook, ["sheets"]), "sheet").map((node) => ({ name: attr(node, "name") ?? "", rel: attr(node, "r:id") ?? attr(node, "id") ?? "" }));
  if (!sheets.length) throw new WorkflowError("invalid_parameter", "The workbook has no sheets");
  const picked = sheetName ? sheets.find((sheet) => sheet.name === sheetName) : sheets[0];
  if (!picked) throw new WorkflowError("invalid_parameter", `The workbook has no sheet "${sheetName}" (sheets: ${sheets.map((sheet) => sheet.name).join(", ")})`);

  const relsXml = part("xl/_rels/workbook.xml.rels");
  let target = "";
  if (relsXml) {
    const rel = children(descend(await parseXml(relsXml), ["Relationships"]), "Relationship").find((node) => attr(node, "Id") === picked.rel);
    target = attr(rel ?? {}, "Target") ?? "";
  }
  const sheetPath = target ? (target.startsWith("/") ? target.slice(1) : `xl/${target.replace(/^\.\//, "")}`) : `xl/worksheets/sheet${sheets.indexOf(picked) + 1}.xml`;
  const sheetXml = part(sheetPath);
  if (!sheetXml) throw new WorkflowError("invalid_parameter", `The sheet "${picked.name}" is missing in the file`);

  const shared: string[] = [];
  const sharedXml = part("xl/sharedStrings.xml");
  if (sharedXml) for (const item of children(descend(await parseXml(sharedXml), ["sst"]), "si")) shared.push(textOf(kids(item)));

  const dateStyles = new Set<number>();
  const stylesXml = part("xl/styles.xml");
  if (stylesXml) {
    const styles = descend(await parseXml(stylesXml), ["styleSheet"]);
    const custom = new Map<number, string>();
    for (const format of children(descend(styles, ["numFmts"]), "numFmt")) custom.set(Number(attr(format, "numFmtId")), attr(format, "formatCode") ?? "");
    children(descend(styles, ["cellXfs"]), "xf").forEach((xf, index) => {
      const id = Number(attr(xf, "numFmtId") ?? 0);
      if (BUILTIN_DATE_FORMATS.has(id) || isDateFormat(custom.get(id) ?? "")) dateStyles.add(index);
    });
  }

  const spend = cellBudget();
  const rows: CellValue[][] = [];
  let nextRow = 0;
  for (const rowNode of children(descend(await parseXml(sheetXml), ["worksheet", "sheetData"]), "row")) {
    const rowNumber = Number(attr(rowNode, "r"));
    const rowIndex = Number.isFinite(rowNumber) && rowNumber > 0 ? rowNumber - 1 : nextRow;
    nextRow = rowIndex + 1;
    const row: CellValue[] = [];
    let nextColumn = 0;
    for (const cell of children(kids(rowNode), "c")) {
      const ref = attr(cell, "r");
      const column = ref ? columnIndex(ref) : nextColumn;
      nextColumn = column + 1;
      if (column < 0 || column >= MAX_COLUMNS) continue;
      const type = attr(cell, "t") ?? "n";
      const parts = kids(cell);
      const valueNode = child(parts, "v");
      const raw = valueNode ? textOf(kids(valueNode)) : undefined;
      let value: CellValue = null;
      if (type === "s") value = raw === undefined ? null : shared[Number(raw)] ?? null;
      else if (type === "inlineStr") value = textOf(kids(child(parts, "is") ?? {}));
      else if (type === "str" || type === "e") value = raw ?? null;
      else if (type === "b") value = raw === undefined ? null : raw === "1" || raw === "true";
      else if (type === "d") value = raw ?? null;
      else if (raw !== undefined && raw !== "") {
        const number = Number(raw);
        value = !Number.isFinite(number) ? raw : dateStyles.has(Number(attr(cell, "s") ?? -1)) ? serialToIso(number, date1904) : number;
      }
      row[column] = value;
    }
    spend(row.length);
    rows[rowIndex] = row;
  }
  return { name: picked.name, rows: Array.from(rows, (row) => Array.from(row ?? [], (cell) => cell ?? null)) };
}

function sheetTitle(name: string | undefined): string {
  const clean = (name ?? "").replace(/[[\]:*?/\\]/g, " ").trim().slice(0, 31);
  return clean || "Sheet1";
}

function zip(files: Record<string, string>, stored?: string): Uint8Array {
  const entries: Zippable = {};
  // The ODS "mimetype" must be the first entry and stored without compression.
  if (stored) entries[stored] = [new TextEncoder().encode(files[stored]), { level: 0 }];
  for (const [name, content] of Object.entries(files)) if (name !== stored) entries[name] = new TextEncoder().encode(content);
  return zipSync(entries, { level: 6 });
}

export function writeXlsx(rows: CellValue[][], name?: string): Uint8Array {
  const title = sheetTitle(name);
  const cells = rows.map((row, rowIndex) => {
    const xml = row.map((value, columnIndex) => {
      if (value === null || value === undefined || value === "") return "";
      const ref = `${columnName(columnIndex)}${rowIndex + 1}`;
      if (typeof value === "number" && Number.isFinite(value)) return `<c r="${ref}"><v>${value}</v></c>`;
      if (typeof value === "boolean") return `<c r="${ref}" t="b"><v>${value ? 1 : 0}</v></c>`;
      return `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${escapeXml(String(value))}</t></is></c>`;
    }).join("");
    return `<row r="${rowIndex + 1}">${xml}</row>`;
  }).join("");
  const ns = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"';
  return zip({
    "[Content_Types].xml": '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>',
    "_rels/.rels": '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>',
    "xl/workbook.xml": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook ${ns} xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="${escapeXml(title)}" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    "xl/_rels/workbook.xml.rels": '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>',
    "xl/styles.xml": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet ${ns}><fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`,
    "xl/worksheets/sheet1.xml": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet ${ns}><sheetData>${cells}</sheetData></worksheet>`,
  });
}

// ---- ODS -----------------------------------------------------------------------------------

function odsCellText(nodes: XmlNode[]): string {
  const paragraphs = children(nodes, "p").map((p) => odsInline(kids(p)));
  return paragraphs.join("\n");
}

function odsInline(nodes: XmlNode[]): string {
  let out = "";
  for (const node of nodes) {
    const tag = tagOf(node);
    if (tag === "#text") out += String(node[tag] ?? "");
    else if (local(tag) === "s") out += " ".repeat(Math.min(1000, Number(attr(node, "text:c") ?? 1) || 1));
    else if (local(tag) === "tab") out += "\t";
    else if (local(tag) === "line-break") out += "\n";
    else if (local(tag) !== "annotation") out += odsInline(kids(node));
  }
  return out;
}

function odsValue(cell: XmlNode): CellValue {
  const type = attr(cell, "office:value-type");
  switch (type) {
    case "float":
    case "percentage":
    case "currency": {
      const number = Number(attr(cell, "office:value"));
      return Number.isFinite(number) ? number : odsCellText(kids(cell)) || null;
    }
    case "boolean":
      return (attr(cell, "office:boolean-value") ?? "") === "true";
    case "date":
      return attr(cell, "office:date-value") ?? null;
    case "time":
      return attr(cell, "office:time-value") ?? null;
    case undefined: {
      const text = odsCellText(kids(cell));
      return text === "" ? null : text;
    }
    default:
      return attr(cell, "office:string-value") ?? odsCellText(kids(cell));
  }
}

/** `table:table-row`s, also inside header-row and row-group wrappers, in document order. */
function odsRows(nodes: XmlNode[]): XmlNode[] {
  const rows: XmlNode[] = [];
  for (const node of nodes) {
    const name = local(tagOf(node));
    if (name === "table-row") rows.push(node);
    else if (name === "table-header-rows" || name === "table-row-group" || name === "table-rows") rows.push(...odsRows(kids(node)));
  }
  return rows;
}

export async function readOds(data: Uint8Array, sheetName?: string): Promise<Sheet> {
  const files = readZip(data, (name) => name === "content.xml");
  if (!files["content.xml"]) throw new WorkflowError("invalid_parameter", "The file is not an ODS spreadsheet");
  const spreadsheet = descend(await parseXml(decoder.decode(files["content.xml"])), ["document-content", "body", "spreadsheet"]);
  const tables = children(spreadsheet, "table");
  if (!tables.length) throw new WorkflowError("invalid_parameter", "The spreadsheet has no sheets");
  const picked = sheetName ? tables.find((table) => attr(table, "table:name") === sheetName) : tables[0];
  if (!picked) throw new WorkflowError("invalid_parameter", `The spreadsheet has no sheet "${sheetName}" (sheets: ${tables.map((table) => attr(table, "table:name")).join(", ")})`);

  const spend = cellBudget();
  const rows: CellValue[][] = [];
  let pendingEmpty = 0;
  for (const rowNode of odsRows(kids(picked))) {
    const row: CellValue[] = [];
    for (const cell of kids(rowNode)) {
      const name = local(tagOf(cell));
      if (name !== "table-cell" && name !== "covered-table-cell") continue;
      const repeat = Math.max(1, Number(attr(cell, "table:number-columns-repeated") ?? 1) || 1);
      const value = name === "covered-table-cell" ? null : odsValue(cell);
      if (value === null && row.length + repeat >= MAX_COLUMNS) break; // trailing filler cells
      for (let index = 0; index < repeat && row.length < MAX_COLUMNS; index++) row.push(value);
    }
    while (row.length && row[row.length - 1] === null) row.pop();
    const repeat = Math.max(1, Number(attr(rowNode, "table:number-rows-repeated") ?? 1) || 1);
    if (!row.length) {
      // Empty rows count only when content follows (ODS pads sheets with a million of them).
      pendingEmpty += repeat;
      continue;
    }
    for (; pendingEmpty > 0; pendingEmpty--) rows.push([]);
    for (let index = 0; index < Math.min(repeat, MAX_ROW_REPEAT); index++) {
      spend(row.length);
      rows.push(index ? [...row] : row);
    }
  }
  return { name: attr(picked, "table:name") ?? "", rows };
}

export function writeOds(rows: CellValue[][], name?: string): Uint8Array {
  const title = sheetTitle(name);
  const width = Math.max(1, ...rows.map((row) => row.length));
  const body = rows.map((row) => {
    const cells = Array.from({ length: width }, (_, index) => {
      const value = row[index];
      if (value === null || value === undefined || value === "") return "<table:table-cell/>";
      if (typeof value === "number" && Number.isFinite(value)) return `<table:table-cell office:value-type="float" office:value="${value}"><text:p>${value}</text:p></table:table-cell>`;
      if (typeof value === "boolean") return `<table:table-cell office:value-type="boolean" office:boolean-value="${value}"><text:p>${value ? "TRUE" : "FALSE"}</text:p></table:table-cell>`;
      const lines = String(value).split("\n").map((line) => `<text:p>${escapeXml(line)}</text:p>`).join("");
      return `<table:table-cell office:value-type="string">${lines}</table:table-cell>`;
    }).join("");
    return `<table:table-row>${cells}</table:table-row>`;
  }).join("");
  const ns = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"';
  return zip({
    mimetype: "application/vnd.oasis.opendocument.spreadsheet",
    "META-INF/manifest.xml": '<?xml version="1.0" encoding="UTF-8"?><manifest:manifest xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0" manifest:version="1.2"><manifest:file-entry manifest:full-path="/" manifest:media-type="application/vnd.oasis.opendocument.spreadsheet"/><manifest:file-entry manifest:full-path="content.xml" manifest:media-type="text/xml"/></manifest:manifest>',
    "content.xml": `<?xml version="1.0" encoding="UTF-8"?><office:document-content ${ns} office:version="1.2"><office:body><office:spreadsheet><table:table table:name="${escapeXml(title)}"><table:table-column table:number-columns-repeated="${width}"/>${body}</table:table></office:spreadsheet></office:body></office:document-content>`,
  }, "mimetype");
}

// ---- Items ⇄ rows --------------------------------------------------------------------------

function cellOf(value: unknown): CellValue {
  if (value === null || value === undefined) return null;
  if (typeof value === "number") return Number.isFinite(value) ? value : String(value);
  if (typeof value === "boolean" || typeof value === "string") return value;
  if (value instanceof Date) return value.toISOString();
  return JSON.stringify(value);
}

export function rowsFromItems(items: Record<string, unknown>[], header: boolean): CellValue[][] {
  const columns = [...new Set(items.flatMap((item) => Object.keys(item)))];
  const rows = items.map((item) => columns.map((column) => cellOf(item[column])));
  return header ? [columns, ...rows] : rows;
}

export function itemsFromRows(rows: CellValue[][], header: boolean): Record<string, unknown>[] {
  const source = rows.filter((row) => row.some((cell) => cell !== null && cell !== ""));
  const names = header ? (source.shift() ?? []).map((cell) => (cell === null ? "" : String(cell))) : [];
  const width = Math.max(names.length, ...source.map((row) => row.length));
  const keys = Array.from({ length: width }, (_, index) => names[index] || `field_${index + 1}`);
  return source.map((row) => {
    const json: Record<string, unknown> = {};
    keys.forEach((key, index) => {
      json[key] = row[index] ?? "";
    });
    return json;
  });
}

export const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
export const ODS_MIME = "application/vnd.oasis.opendocument.spreadsheet";
