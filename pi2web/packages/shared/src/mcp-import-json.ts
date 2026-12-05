import { nameFromPackage } from "./mcp-import-names.ts";
import { ServerDraft } from "./mcp-import-draft.ts";
import type { Segment } from "./mcp-import-values.ts";
import type { McpImportNote } from "./mcp-import-types.ts";
import { isRecord } from "./is-record.ts";
import { type EntryContext, type EntryOutcome, mapServerEntry, readInputs, readType, sseRefusal } from "./mcp-import-entry.ts";
import { serverParam } from "./mcp-import-transport.ts";

// JSON shapes of other MCP clients, mapped onto pi's schema: the `mcpServers`
// family (Claude Desktop and Code, Cursor, Windsurf, Cline, Gemini, Copilot,
// pi itself), VS Code (`servers` + `inputs`), Zed (`context_servers`),
// opencode (`mcp`), single server objects and maps of them, and an MCP
// registry `server.json`. Only known keys are read; every other key is
// dropped with a note, so nothing unknown reaches mcp.json.

/** Whether a JSON value looks like one server entry of any client. */
export function looksLikeServer(value: unknown): value is Record<string, unknown> {
  if (!isRecord(value)) return false;
  const { command, url, serverUrl, httpUrl } = value;
  return (typeof command === "string" && command !== "")
    || (Array.isArray(command) && typeof command[0] === "string")
    || (isRecord(command) && typeof command.path === "string")
    || typeof url === "string"
    || typeof serverUrl === "string"
    || typeof httpUrl === "string";
}

export type JsonServers = { entries: EntryOutcome[]; notes: McpImportNote[] } | { error: McpImportNote };

/** Every server in a parsed JSON paste, in the order they appear. */
export function readJsonServers(value: unknown, rawPi: boolean): JsonServers {
  const notes: McpImportNote[] = [];
  const mapAll = (servers: Record<string, unknown>, context: EntryContext) => (
    Object.entries(servers).map(([name, entry]) => mapServerEntry(name, entry, context))
  );
  if (Array.isArray(value)) {
    const servers = value.filter(looksLikeServer);
    if (servers.length === 0) return { error: { code: "no-servers-found" } };
    return {
      entries: servers.map((entry) => mapServerEntry(undefined, entry, { source: "server-object", flavor: "mcp-servers", rawPi })),
      notes,
    };
  }
  if (!isRecord(value)) return { error: { code: "no-servers-found" } };

  const registry = isRecord(value.server) && (Array.isArray(value.server.remotes) || Array.isArray(value.server.packages))
    ? value.server
    : Array.isArray(value.remotes) || Array.isArray(value.packages) ? value : undefined;
  if (registry) return { entries: readRegistryServer(registry), notes };

  if (isRecord(value.mcpServers)) {
    if (typeof value.autoEnableCodemode === "boolean" && !rawPi) notes.push({ code: "looks-like-pi-config" });
    return { entries: mapAll(value.mcpServers, { source: "mcp-servers-json", flavor: "mcp-servers", rawPi }), notes };
  }
  if (isRecord(value.servers)) {
    const inputs = readInputs(value.inputs);
    return { entries: mapAll(value.servers, { source: "vscode-json", flavor: "vscode", rawPi: false, inputs }), notes };
  }
  if (isRecord(value.mcp)) {
    const mcp = value.mcp;
    if (isRecord(mcp.servers)) {
      // VS Code's older `"mcp": { "servers", "inputs" }` inside settings.json.
      const inputs = readInputs(mcp.inputs);
      return { entries: mapAll(mcp.servers, { source: "vscode-json", flavor: "vscode", rawPi: false, inputs }), notes };
    }
    return { entries: mapAll(mcp, { source: "opencode-json", flavor: "opencode", rawPi: false }), notes };
  }
  if (isRecord(value.context_servers)) {
    const entries = Object.entries(value.context_servers).map(([name, entry]): EntryOutcome => {
      if (isRecord(entry) && (entry.source === "extension" || !looksLikeServer(entry))) {
        return { note: { code: "zed-extension-server", params: { server: name } } };
      }
      const outcome = mapServerEntry(name, isRecord(entry) ? withoutKey(entry, "source") : entry, { source: "zed-json", flavor: "zed", rawPi: false });
      return outcome;
    });
    return { entries, notes };
  }
  if (looksLikeServer(value)) {
    return { entries: [mapServerEntry(undefined, value, { source: "server-object", flavor: "mcp-servers", rawPi })], notes };
  }
  const values = Object.values(value);
  if (values.length > 0 && values.every(isRecord) && values.some(looksLikeServer)) {
    return { entries: mapAll(value, { source: "server-map", flavor: "mcp-servers", rawPi }), notes };
  }
  return { error: { code: "no-servers-found" } };
}

function withoutKey(entry: Record<string, unknown>, key: string): Record<string, unknown> {
  return Object.fromEntries(Object.entries(entry).filter(([name]) => name !== key));
}

/** `{name}` variables of a registry URL or header value. */
function registryTemplate(
  text: string,
  variables: unknown,
  idPrefix: string,
  reason: "registry-variable" | "registry-header",
): Segment[] {
  const segments: Segment[] = [];
  let last = 0;
  for (const match of text.matchAll(/\{([A-Za-z_][A-Za-z0-9_-]*)\}/g)) {
    const name = match[1] ?? "";
    if (match.index > last) segments.push({ kind: "text", text: text.slice(last, match.index) });
    const variable = isRecord(variables) && isRecord(variables[name]) ? variables[name] as Record<string, unknown> : {};
    segments.push(registryPrompt(`${idPrefix}${name}`, name, match[0], variable, reason));
    last = match.index + match[0].length;
  }
  if (last < text.length) segments.push({ kind: "text", text: text.slice(last) });
  return segments;
}

function registryPrompt(
  id: string,
  label: string,
  from: string,
  input: Record<string, unknown>,
  reason: "registry-variable" | "registry-header",
): Segment {
  const choices = Array.isArray(input.choices) ? input.choices.filter((choice): choice is string => typeof choice === "string") : [];
  return {
    kind: "prompt",
    id,
    reason,
    label,
    from,
    secret: input.isSecret === true,
    ...(typeof input.description === "string" ? { description: input.description } : {}),
    ...(typeof input.default === "string" ? { defaultValue: input.default } : {}),
    ...(input.isRequired === true ? {} : { optional: reason === "registry-header" }),
    ...(choices.length > 0 ? { options: choices } : {}),
  };
}

/** An MCP registry `server.json`: its streamable HTTP remotes; packages wait for registry support. */
function readRegistryServer(server: Record<string, unknown>): EntryOutcome[] {
  const fullName = typeof server.name === "string" ? server.name : "";
  const name = fullName ? nameFromPackage(fullName.split("/").pop() ?? fullName) : undefined;
  const remotes = Array.isArray(server.remotes) ? server.remotes.filter(isRecord) : [];
  const streamable = remotes.filter((remote) => typeof remote.type === "string" && readType(remote.type) === "http" && typeof remote.url === "string");
  if (streamable.length === 0) {
    const sse = remotes.find((remote) => remote.type === "sse");
    if (sse) return [{ note: sseRefusal(name, typeof sse.url === "string" ? sse.url : undefined) }];
    return [{ note: { code: "registry-packages-unsupported", params: serverParam(name) } }];
  }
  return streamable.map((remote): EntryOutcome => {
    const draft = new ServerDraft("registry-server-json", false);
    draft.name = name;
    if (fullName && name !== fullName) draft.originalName = fullName;
    draft.transport = "http";
    draft.url = registryTemplate(remote.url as string, remote.variables, "url.", "registry-variable");
    const headers = Array.isArray(remote.headers) ? remote.headers.filter(isRecord) : [];
    for (const header of headers) {
      if (typeof header.name !== "string" || header.name === "") continue;
      const headerName = header.name;
      if (typeof header.value === "string" && header.value !== "") {
        draft.headers.push([headerName, registryTemplate(header.value, header.variables, `headers.${headerName}.`, "registry-header")]);
      } else {
        draft.headers.push([headerName, [registryPrompt(`headers.${headerName}`, headerName, "", header, "registry-header")]]);
      }
    }
    return { draft };
  });
}
