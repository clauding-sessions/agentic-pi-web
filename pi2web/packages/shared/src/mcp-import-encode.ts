import type { McpServerConfig } from "./mcp-types.ts";
import { isSecretName, SECRET_MASK } from "./mcp-secrets.ts";
import { maskArgs, maskUrl } from "./mcp-secret-mask.ts";
import type {
  McpImportField,
  McpImportFieldReason,
  McpImportNote,
  McpImportPath,
  McpImportServer,
  McpImportTarget,
} from "./mcp-import-types.ts";
import {
  escapeConfigValue,
  expandsHome,
  HOME_VARIABLES,
  isCommandConfigValue,
  isPlaceholderPath,
  isResolvedPath,
  pathKey,
  pathLabel,
  placeholderSpans,
  sealPiText,
  type Segment,
} from "./mcp-import-values.ts";
import { previewText, type ServerDraft } from "./mcp-import-draft.ts";

// A finished draft as pi's entry (finishDraft): every value encoded for pi,
// secrets masked in the preview, and the fields the user still has to fill in
// (a variable, the home folder, an input) with where each value goes.

type TargetPart = string | { field: string };

const PI_REFERENCE = /\$\{[^{}]*\}/g;

const SHARED_REASONS = new Set<McpImportFieldReason>(["variable", "home", "workspace-basename", "unsupported-variable", "input"]);

class Encoder {
  readonly fields = new Map<string, McpImportField>();
  private readonly argTexts: string[];
  private readonly urlText: string;
  private readonly draft: ServerDraft;
  constructor(draft: ServerDraft) {
    [this.draft, this.argTexts] = [draft, draft.args.map(previewText)];
    this.urlText = previewText(draft.url ?? []);
  }

  /** Encodes one value: records its fields and returns the preview string the config holds. */
  encode(path: McpImportPath, segments: readonly Segment[]): string {
    const resolved = isResolvedPath(path);
    const label = pathLabel(path);
    const whole = previewText(segments);
    const parts: TargetPart[] = [];
    let encoding: McpImportTarget["encoding"];
    let escaped = false;
    const atStart = () => parts.every((part) => part === "");

    const literal = (text: string) => {
      if (!resolved) {
        parts.push(text);
        return;
      }
      // The source passes `$NAME` on as text; pi would have read it as a variable.
      const bare = /\$([A-Za-z_][A-Za-z0-9_]*)/.exec(text);
      if (bare?.[1]) this.draft.note("bare-dollar-literal", { field: label, name: bare[1] });
      const value = escapeConfigValue(text, { atStart: atStart() });
      if (value !== text) escaped = true;
      parts.push(value);
    };
    const raw = (text: string) => parts.push(text);
    const field = (id: string) => parts.push({ field: id });

    if (!resolved && expandsHome(path) && segments.length === 1 && segments[0] !== undefined && "text" in segments[0] && isPlaceholderPath(whole)) {
      // `--root=/path/to/dir` and `ROOT=/path/to/dir` keep their prefix; only the path is asked for.
      const prefix = path[0] === "args" ? /^(?:--?[A-Za-z][A-Za-z0-9_.-]*|[A-Za-z_][A-Za-z0-9_]*)=/.exec(whole)?.[0] ?? "" : "";
      const example = whole.slice(prefix.length);
      if (isPlaceholderPath(example)) {
        if (prefix) raw(prefix);
        field(this.field(path, "placeholder-path", example, example, "text"));
        return this.target(path, parts, undefined);
      }
    }

    let offset = 0;
    segments.forEach((segment, index) => {
      const next = segments[index + 1];
      const followedBySeparator = next === undefined || ("text" in next && /^[\\/]/.test(next.text));
      const placeholders = (text: string, push: (text: string) => void, skip: [number, number][]) => {
        let last = 0;
        for (const [start, end] of placeholderSpans(text)) {
          if (skip.some(([from, to]) => start < to && end > from)) continue;
          if (start > last) push(text.slice(last, start));
          if (path[0] === "url" && isInUrlComponent(whole, offset + start)) encoding = "uri-component";
          const placeholder = text.slice(start, end);
          field(this.field(path, "placeholder", placeholderLabel(path, placeholder), placeholder));
          last = end;
        }
        if (last < text.length) push(text.slice(last));
      };
      switch (segment.kind) {
        case "text":
          placeholders(segment.text, literal, []);
          break;
        case "pi": {
          const text = next ? sealPiText(segment.text) : segment.text;
          if (resolved && atStart() && isCommandConfigValue(text)) {
            this.draft.note("shell-command-value", { field: label });
            raw(text);
            break;
          }
          const references = [...text.matchAll(PI_REFERENCE)].map((match): [number, number] => [match.index, match.index + match[0].length]);
          placeholders(text, raw, references);
          break;
        }
        case "env":
          if (resolved) {
            raw(`\${${segment.name}}`);
            if (segment.fallback !== undefined) {
              this.draft.note("variable-fallback-dropped", { field: label, name: segment.name, fallback: segment.fallback });
            }
            if (segment.shell) this.draft.note("shell-variable", { field: label, name: segment.name });
            else if (segment.from !== `\${${segment.name}}`) {
              this.draft.note("variable-translated", { field: label, from: segment.from, to: `\${${segment.name}}` });
            }
          } else if (expandsHome(path) && atStart() && HOME_VARIABLES.has(segment.name) && followedBySeparator) {
            raw("~");
            this.draft.note("home-translated", { field: label, from: segment.from });
          } else {
            field(this.field(path, "variable", segment.name, segment.from, undefined, segment.fallback));
            this.draft.note(segment.shell ? "shell-variable" : "variable-unsupported-here", { field: label, name: segment.name });
          }
          break;
        case "input":
          field(this.inputField(path, segment));
          break;
        case "home":
          if (resolved) {
            // pi reads `${HOME}`, which Windows does not set by default: the connection then fails to resolve it.
            raw("${HOME}");
            this.draft.note("home-variable-translated", { field: label, from: segment.from, to: "${HOME}" });
          } else if (expandsHome(path) && atStart() && followedBySeparator) {
            raw("~");
            this.draft.note("home-translated", { field: label, from: segment.from });
          } else {
            field(this.field(path, "home", "userHome", segment.from, "text"));
          }
          break;
        case "workspace":
          if (path[0] === "url" || path[0] === "oauth") {
            field(this.field(path, "variable", "workspaceFolder", segment.from, "text"));
          } else {
            raw(".");
            this.draft.note("workspace-folder-relative", { field: label, from: segment.from });
          }
          break;
        case "workspace-basename":
          field(this.field(path, "workspace-basename", "workspaceFolderBasename", segment.from, "text"));
          break;
        case "unsupported":
          field(this.field(path, "unsupported-variable", segment.from, segment.from));
          this.draft.note("unsupported-variable", { field: label, variable: segment.from });
          break;
        case "prompt":
          if (path[0] === "url" && isInUrlComponent(whole, offset)) encoding = "uri-component";
          field(this.promptField(path, segment));
          break;
      }
      offset += ("text" in segment ? segment.text : segment.from).length;
    });
    if (escaped) this.draft.note("escaped-value", { field: label });
    return this.target(path, parts, encoding);
  }

  /** Records the value at `path` as a target of its fields; returns the preview string. */
  private target(path: McpImportPath, parts: TargetPart[], encoding: McpImportTarget["encoding"]): string {
    const compact = parts.filter((part) => part !== "");
    for (const id of new Set(compact.flatMap((part) => (typeof part === "string" ? [] : [part.field])))) {
      const field = this.fields.get(id) as McpImportField;
      if (!field.targets.some((target) => pathKey(target.path) === pathKey(path))) {
        field.targets.push({ path, parts: compact, ...(encoding ? { encoding } : {}) });
      }
    }
    return compact.map((part) => (typeof part === "string" ? part : (this.fields.get(part.field)?.placeholder ?? ""))).join("");
  }

  /** A field for `path`; variables and the like are shared by every value that uses them. */
  private field(
    path: McpImportPath,
    reason: McpImportFieldReason,
    label: string,
    placeholder: string,
    kind?: McpImportField["kind"],
    defaultValue?: string,
  ): string {
    let id = SHARED_REASONS.has(reason) ? `${reason}.${label}` : pathLabel(path);
    if (!SHARED_REASONS.has(reason)) {
      for (let count = 2; this.fields.has(id); count++) id = `${pathLabel(path)}#${count}`;
    } else if (this.fields.has(id)) {
      return id;
    }
    const secret = this.isSecretContext(path, placeholder) || isSecretName(label);
    const authorization = path[0] === "headers" && path[1].toLowerCase() === "authorization";
    this.fields.set(id, {
      id,
      kind: kind ?? (secret ? "password" : "text"),
      reason,
      label,
      placeholder,
      ...(defaultValue !== undefined ? { defaultValue } : {}),
      // Left blank, the header is removed and pi signs in with OAuth instead.
      ...(reason === "placeholder" && authorization ? { optional: true } : {}),
      targets: [],
    });
    return id;
  }

  private inputField(path: McpImportPath, segment: Extract<Segment, { kind: "input" }>): string {
    const id = `input.${segment.id}`;
    if (this.fields.has(id)) return id;
    const input = this.draft.inputs?.get(segment.id);
    if (!input) this.draft.note("input-undefined", { id: segment.id });
    else if (input.type === "command") this.draft.note("input-command-unsupported", { id: segment.id });
    const options = input?.type === "pickString" && input.options && input.options.length > 0 ? input.options : undefined;
    const secret = input?.password === true || this.isSecretContext(path, segment.from);
    this.fields.set(id, {
      id,
      kind: options ? "select" : secret ? "password" : "text",
      reason: "input",
      label: segment.id,
      placeholder: segment.from,
      ...(input?.description ? { description: input.description } : {}),
      ...(input?.default !== undefined ? { defaultValue: input.default } : {}),
      ...(options ? { options } : {}),
      targets: [],
    });
    return id;
  }

  private promptField(path: McpImportPath, segment: Extract<Segment, { kind: "prompt" }>): string {
    if (this.fields.has(segment.id)) return segment.id;
    this.fields.set(segment.id, {
      id: segment.id,
      kind: segment.options ? "select" : segment.secret || this.isSecretContext(path, segment.from) ? "password" : "text",
      reason: segment.reason,
      label: segment.label,
      placeholder: segment.from,
      ...(segment.description ? { description: segment.description } : {}),
      ...(segment.defaultValue !== undefined ? { defaultValue: segment.defaultValue } : {}),
      ...(segment.options ? { options: segment.options } : {}),
      ...(segment.optional ? { optional: true } : {}),
      targets: [],
    });
    return segment.id;
  }

  /** Whether the value at `path` is a credential by where it sits, by the rules of `lib/mcp-secrets.ts`. */
  private isSecretContext(path: McpImportPath, placeholder: string): boolean {
    switch (path[0]) {
      case "env":
      case "headers":
        return isSecretName(path[1]);
      case "oauth":
        return path[1] === "clientSecret";
      case "args": {
        // `--token=…`, `TOKEN=…`, `Authorization: Bearer …` as one argument, or the value after `--token`.
        if (maskArgs([this.argTexts[path[1]] ?? ""]).masked) return true;
        const previous = this.argTexts[path[1] - 1];
        return previous !== undefined && flagTakesSecret(previous);
      }
      case "url": {
        const at = this.urlText.indexOf(placeholder);
        const param = at < 0 ? undefined : /[?&]([^=&?#]+)=[^&#]*$/.exec(this.urlText.slice(0, at))?.[1];
        return param !== undefined && isSecretQueryParameter(param);
      }
      default:
        return false;
    }
  }
}

/** Whether the argument after `flag` is a credential (`--token X`, `-k X`), as `maskArgs` reads it. */
function flagTakesSecret(flag: string): boolean {
  return maskArgs([flag, "x"]).args[1] === SECRET_MASK;
}

/** Whether a query parameter of this name carries a credential (`key`, `token`, `sig`…), as `maskUrl` reads it. */
function isSecretQueryParameter(name: string): boolean {
  return maskUrl(`https://host.invalid/?${name}=x`).masked;
}

function placeholderLabel(path: McpImportPath, placeholder: string): string {
  if (path[0] === "env" || path[0] === "headers") return path[1];
  return placeholder.replace(/^[<{\s]+|[>}\s]+$/g, "") || pathLabel(path);
}

/** Whether `offset` in a URL falls after its authority, in the path, query or fragment. */
function isInUrlComponent(url: string, offset: number): boolean {
  const scheme = url.indexOf("//");
  const authorityEnd = url.slice(scheme < 0 ? 0 : scheme + 2).search(/[/?#]/);
  return authorityEnd >= 0 && offset >= (scheme < 0 ? 0 : scheme + 2) + authorityEnd;
}

/** Encodes a draft into a server, or a note saying why it cannot be one. */
export function finishDraft(draft: ServerDraft): { server: McpImportServer } | { note: McpImportNote } {
  const encoder = new Encoder(draft);
  let config: Record<string, unknown>;
  // Encoded in config order, so fields are listed in the order the values appear.
  if (draft.transport === "stdio" && draft.command && previewText(draft.command) !== "") {
    const command = encoder.encode(["command"], draft.command);
    const args = draft.args.map((segments, index) => encoder.encode(["args", index], segments));
    const env: Record<string, string> = {};
    for (const [key, segments] of draft.env) env[key] = encoder.encode(["env", key], segments);
    config = {
      command,
      ...(args.length > 0 ? { args } : {}),
      ...(Object.keys(env).length > 0 ? { env } : {}),
      ...(draft.cwd ? { cwd: encoder.encode(["cwd"], draft.cwd) } : {}),
    };
  } else if (draft.transport === "http" && draft.url && previewText(draft.url) !== "") {
    const url = encoder.encode(["url"], draft.url);
    const headers: Record<string, string> = {};
    for (const [key, segments] of draft.headers) headers[key] = encoder.encode(["headers", key], segments);
    const oauth: Record<string, unknown> = {};
    const { clientId, clientSecret, callbackPort, clientName, clientRegistration, callbackUrl, scope, authServerMetadataUrl } = draft.oauth;
    if (clientId) oauth.clientId = encoder.encode(["oauth", "clientId"], clientId);
    if (clientSecret) oauth.clientSecret = encoder.encode(["oauth", "clientSecret"], clientSecret);
    if (callbackPort !== undefined) oauth.callbackPort = callbackPort;
    if (clientName) oauth.clientName = encoder.encode(["oauth", "clientName"], clientName);
    if (clientRegistration) oauth.clientRegistration = clientRegistration;
    if (callbackUrl) oauth.callbackUrl = encoder.encode(["oauth", "callbackUrl"], callbackUrl);
    if (scope) oauth.scope = encoder.encode(["oauth", "scope"], scope);
    if (authServerMetadataUrl) oauth.authServerMetadataUrl = encoder.encode(["oauth", "authServerMetadataUrl"], authServerMetadataUrl);
    config = {
      url,
      ...(Object.keys(headers).length > 0 ? { headers } : {}),
      ...(Object.keys(oauth).length > 0 ? { oauth } : {}),
    };
  } else {
    return { note: { code: "no-command-or-url", ...(draft.name ? { params: { server: draft.name } } : {}) } };
  }
  if (draft.exposure !== undefined) config.exposure = draft.exposure;
  if (draft.toolExposure !== undefined) config.toolExposure = draft.toolExposure;
  if (draft.enabled === false) config.enabled = false;
  if (draft.timeout !== undefined) config.timeout = draft.timeout;
  if (draft.description !== undefined) config.description = draft.description;
  return {
    server: {
      name: draft.name ?? "",
      ...(draft.originalName !== undefined ? { originalName: draft.originalName } : {}),
      config: config as unknown as McpServerConfig,
      fields: [...encoder.fields.values()],
      notes: draft.notes,
      source: draft.source,
      rawPi: draft.rawPi,
      ...(draft.scopeHint ? { scopeHint: draft.scopeHint } : {}),
    },
  };
}
