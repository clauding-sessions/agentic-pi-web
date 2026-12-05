// Spreadsheets for Convert to File / Extract from File (05 "Daten-Nodes"): the sheet model,
// its limits, and items to rows and back. XLSX (xlsx.ts) and ODS (ods.ts) are both a ZIP of XML
// parts, read and written with the dependencies the file nodes already use (fflate,
// fast-xml-parser, spreadsheet-xml.ts) instead of a spreadsheet library. Server-only.
//
// Reading covers what a workflow needs from a sheet: cell values (shared and inline strings,
// numbers, booleans, errors, formulas' cached values), dates by number format (XLSX) or value
// type (ODS), one sheet picked by name, merged-cell placeholders and repeated cells (ODS).

import { WorkflowError } from "../errors.ts";

export type CellValue = string | number | boolean | null;
export interface Sheet {
  name: string;
  rows: CellValue[][];
}

const MAX_CELLS = 2_000_000;
export const MAX_COLUMNS = 16_384;
export const MAX_ROW_REPEAT = 10_000;

// ---- XML helpers (fast-xml-parser with preserveOrder) ----------------------------------------

export function cellBudget(): (count: number) => void {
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

// ---- ODS -----------------------------------------------------------------------------------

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

export function sheetTitle(name: string | undefined): string {
  const clean = (name ?? "").replace(/[[\]:*?/\\]/g, " ").trim().slice(0, 31);
  return clean || "Sheet1";
}
