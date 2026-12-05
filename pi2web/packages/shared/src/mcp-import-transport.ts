import { isLoopbackRedirectUri } from "./mcp-import-validate.ts";
import { type ServerDraft, setLiteralUrl } from "./mcp-import-draft.ts";
import type { Segment } from "./mcp-import-values.ts";
import type { McpImportNote } from "./mcp-import-types.ts";
import { isSecretName } from "./mcp-secrets.ts";
import { literalWord, splitShellWords } from "./shell-words.ts";
import { isRecord } from "./is-record.ts";
import type { EntryContext } from "./mcp-import-entry.ts";

// The transport keys of a server entry: a local command (stdio) or a remote
// URL (HTTP, with headers and OAuth), mapped onto the draft.

type Take = (key: string) => unknown;

type ValueOf = (text: string, resolved: boolean) => Segment[];

export function mapStdio(
  draft: ServerDraft,
  entry: Record<string, unknown>,
  command: unknown,
  take: Take,
  value: ValueOf,
  context: EntryContext,
): McpImportNote | undefined {
  let commandText: string | undefined;
  let args: unknown = take("args");
  let env: unknown = context.flavor === "opencode" ? take("environment") : take("env");
  if (context.flavor === "opencode" && env === undefined) env = take("env");
  if (Array.isArray(command)) {
    // opencode: the command and its arguments in one array.
    if (!command.every((word) => typeof word === "string") || command.length === 0) {
      return { code: "invalid-config", params: { ...serverParam(draft.name), problem: "args" } };
    }
    commandText = command[0];
    args = [...command.slice(1), ...(Array.isArray(args) ? args : [])];
  } else if (isRecord(command)) {
    // Zed's older `"command": { "path", "args", "env" }`.
    commandText = typeof command.path === "string" ? command.path : undefined;
    if (args === undefined) args = command.args;
    if (env === undefined) env = command.env;
    for (const key of Object.keys(command)) {
      if (!["path", "args", "env"].includes(key)) draft.note("dropped-key", { key: `command.${key}` });
    }
  } else if (typeof command === "string") {
    commandText = command;
  }
  if (!commandText) return { code: "no-command-or-url", params: serverParam(draft.name) };

  const argList: unknown[] = Array.isArray(args) ? [...args] : [];
  if (args !== undefined && !Array.isArray(args)) return { code: "invalid-config", params: { ...serverParam(draft.name), problem: "args" } };
  if (argList.length === 0 && /\s/.test(commandText.trim()) && !/^(?:[A-Za-z]:[\\/]|[\\/]|~[\\/]|\.{1,2}[\\/])/.test(commandText.trim())) {
    // Cursor install links put a whole command line into `command`.
    const split = splitShellWords(commandText.trim());
    const words = split.ok ? split.words.map(literalWord) : undefined;
    if (words && words.length > 1 && words.every((word): word is string => word !== undefined)) {
      draft.note("command-split", { command: commandText });
      commandText = words[0] ?? "";
      argList.push(...words.slice(1));
    }
  }
  draft.command = value(commandText, false);
  for (const [index, arg] of argList.entries()) {
    const text = asString(arg);
    if (text === undefined) return { code: "invalid-config", params: { ...serverParam(draft.name), problem: "args", index } };
    draft.args.push(value(text, false));
  }
  if (env !== undefined) {
    if (!isRecord(env)) return { code: "invalid-config", params: { ...serverParam(draft.name), problem: "env" } };
    for (const [key, raw] of Object.entries(env)) {
      if (raw === null) {
        // VS Code unsets an inherited variable with null; pi cannot.
        draft.note("env-null-dropped", { name: key });
        continue;
      }
      const text = asString(raw);
      if (text === undefined) {
        draft.note("dropped-key", { key: `env.${key}` });
        continue;
      }
      if (typeof raw !== "string") draft.note("env-value-stringified", { name: key });
      if (text === "" && isSecretName(key)) {
        draft.env.push([key, [{ kind: "prompt", id: `env.${key}`, reason: "empty", label: key, from: "", secret: true }]]);
        continue;
      }
      draft.env.push([key, value(text, true)]);
    }
  }
  const cwd = take("cwd");
  if (typeof cwd === "string" && cwd !== "") draft.cwd = value(cwd, false);
  else if (cwd !== undefined && cwd !== "") draft.note("dropped-key", { key: "cwd" });
  for (const key of ["headers", "oauth", "auth", "url", "httpUrl", "serverUrl"]) {
    if (key in entry) {
      take(key);
      draft.note("dropped-key", { key });
    }
  }
  return undefined;
}

export function mapHttp(draft: ServerDraft, entry: Record<string, unknown>, url: string, take: Take, value: ValueOf): void {
  const headers = take("headers");
  const urlSegments = value(url, false);
  const hasAuthorization = isRecord(headers) && Object.keys(headers).some((key) => key.toLowerCase() === "authorization");
  if (urlSegments.length === 1 && urlSegments[0] !== undefined && "text" in urlSegments[0]) setLiteralUrl(draft, url, hasAuthorization);
  else draft.url = urlSegments;
  if (isRecord(headers)) {
    for (const [key, raw] of Object.entries(headers)) {
      const text = asString(raw);
      if (text === undefined) {
        draft.note("dropped-key", { key: `headers.${key}` });
        continue;
      }
      if (text.trim() === "") {
        if (key.toLowerCase() === "authorization") {
          // An empty Authorization header is still sent, and it turns OAuth off.
          draft.note("empty-authorization-dropped");
        } else if (isSecretName(key)) {
          draft.headers.push([key, [{ kind: "prompt", id: `headers.${key}`, reason: "empty", label: key, from: "", secret: true, optional: true }]]);
        } else {
          draft.headers.push([key, []]);
        }
        continue;
      }
      draft.headers.push([key, value(text, true)]);
    }
  } else if (headers !== undefined) {
    draft.note("dropped-key", { key: "headers" });
  }

  const oauth = take("oauth");
  const auth = take("auth");
  if (oauth === false) draft.note("oauth-disable-unsupported");
  else if (isRecord(oauth)) mapOAuth(draft, oauth, value);
  else if (oauth !== undefined) draft.note("dropped-key", { key: "oauth" });
  if (isRecord(auth)) {
    // Cursor: { CLIENT_ID, CLIENT_SECRET, scopes }.
    mapOAuth(draft, {
      ...(auth.CLIENT_ID !== undefined ? { clientId: auth.CLIENT_ID } : {}),
      ...(auth.CLIENT_SECRET !== undefined ? { clientSecret: auth.CLIENT_SECRET } : {}),
      ...(auth.scopes !== undefined ? { scopes: auth.scopes } : {}),
    }, value, "auth.");
    for (const key of Object.keys(auth)) {
      if (!["CLIENT_ID", "CLIENT_SECRET", "scopes"].includes(key)) draft.note("oauth-option-dropped", { key: `auth.${key}` });
    }
  } else if (auth !== undefined) {
    draft.note("dropped-key", { key: "auth" });
  }
  for (const key of ["command", "args", "env", "environment", "cwd"]) {
    if (key in entry) {
      take(key);
      draft.note("dropped-key", { key });
    }
  }
}

function mapOAuth(draft: ServerDraft, oauth: Record<string, unknown>, value: ValueOf, prefix = "oauth."): void {
  for (const [key, raw] of Object.entries(oauth)) {
    switch (key) {
      case "clientId":
        if (typeof raw === "string" && raw !== "") draft.oauth.clientId = value(raw, false);
        break;
      case "clientSecret":
        if (typeof raw === "string" && raw !== "") draft.oauth.clientSecret = value(raw, true);
        break;
      case "callbackPort":
        if (typeof raw === "number" && Number.isInteger(raw) && raw >= 1 && raw <= 65535) draft.oauth.callbackPort = raw;
        else draft.note("callback-port-dropped", { value: String(raw) });
        break;
      case "clientName":
        if (typeof raw === "string" && raw.trim()) draft.oauth.clientName = value(raw, false);
        else draft.note("oauth-option-dropped", { key: `${prefix}${key}` });
        break;
      case "clientRegistration":
        // pi's own key: "auto" (its default), "dcr" or "cimd"; validation says when "cimd" cannot work with the rest.
        if (raw === "auto" || raw === "dcr" || raw === "cimd") draft.oauth.clientRegistration = raw;
        else draft.note("oauth-option-dropped", { key: `${prefix}${key}` });
        break;
      case "authServerMetadataUrl":
        // pi checks it is https (or http on a loopback host); validation says so when it is not.
        if (typeof raw === "string" && raw !== "") draft.oauth.authServerMetadataUrl = value(raw, false);
        else draft.note("oauth-option-dropped", { key: `${prefix}${key}` });
        break;
      case "callbackUrl":
      case "redirectUri":
        if (typeof raw === "string" && isLoopbackRedirectUri(raw)) draft.oauth.callbackUrl = value(raw, false);
        else draft.note("callback-url-dropped", { value: String(raw) });
        break;
      case "scope":
      case "scopes": {
        const scope = Array.isArray(raw) ? raw.filter((item) => typeof item === "string").join(" ") : typeof raw === "string" ? raw : "";
        if (scope) draft.oauth.scope = value(scope, false);
        break;
      }
      case "enabled":
        // Gemini's switch for OAuth; pi uses OAuth whenever no Authorization header is set.
        if (raw === false) draft.note("oauth-disable-unsupported");
        break;
      default:
        draft.note("oauth-option-dropped", { key: `${prefix}${key}` });
    }
  }
  const { callbackPort, callbackUrl } = draft.oauth;
  if (callbackPort !== undefined && callbackUrl) {
    const text = callbackUrl.map((segment) => ("text" in segment ? segment.text : "")).join("");
    let urlPort = "";
    try {
      urlPort = new URL(text).port;
    } catch {
      // Not a URL once placeholders are filled in; validation reports it.
    }
    if (urlPort && Number(urlPort) !== callbackPort) {
      draft.note("callback-url-dropped", { value: text });
      draft.oauth.callbackUrl = undefined;
    }
  }
}

export function serverParam(name: string | undefined): Record<string, string> {
  return name ? { server: name } : {};
}

export function asString(value: unknown): string | undefined {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return undefined;
}
