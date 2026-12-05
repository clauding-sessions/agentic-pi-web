// ODS (OpenDocument spreadsheet): one sheet read with value types and repeated cells, and one
// sheet written.
import { WorkflowError } from "../errors.ts";
import {
  attr,
  children,
  decoder,
  descend,
  escapeXml,
  kids,
  local,
  parseXml,
  readZip,
  tagOf,
  type XmlNode,
  zip,
} from "./spreadsheet-xml.ts";
import { cellBudget, type CellValue, MAX_COLUMNS, MAX_ROW_REPEAT, type Sheet, sheetTitle } from "./spreadsheet.ts";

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

export const ODS_MIME = "application/vnd.oasis.opendocument.spreadsheet";
