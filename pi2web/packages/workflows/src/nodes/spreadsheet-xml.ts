// The ZIP and XML plumbing both spreadsheet formats share: unzip with size limits, a small XML
// tree with lookups, escaping, and zipping parts.
import { type Unzipped, unzipSync, type Zippable, zipSync } from "fflate";
import { WorkflowError } from "../errors.ts";

/** Parts larger than this are refused before inflating (a ZIP bomb stays a ZIP). */
const MAX_PART_BYTES = 200 * 1024 * 1024;

export type XmlNode = Record<string, unknown> & { ":@"?: Record<string, string> };

export async function parseXml(text: string): Promise<XmlNode[]> {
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

export function tagOf(node: XmlNode): string {
  for (const key of Object.keys(node)) if (key !== ":@") return key;
  return "";
}

export function kids(node: XmlNode): XmlNode[] {
  const value = node[tagOf(node)];
  return Array.isArray(value) ? (value as XmlNode[]) : [];
}

export function attr(node: XmlNode, name: string): string | undefined {
  return node[":@"]?.[name];
}

/** Local name without the namespace prefix, so `x:row` and `row` match alike. */
export function local(tag: string): string {
  const index = tag.indexOf(":");
  return index < 0 ? tag : tag.slice(index + 1);
}

export function child(nodes: XmlNode[], name: string): XmlNode | undefined {
  return nodes.find((node) => tagOf(node) === name || local(tagOf(node)) === name);
}

export function children(nodes: XmlNode[], name: string): XmlNode[] {
  return nodes.filter((node) => tagOf(node) === name || local(tagOf(node)) === name);
}

export function descend(nodes: XmlNode[], path: string[]): XmlNode[] {
  let current = nodes;
  for (const name of path) {
    const next = child(current, name);
    if (!next) return [];
    current = kids(next);
  }
  return current;
}

/** All text below the nodes, leaving out phonetic runs (`rPh`) of XLSX. */
export function textOf(nodes: XmlNode[]): string {
  let out = "";
  for (const node of nodes) {
    const tag = tagOf(node);
    if (tag === "#text") out += String(node[tag] ?? "");
    else if (local(tag) !== "rPh") out += textOf(kids(node));
  }
  return out;
}

export function escapeXml(value: string): string {
  return value
    // Characters XML 1.0 cannot hold at all.
    // eslint-disable-next-line no-control-regex -- stripping control characters is the point
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function readZip(data: Uint8Array, wanted: (name: string) => boolean): Unzipped {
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

export const decoder = new TextDecoder();

export function zip(files: Record<string, string>, stored?: string): Uint8Array {
  const entries: Zippable = {};
  // The ODS "mimetype" must be the first entry and stored without compression.
  if (stored) entries[stored] = [new TextEncoder().encode(files[stored]), { level: 0 }];
  for (const [name, content] of Object.entries(files)) if (name !== stored) entries[name] = new TextEncoder().encode(content);
  return zipSync(entries, { level: 6 });
}
