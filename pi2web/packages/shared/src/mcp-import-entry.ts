import { resolveMcpExposure } from "./mcp-import-validate.ts";
import {
  ServerDraft,
  sourceText,
  timeoutFromMilliseconds,
  timeoutFromSeconds,
  timeoutGuessingUnit,
  type VsCodeInput,
} from "./mcp-import-draft.ts";
import {
  GEMINI_GRAMMAR,
  LITERAL_GRAMMAR,
  OPENCODE_GRAMMAR,
  parseValue,
  type Segment,
  UNION_GRAMMAR,
  type ValueGrammar,
} from "./mcp-import-values.ts";
import type { McpImportFormat, McpImportNote } from "./mcp-import-types.ts";
import { isRecord } from "./is-record.ts";
import { mapHttp, mapStdio, serverParam } from "./mcp-import-transport.ts";

// One server entry of a JSON paste as a draft (mapServerEntry): which client
// wrote it (its flavor decides how its values read), its transport, and the
// keys pi has no field for, each dropped with a note. VS Code's `inputs` are
// read here too, since an entry's values refer to them.

export type EntryFlavor = "mcp-servers" | "vscode" | "zed" | "opencode";

export interface EntryContext {
  source: McpImportFormat;
  flavor: EntryFlavor;
  /** Values are pi syntax (the "this is a pi config" toggle). */
  rawPi: boolean;
  inputs?: Map<string, VsCodeInput>;
}

/** A server read from the paste, or the note that says why it is not one. */
export type EntryOutcome = { draft: ServerDraft } | { note: McpImportNote };

function grammarFor(context: EntryContext, entry: Record<string, unknown>): ValueGrammar {
  switch (context.flavor) {
    case "zed":
      return LITERAL_GRAMMAR;
    case "opencode":
      return OPENCODE_GRAMMAR;
    case "vscode":
      return UNION_GRAMMAR;
    default:
      return isGeminiEntry(entry) ? GEMINI_GRAMMAR : UNION_GRAMMAR;
  }
}

type Transport = "stdio" | "http" | "sse" | "ws" | "unknown";

export function readType(type: string): Transport {
  switch (type.toLowerCase().replace(/[-_]/g, "")) {
    case "stdio":
    case "local":
      return "stdio";
    case "http":
    case "streamablehttp":
    case "remote":
      return "http";
    case "sse":
      return "sse";
    case "ws":
    case "wss":
    case "websocket":
      return "ws";
    default:
      return "unknown";
  }
}

/** The streamable HTTP address next to a legacy `/sse` one (`…/sse` → `…/mcp`), which the test then confirms. */
export function siblingMcpUrl(url: string): string | undefined {
  try {
    const parsed = new URL(url);
    if (!/\/sse\/?$/.test(parsed.pathname)) return undefined;
    parsed.pathname = parsed.pathname.replace(/\/sse\/?$/, "/mcp");
    return parsed.toString();
  } catch {
    return undefined;
  }
}

export function sseRefusal(server: string | undefined, url: string | undefined): McpImportNote {
  const suggestedUrl = url ? siblingMcpUrl(url) : undefined;
  return {
    code: "sse-transport",
    params: {
      ...(server ? { server } : {}),
      ...(url ? { url } : {}),
      ...(suggestedUrl ? { suggestedUrl } : {}),
    },
  };
}

/**
 * Maps one server entry onto a draft. `name` is the key it was listed under;
 * a string `name` inside the entry (VS Code install JSON) is used when there
 * is none.
 */
export function mapServerEntry(name: string | undefined, entry: unknown, context: EntryContext): EntryOutcome {
  if (!isRecord(entry)) return { note: { code: "no-command-or-url", params: serverParam(name) } };
  const used = new Set<string>();
  const take = (key: string): unknown => {
    used.add(key);
    return entry[key];
  };
  const rawPi = context.rawPi;
  const grammar = grammarFor(context, entry);
  const ownName = take("name");
  const serverName = name ?? (typeof ownName === "string" ? ownName : undefined);
  const draft = new ServerDraft(context.source, rawPi);
  const value = (text: string, resolved: boolean): Segment[] => {
    if (rawPi) return sourceText(text, true);
    // `!command`, `$$` and `$!` mean something only in pi's own mcp.json.
    if (resolved && context.flavor === "mcp-servers" && /^!|\$\$|\$!/.test(text)) draft.note("looks-like-pi-config");
    return parseValue(text, grammar, resolved);
  };
  draft.name = serverName;
  draft.inputs = context.inputs;
  const ownInputs = take("inputs");
  if (Array.isArray(ownInputs)) draft.inputs = new Map([...(context.inputs ?? []), ...readInputs(ownInputs)]);

  // Transport.
  const rawType = take("type");
  const command = take("command");
  const urlValue = [take("httpUrl"), take("url"), take("serverUrl")].find((candidate): candidate is string => typeof candidate === "string");
  if ("tcp" in entry) return { note: { code: "websocket-transport", params: serverParam(serverName) } };
  let transport: Transport | undefined;
  if (rawType !== undefined) {
    transport = typeof rawType === "string" ? readType(rawType) : "unknown";
    if (transport === "unknown") {
      return { note: { code: "unsupported-transport", params: { ...serverParam(serverName), type: String(rawType) } } };
    }
  }
  const hasCommand = (typeof command === "string" && command !== "") || Array.isArray(command) || isRecord(command);
  const hasUrl = urlValue !== undefined;
  if (transport === "sse") return { note: sseRefusal(serverName, urlValue) };
  if (transport === "ws") return { note: { code: "websocket-transport", params: { ...serverParam(serverName), ...(urlValue ? { url: urlValue } : {}) } } };
  if (transport === undefined) {
    if (hasCommand && hasUrl) return { note: { code: "ambiguous-command-and-url", params: serverParam(serverName) } };
    if (hasUrl) {
      if (siblingMcpUrl(urlValue) !== undefined) return { note: sseRefusal(serverName, urlValue) };
      transport = "http";
      if (context.flavor === "mcp-servers" && typeof entry.url === "string" && typeof entry.httpUrl !== "string") {
        draft.note("transport-guessed");
      }
    } else if (hasCommand) {
      transport = "stdio";
    } else {
      return { note: { code: "no-command-or-url", params: serverParam(serverName) } };
    }
  }
  if (transport !== "stdio" && transport !== "http") {
    return { note: { code: "unsupported-transport", params: { ...serverParam(serverName), type: String(rawType) } } };
  }
  if ((transport === "stdio" && !hasCommand) || (transport === "http" && !hasUrl)) {
    return { note: { code: "no-command-or-url", params: serverParam(serverName) } };
  }
  draft.transport = transport;

  if (transport === "stdio") {
    const problem = mapStdio(draft, entry, command, take, value, context);
    if (problem) return { note: problem };
  } else {
    mapHttp(draft, entry, urlValue ?? "", take, value);
  }

  // Options both transports share.
  const timeout = take("timeout");
  if (timeout !== undefined) {
    if (rawPi) {
      if (typeof timeout === "number" && timeout > 0) draft.timeout = timeout;
      else draft.note("timeout-dropped", { value: String(timeout) });
    } else if (context.flavor === "opencode") {
      // opencode's timeout bounds fetching the tool list, not each request.
      draft.note("timeout-dropped", { value: String(timeout) });
    } else if (isGeminiEntry(entry)) {
      timeoutFromMilliseconds(draft, timeout);
    } else if (isClineEntry(entry)) {
      timeoutFromSeconds(draft, timeout);
    } else {
      timeoutGuessingUnit(draft, timeout);
    }
  }
  const enabled = take("enabled");
  const disabled = take("disabled");
  if (enabled === false || disabled === true) {
    draft.enabled = false;
    draft.note("imported-disabled");
  } else if ((enabled !== undefined && typeof enabled !== "boolean") || (disabled !== undefined && typeof disabled !== "boolean")) {
    draft.note("dropped-key", { key: enabled !== undefined ? "enabled" : "disabled" });
  }
  // An old exposure name pi still accepts (`codemode-deferred`) is written as what it now means.
  const exposure = take("exposure");
  if (exposure !== undefined) {
    const resolved = resolveMcpExposure(exposure);
    if (resolved) draft.exposure = resolved;
    else draft.note("invalid-exposure-dropped", { value: String(exposure) });
  }
  const toolExposure = take("toolExposure");
  if (toolExposure !== undefined) {
    const resolved = isRecord(toolExposure)
      ? Object.entries(toolExposure).map(([tool, value]) => [tool, resolveMcpExposure(value)] as const)
      : undefined;
    if (resolved?.every(([, value]) => value !== undefined)) {
      draft.toolExposure = Object.fromEntries(resolved) as Record<string, NonNullable<ServerDraft["exposure"]>>;
    } else {
      draft.note("invalid-exposure-dropped", { value: "toolExposure" });
    }
  }
  if (!rawPi && (exposure !== undefined || toolExposure !== undefined)) draft.note("looks-like-pi-config");
  // pi lists the server with its description in the system prompt. Only pi syntax, which the
  // user writes, carries it: another client's text would reach the prompt unseen in the preview.
  if (rawPi) {
    const description = take("description");
    if (typeof description === "string") draft.description = description;
    else if (description !== undefined) draft.note("dropped-key", { key: "description" });
  }
  mapToolFilters(draft, take("includeTools"), take("excludeTools"));

  for (const key of Object.keys(entry)) {
    if (!used.has(key)) draft.note("dropped-key", { key });
  }
  return { draft };
}

/** Gemini's `includeTools` / `excludeTools` as pi's `toolExposure`, so an exclusion keeps those tools out. */
export function mapToolFilters(draft: ServerDraft, include: unknown, exclude: unknown): void {
  const names = (list: unknown) => (Array.isArray(list) ? list.filter((item): item is string => typeof item === "string" && item !== "") : []);
  const included = names(include);
  const excluded = names(exclude);
  if (included.length === 0 && excluded.length === 0) return;
  const toolExposure: Record<string, NonNullable<ServerDraft["exposure"]>> = { ...(draft.toolExposure ?? {}) };
  if (included.length > 0) {
    const base = draft.exposure ?? "codemode";
    draft.exposure = "hidden";
    for (const tool of included) toolExposure[tool] = base;
    draft.note("tool-filter-imported", { mode: "include", tools: included.join(", ") });
  }
  for (const tool of excluded) toolExposure[tool] = "hidden";
  if (excluded.length > 0) draft.note("tool-filter-imported", { mode: "exclude", tools: excluded.join(", ") });
  draft.toolExposure = toolExposure;
}

/** Keys that only Gemini's `settings.json` uses; its `$NAME` is a reference, unlike Claude's. */
const GEMINI_KEYS = ["httpUrl", "trust", "includeTools", "excludeTools", "authProviderType", "targetAudience", "targetServiceAccount", "tcp"];

/** Keys only Cline (and its fork Roo Code) write; their `timeout` is in seconds. */
export function isClineEntry(entry: Record<string, unknown>): boolean {
  return ["autoApprove", "alwaysAllow", "transportType"].some((key) => key in entry) || entry.type === "streamableHttp";
}

export function isGeminiEntry(entry: Record<string, unknown>): boolean {
  if (GEMINI_KEYS.some((key) => key in entry)) return true;
  const oauth = entry.oauth;
  return isRecord(oauth) && ["redirectUri", "authorizationUrl", "tokenUrl", "audiences", "tokenParamName"].some((key) => key in oauth);
}

/** VS Code `inputs`, by id. */
export function readInputs(inputs: unknown): Map<string, VsCodeInput> {
  const map = new Map<string, VsCodeInput>();
  if (!Array.isArray(inputs)) return map;
  for (const input of inputs) {
    if (!isRecord(input) || typeof input.id !== "string") continue;
    map.set(input.id, {
      id: input.id,
      ...(typeof input.type === "string" ? { type: input.type } : {}),
      ...(typeof input.description === "string" ? { description: input.description } : {}),
      ...(input.password === true ? { password: true } : {}),
      ...(typeof input.default === "string" ? { default: input.default } : {}),
      ...(Array.isArray(input.options)
        ? { options: input.options.map((option) => (isRecord(option) ? option.value : option)).filter((option): option is string => typeof option === "string") }
        : {}),
    });
  }
  return map;
}
