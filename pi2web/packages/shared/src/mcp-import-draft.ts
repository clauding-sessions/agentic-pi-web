import type { McpExposure } from "./mcp-types.ts";
import type { McpImportFormat, McpImportNote, McpImportNoteCode } from "./mcp-import-types.ts";
import type { Segment } from "./mcp-import-values.ts";

// The draft every paste format fills in (ServerDraft): the fields it read,
// the notes it wrote, its timeouts, and the URL helpers the formats share.
// encode.ts turns a finished draft into pi's entry.

export interface DraftOAuth {
  clientId?: Segment[];
  clientSecret?: Segment[];
  callbackPort?: number;
  clientName?: Segment[];
  /** pi's `oauth.clientRegistration`: `auto` (pi 1.5's default), dynamic registration, or pi's Client ID Metadata Document. */
  clientRegistration?: "auto" | "dcr" | "cimd";
  callbackUrl?: Segment[];
  scope?: Segment[];
  authServerMetadataUrl?: Segment[];
}

export interface VsCodeInput {
  id: string;
  type?: string;
  description?: string;
  password?: boolean;
  default?: string;
  options?: string[];
}

/**
 * One server as a format reads it. Formats fill it with source segments;
 * `finishDraft()` encodes them into a pi config, the fields the user still has
 * to fill in, and notes.
 */
export class ServerDraft {
  name: string | undefined;
  originalName: string | undefined;
  scopeHint: "global" | "project" | undefined;
  transport: "stdio" | "http" | undefined;
  command: Segment[] | undefined;
  args: Segment[][] = [];
  env: [string, Segment[]][] = [];
  cwd: Segment[] | undefined;
  url: Segment[] | undefined;
  headers: [string, Segment[]][] = [];
  oauth: DraftOAuth = {};
  exposure: McpExposure | undefined;
  toolExposure: Record<string, McpExposure> | undefined;
  enabled: false | undefined;
  timeout: number | undefined;
  /** pi's `description`, as written: pi resolves nothing in it. Read only from pi syntax, which the user writes. */
  description: string | undefined;
  /** Input definitions of a VS Code config, by id. */
  inputs: Map<string, VsCodeInput> | undefined;
  readonly notes: McpImportNote[] = [];
  readonly source: McpImportFormat;
  readonly rawPi: boolean;
  constructor(source: McpImportFormat, rawPi: boolean) {
    [this.source, this.rawPi] = [source, rawPi];
  }

  /** Adds a note once. */
  note(code: McpImportNoteCode, params?: Record<string, string | number>): void {
    const key = JSON.stringify([code, params ?? {}]);
    if (this.notes.some((note) => JSON.stringify([note.code, note.params ?? {}]) === key)) return;
    this.notes.push(params ? { code, params } : { code });
  }
}

/** Text as one segment: pi syntax for a pi source, literal text otherwise. */
export function sourceText(text: string, rawPi: boolean): Segment[] {
  return text ? [{ kind: rawPi ? "pi" : "text", text }] : [];
}

/** The value as the source wrote it, for previews and context checks. */
export function previewText(segments: readonly Segment[]): string {
  return segments.map((segment) => ("text" in segment ? segment.text : segment.from)).join("");
}

/**
 * pi's fetch refuses a URL with credentials in it (`https://user:pass@host`),
 * so they move into a Basic `Authorization` header. Returns undefined for a
 * URL without userinfo or one that does not parse.
 */
export function splitUrlUserinfo(text: string): { url: string; authorization: string } | undefined {
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return undefined;
  }
  if (url.username === "" && url.password === "") return undefined;
  const decode = (part: string) => {
    try {
      return decodeURIComponent(part);
    } catch {
      return part;
    }
  };
  const bytes = new TextEncoder().encode(`${decode(url.username)}:${decode(url.password)}`);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  url.username = "";
  url.password = "";
  return { url: url.toString(), authorization: `Basic ${btoa(binary)}` };
}

/** Sets a draft's URL from literal text, moving userinfo into the Authorization header. */
export function setLiteralUrl(draft: ServerDraft, text: string, hasAuthorization: boolean): void {
  const split = hasAuthorization ? undefined : splitUrlUserinfo(text);
  if (!split) {
    draft.url = [{ kind: "text", text }];
    return;
  }
  draft.url = [{ kind: "text", text: split.url }];
  draft.headers.push(["Authorization", [{ kind: "text", text: split.authorization }]]);
  draft.note("userinfo-moved-to-header");
}

export function usableTimeout(draft: ServerDraft, value: unknown): value is number {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) return true;
  if (value !== undefined) draft.note("timeout-dropped", { value: String(value) });
  return false;
}

export function setTimeoutSeconds(draft: ServerDraft, seconds: number, milliseconds: number | undefined): void {
  const clamped = Math.min(Math.max(seconds, 1), MAX_TIMEOUT_SECONDS);
  if (milliseconds !== undefined) draft.note("timeout-converted", { from: milliseconds, to: clamped });
  if (clamped !== seconds) draft.note("timeout-clamped", { from: seconds, to: clamped });
  draft.timeout = clamped;
}

// ---------------------------------------------------------------------------
// Timeouts

export const MAX_TIMEOUT_SECONDS = 3600;

/** Sets a timeout given in milliseconds as pi's seconds, rounded up and clamped; notes one it cannot use. */
export function timeoutFromMilliseconds(draft: ServerDraft, value: unknown): void {
  if (!usableTimeout(draft, value)) return;
  setTimeoutSeconds(draft, Math.ceil(value / 1000), value);
}

/** Sets a timeout given in seconds (Cline's), clamped to pi's range. */
export function timeoutFromSeconds(draft: ServerDraft, value: unknown): void {
  if (!usableTimeout(draft, value)) return;
  setTimeoutSeconds(draft, Math.ceil(value), undefined);
}

/**
 * Sets a timeout whose unit the source does not say: Gemini uses
 * milliseconds, Cline seconds, and the entry carried neither's keys. At least
 * 1000 reads as milliseconds, below as seconds, and the guess is noted.
 */
export function timeoutGuessingUnit(draft: ServerDraft, value: unknown): void {
  if (!usableTimeout(draft, value)) return;
  const milliseconds = value >= 1000;
  draft.note("timeout-unit-guessed", { value, unit: milliseconds ? "milliseconds" : "seconds" });
  if (milliseconds) setTimeoutSeconds(draft, Math.ceil(value / 1000), value);
  else setTimeoutSeconds(draft, Math.ceil(value), undefined);
}
