// Hosted forms (07 §5 Form Trigger, P6): the HTML of a form page and of the
// completion page, and reading a submission back into an item. Self-contained pages (inline CSS,
// no script), every value escaped; served under a strict Content-Security-Policy.

import type { HostedFormField, HostedFormPage } from "../node-types.ts";
import type { BinaryRef, Item } from "../types.ts";

type JsonObject = Record<string, unknown>;
type JsonValue = unknown;

export const FORM_PAGE_HEADERS: Record<string, string> = {
  "content-type": "text/html; charset=utf-8",
  "cache-control": "no-store",
  "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; img-src data:; form-action 'self'; base-uri 'none'",
  "referrer-policy": "no-referrer",
  "x-content-type-options": "nosniff",
};

const MAX_FIELDS = 100;
const INLINE_BINARY_MAX = 16 * 1024 * 1024;

const HTML_ESCAPES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };

export function escapeHtml(value: unknown): string {
  return String(value ?? "").replace(/[&<>"']/g, (char) => HTML_ESCAPES[char] ?? char);
}

const STYLE = `
:root{color-scheme:light dark;--bg:#f6f7f9;--card:#fff;--text:#1d2129;--muted:#5d6470;--border:#d5d9e0;--accent:#3b5bdb;--error:#c92a2a}
@media (prefers-color-scheme:dark){:root{--bg:#15171b;--card:#1e2127;--text:#e6e8eb;--muted:#9aa1ad;--border:#363b44;--accent:#748ffc;--error:#ff8787}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--text);font:16px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif}
main{max-width:560px;margin:0 auto;padding:32px 16px}
.card{background:var(--card);border:1px solid var(--border);border-radius:12px;padding:24px}
h1{font-size:1.4rem;margin:0 0 8px}p.lead{color:var(--muted);margin:0 0 20px;white-space:pre-wrap}
label.field{display:block;margin:0 0 16px}label.field>span{display:block;font-weight:600;margin-bottom:6px}
.req{color:var(--error)}input,select,textarea{width:100%;font:inherit;color:inherit;background:transparent;border:1px solid var(--border);border-radius:8px;padding:10px 12px}
textarea{min-height:110px;resize:vertical}input:focus,select:focus,textarea:focus{outline:2px solid var(--accent);outline-offset:1px}
fieldset{border:0;padding:0;margin:0}.choice{display:flex;gap:8px;align-items:center;font-weight:400;margin:4px 0}.choice input{width:auto}
button{font:inherit;font-weight:600;color:#fff;background:var(--accent);border:0;border-radius:8px;padding:10px 18px;cursor:pointer;width:100%}
.buttons{display:flex;gap:8px}.buttons button.secondary{background:transparent;color:var(--text);border:1px solid var(--border)}
.error{color:var(--error);border:1px solid var(--error);border-radius:8px;padding:10px 12px;margin:0 0 16px}
.done{text-align:center}.foot{color:var(--muted);font-size:.8rem;text-align:center;margin-top:16px}`;

function page(title: string, body: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${escapeHtml(title)}</title><style>${STYLE}</style></head><body><main>${body}</main></body></html>`;
}

function fieldHtml(field: HostedFormField, index: number, previous: Record<string, unknown>): string {
  const id = `f${index}`;
  const name = escapeHtml(field.name);
  const required = field.required ? " required" : "";
  const placeholder = field.placeholder ? ` placeholder="${escapeHtml(field.placeholder)}"` : "";
  const prior = previous[field.name];
  const value = prior !== undefined && typeof prior !== "object" ? String(prior) : field.defaultValue ?? "";
  const label = `<span>${escapeHtml(field.label)}${field.required ? ' <span class="req" aria-hidden="true">*</span>' : ""}</span>`;
  switch (field.type) {
    case "textarea":
      return `<label class="field" for="${id}">${label}<textarea id="${id}" name="${name}"${required}${placeholder}>${escapeHtml(value)}</textarea></label>`;
    case "dropdown": {
      const options = (field.options ?? []).map((option) => `<option${option === value ? " selected" : ""}>${escapeHtml(option)}</option>`).join("");
      return `<label class="field" for="${id}">${label}<select id="${id}" name="${name}"${field.multiple ? " multiple" : ""}${required}>${field.multiple || field.required ? "" : "<option value=\"\"></option>"}${options}</select></label>`;
    }
    case "checkbox": {
      const options = field.options?.length ? field.options : [field.label];
      const boxes = options.map((option, optionIndex) => `<label class="choice"><input type="checkbox" name="${name}" value="${escapeHtml(option)}"${field.required && options.length === 1 ? " required" : ""}${optionIndex === 0 ? ` id="${id}"` : ""}> ${escapeHtml(option)}</label>`).join("");
      return `<fieldset class="field"><label class="field" for="${id}">${label}</label>${boxes}</fieldset>`;
    }
    case "file":
      return `<label class="field" for="${id}">${label}<input id="${id}" type="file" name="${name}"${field.multiple ? " multiple" : ""}${field.accept ? ` accept="${escapeHtml(field.accept)}"` : ""}${required}></label>`;
    default: {
      const type = field.type === "number" || field.type === "email" || field.type === "password" || field.type === "date" ? field.type : "text";
      const keep = field.type === "password" ? "" : ` value="${escapeHtml(value)}"`;
      return `<label class="field" for="${id}">${label}<input id="${id}" type="${type}" name="${name}"${keep}${required}${placeholder}${type === "number" ? ' step="any"' : ""}></label>`;
    }
  }
}

/** A form page; `action` is where it posts (its own address when empty). */
export function renderFormPage(form: HostedFormPage, options: { action?: string; error?: string; values?: Record<string, unknown> } = {}): string {
  const multipart = form.fields.some((field) => field.type === "file");
  const fields = form.fields.slice(0, MAX_FIELDS).map((field, index) => fieldHtml(field, index, options.values ?? {})).join("");
  const body = `<div class="card"><h1>${escapeHtml(form.title)}</h1>${form.description ? `<p class="lead">${escapeHtml(form.description)}</p>` : ""}${options.error ? `<p class="error" role="alert">${escapeHtml(options.error)}</p>` : ""}<form method="post"${options.action ? ` action="${escapeHtml(options.action)}"` : ""}${multipart ? ' enctype="multipart/form-data"' : ""}>${fields}${form.buttons?.length ? `<div class="buttons">${form.buttons.map((button, index) => `<button type="submit" name="__decision" value="${escapeHtml(button.value)}"${index > 0 ? ' class="secondary"' : ""}>${escapeHtml(button.label)}</button>`).join("")}</div>` : `<button type="submit">${escapeHtml(form.buttonLabel || "Submit")}</button>`}</form></div>`;
  return page(form.title, body);
}

export function renderCompletionPage(title: string, message: string): string {
  return page(title, `<div class="card done"><h1>${escapeHtml(title)}</h1>${message ? `<p class="lead">${escapeHtml(message)}</p>` : ""}</div>`);
}

export function renderNotice(title: string, message: string, status = 404): { status: number; headers: Record<string, string>; body: string } {
  return { status, headers: FORM_PAGE_HEADERS, body: renderCompletionPage(title, message) };
}

/** Field names default to the label; names must be unique (a later duplicate gets a suffix). */
export function normalizeFields(raw: unknown): HostedFormField[] {
  const values = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as { values?: unknown }).values : raw;
  const list = Array.isArray(values) ? values : [];
  const seen = new Set<string>();
  const fields: HostedFormField[] = [];
  for (const entry of list.slice(0, MAX_FIELDS)) {
    if (!entry || typeof entry !== "object") continue;
    const record = entry as Record<string, unknown>;
    const label = String(record.fieldLabel ?? record.label ?? "").trim();
    if (!label) continue;
    let name = String(record.fieldName ?? "").trim() || label;
    for (let suffix = 2; seen.has(name); suffix += 1) name = `${String(record.fieldName ?? "").trim() || label} ${suffix}`;
    seen.add(name);
    const type = String(record.fieldType ?? "text") as HostedFormField["type"];
    const options = String(record.fieldOptions ?? "").split(/\r?\n|,/).map((option) => option.trim()).filter(Boolean);
    fields.push({
      label,
      name,
      type: ["text", "textarea", "number", "email", "password", "date", "dropdown", "checkbox", "file"].includes(type) ? type : "text",
      required: record.requiredField === true,
      ...(record.placeholder ? { placeholder: String(record.placeholder) } : {}),
      ...(options.length ? { options } : {}),
      ...(record.multiselect === true ? { multiple: true } : {}),
      ...(record.defaultValue !== undefined && record.defaultValue !== "" ? { defaultValue: String(record.defaultValue) } : {}),
      ...(record.acceptFileTypes ? { accept: String(record.acceptFileTypes) } : {}),
    });
  }
  return fields;
}

export type FormSubmission = { item: Item; values: Record<string, unknown> } | { error: string; values: Record<string, unknown> };

/** Reads a POSTed form (urlencoded or multipart) against its fields: types, required, options. */
export async function readFormSubmission(fields: readonly HostedFormField[], contentType: string, rawBody: Buffer, extra: JsonObject = {}): Promise<FormSubmission> {
  let form: FormData;
  try {
    form = await new Response(new Uint8Array(rawBody), { headers: { "content-type": contentType || "application/x-www-form-urlencoded" } }).formData();
  } catch {
    return { error: "The form could not be read.", values: {} };
  }
  const json: JsonObject = {};
  const binary: Record<string, BinaryRef> = {};
  const values: Record<string, unknown> = {};
  for (const field of fields) {
    const entries = form.getAll(field.name);
    if (field.type === "file") {
      const files = entries.filter((entry): entry is Exclude<ReturnType<FormData["getAll"]>[number], string> => typeof entry !== "string" && entry.size > 0);
      if (field.required && !files.length) return { error: `“${field.label}” is required.`, values };
      const refs: JsonValue[] = [];
      for (const [index, file] of files.slice(0, field.multiple ? 20 : 1).entries()) {
        const bytes = Buffer.from(await file.arrayBuffer());
        const key = files.length > 1 || field.multiple ? `${field.name}_${index}` : field.name;
        const extension = file.name.includes(".") ? file.name.split(".").pop() : undefined;
        binary[key] = {
          id: `form-${Object.keys(binary).length + 1}`,
          fileName: file.name,
          mimeType: file.type || "application/octet-stream",
          fileSize: bytes.length,
          ...(extension ? { fileExtension: extension } : {}),
          ...(bytes.length <= INLINE_BINARY_MAX ? { data: bytes.toString("base64") } : {}),
        };
        refs.push({ filename: file.name, mimetype: file.type || "application/octet-stream", size: bytes.length, binaryKey: key });
      }
      json[field.name] = field.multiple ? refs : refs[0] ?? null;
      continue;
    }
    const texts = entries.filter((entry): entry is string => typeof entry === "string").map((entry) => entry.trim());
    values[field.name] = field.multiple || (field.type === "checkbox" && (field.options?.length ?? 0) > 1) ? texts : texts[0] ?? "";
    if (field.type === "checkbox") {
      const options = field.options?.length ? field.options : [field.label];
      const picked = texts.filter((text) => options.includes(text));
      if (field.required && !picked.length) return { error: `“${field.label}” is required.`, values };
      json[field.name] = options.length > 1 ? picked : picked.length > 0;
      continue;
    }
    if (field.type === "dropdown") {
      const picked = texts.filter((text) => text !== "" && (field.options ?? []).includes(text));
      if (texts.some((text) => text !== "" && !(field.options ?? []).includes(text))) return { error: `Pick one of the offered values for “${field.label}”.`, values };
      if (field.required && !picked.length) return { error: `“${field.label}” is required.`, values };
      json[field.name] = field.multiple ? picked : picked[0] ?? "";
      continue;
    }
    const text = texts[0] ?? "";
    if (field.required && !text) return { error: `“${field.label}” is required.`, values };
    if (field.type === "number") {
      if (text === "") {
        json[field.name] = null;
        continue;
      }
      const number = Number(text);
      if (!Number.isFinite(number)) return { error: `“${field.label}” must be a number.`, values };
      json[field.name] = number;
      continue;
    }
    if (field.type === "email" && text && !/^[^\s@]+@[^\s@]+$/.test(text)) return { error: `“${field.label}” must be an email address.`, values };
    if (field.type === "date" && text && !/^\d{4}-\d{2}-\d{2}$/.test(text)) return { error: `“${field.label}” must be a date.`, values };
    json[field.name] = text;
  }
  return { item: { json: { ...json, ...extra }, ...(Object.keys(binary).length ? { binary } : {}) }, values };
}

/** The chosen button of a page with several (`HostedFormPage.buttons`), or an error. */
export async function readDecision(buttons: readonly { value: string }[], contentType: string, rawBody: Buffer): Promise<string | undefined> {
  try {
    const form = await new Response(new Uint8Array(rawBody), { headers: { "content-type": contentType || "application/x-www-form-urlencoded" } }).formData();
    const value = form.get("__decision");
    return typeof value === "string" && buttons.some((button) => button.value === value) ? value : undefined;
  } catch {
    return undefined;
  }
}
