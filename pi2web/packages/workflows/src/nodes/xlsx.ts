// XLSX (Office Open XML): one sheet read with shared and inline strings and dates by number
// format, and one sheet written with inline strings.
import { WorkflowError } from "../errors.ts";
import { attr, child, children, decoder, descend, escapeXml, kids, parseXml, readZip, textOf, zip } from "./spreadsheet-xml.ts";
import { cellBudget, type CellValue, columnName, MAX_COLUMNS, type Sheet, sheetTitle } from "./spreadsheet.ts";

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

export const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
