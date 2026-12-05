import { safeDecode } from "./safe-decode.ts";
import {
  isPlaceholderOnly,
  isSecretName,
  isSecretParameterName,
  looksLikeSecretValue,
  nameWords,
  SECRET_MASK,
  SHORT_SECRET_FLAGS,
} from "./mcp-secrets.ts";

// Masking what Settings › MCP shows of a server (ADR 0006): the parts of a
// URL, a command line or an argument list that look like credentials, by the
// rules of mcp-secrets.ts. Masked strings are for display only; what a mask
// hid can be listed (`urlSecretParts()`, `commandSecretParts()`,
// `argSecretParts()`) for code that must find those values again.

/** Tells a value that names where a secret lives from the secret; it depends on whether the SDK resolves the field. */
type ReferenceTest = (value: string) => boolean;

export interface MaskedValue {
  value: string;
  masked: boolean;
}

/** Where the maskers note the raw text each mask replaced, and its percent-decoded form when that differs. */
type HiddenParts = string[] | undefined;

function hide(hidden: HiddenParts, raw: string): void {
  if (!hidden || raw === "") return;
  hidden.push(raw);
  const decoded = safeDecode(raw);
  if (decoded !== raw) hidden.push(decoded);
}

const URL_AUTHORITY = /^([A-Za-z][A-Za-z0-9+.-]*:\/\/)([^/?#]*)/;

function maskUrlWith(url: string, isReference: ReferenceTest, hidden?: HiddenParts): MaskedValue {
  let masked = false;
  let rest = url;
  let prefix = "";
  const authority = URL_AUTHORITY.exec(url);
  if (authority) {
    const [whole, scheme = "", host = ""] = authority;
    const at = host.lastIndexOf("@");
    if (at >= 0 && !isReference(safeDecode(host.slice(0, at)))) {
      prefix = `${scheme}${SECRET_MASK}${host.slice(at)}`;
      masked = true;
      const userinfo = host.slice(0, at);
      hide(hidden, userinfo);
      // The password alone, as a server may quote it.
      const colon = userinfo.indexOf(":");
      if (colon >= 0) hide(hidden, userinfo.slice(colon + 1));
    } else {
      prefix = whole;
    }
    rest = url.slice(whole.length);
  }
  const queryStart = rest.search(/[?#]/);
  const path = queryStart < 0 ? rest : rest.slice(0, queryStart);
  let query = queryStart < 0 ? "" : rest.slice(queryStart);
  const maskedPath = path
    .split("/")
    .map((segment) => {
      if (!looksLikeSecretValue(safeDecode(segment))) return segment;
      masked = true;
      hide(hidden, segment);
      return SECRET_MASK;
    })
    .join("/");
  query = query.replace(/([?&#;])([^&#;]*)/g, (match, separator: string, part: string) => {
    const equals = part.indexOf("=");
    if (equals < 0) {
      // A bare key (`?ghp_…`), as some servers take it.
      const decoded = safeDecode(part);
      if (!looksLikeSecretValue(decoded) || isReference(decoded)) return match;
      masked = true;
      hide(hidden, part);
      return `${separator}${SECRET_MASK}`;
    }
    const name = part.slice(0, equals);
    const decoded = safeDecode(part.slice(equals + 1));
    if (decoded === "" || isReference(decoded)) return match;
    if (!isSecretParameterName(name) && !looksLikeSecretValue(decoded)) return match;
    masked = true;
    hide(hidden, part.slice(equals + 1));
    return `${separator}${name}=${SECRET_MASK}`;
  });
  return { value: `${prefix}${maskedPath}${query}`, masked };
}

/**
 * A URL with its credentials masked: userinfo, query and fragment parameters
 * whose name names a credential or whose value looks like one, bare query
 * parts and path segments that look like a token (servers that put the key
 * there). The rest is kept character for character; a string that is not a
 * URL is masked the same way.
 */
export function maskUrl(url: string): MaskedValue {
  return maskUrlWith(url, isPlaceholderOnly);
}

/**
 * The raw parts `maskUrl()` hides (userinfo, its password alone, secret query
 * values and bare parts, token-like path segments), each also percent-decoded,
 * for finding them where a message quotes them on their own.
 */
export function urlSecretParts(url: string): string[] {
  const hidden: string[] = [];
  maskUrlWith(url, isPlaceholderOnly, hidden);
  return [...new Set(hidden)];
}

function isUrl(value: string): boolean {
  return /^[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(value);
}

/** `Name=value;Name=value`, as ADO.NET and Azure write connection strings. */
const CONNECTION_STRING_SEGMENT = /^(\s*[A-Za-z][A-Za-z0-9 _.-]*=)([\s\S]*)$/;

function maskConnectionString(value: string, isReference: ReferenceTest, hidden?: HiddenParts): MaskedValue | undefined {
  const segments = value.split(";");
  if (segments.length < 2 || !segments.every((segment) => segment.trim() === "" || CONNECTION_STRING_SEGMENT.test(segment))) {
    return undefined;
  }
  let masked = false;
  const result = segments.map((segment) => {
    const match = CONNECTION_STRING_SEGMENT.exec(segment);
    if (!match) return segment;
    const [, key = "", segmentValue = ""] = match;
    if (segmentValue.trim() === "" || isReference(segmentValue)) return segment;
    if (isSecretName(key.slice(0, -1).trim())) {
      masked = true;
      hide(hidden, segmentValue.trim());
      return `${key}${SECRET_MASK}`;
    }
    const inner = maskValue(segmentValue, isReference, hidden);
    masked ||= inner.masked;
    return `${key}${inner.value}`;
  });
  return { value: result.join(";"), masked };
}

/**
 * One value on its own: a `Name: value` header, a connection string, a
 * `NAME=value` pair, a phrase of several words (`Bearer …`, a whole command
 * line), a URL, or a bare token.
 */
export function maskValue(value: string, isReference: ReferenceTest, hidden?: HiddenParts): MaskedValue {
  const header = /^([A-Za-z0-9_-]+):(\s*)([\s\S]*)$/.exec(value);
  const [, name = "", space = "", headerValue = ""] = header ?? [];
  if (headerValue !== "" && !headerValue.startsWith("//") && isSecretName(name)) {
    if (isReference(headerValue)) return { value, masked: false };
    hide(hidden, headerValue.trim());
    return { value: `${name}:${space}${SECRET_MASK}`, masked: true };
  }
  const connectionString = value.includes(";") ? maskConnectionString(value, isReference, hidden) : undefined;
  if (connectionString) return connectionString;
  const [pair, pairName = "", pairValue = ""] = /^([A-Za-z_][A-Za-z0-9_]*)=([\s\S]*)$/.exec(value) ?? [];
  if (pairValue !== "" && isSecretName(pairName)) {
    if (isReference(pairValue)) return { value, masked: false };
    hide(hidden, pairValue);
    return { value: `${pairName}=${SECRET_MASK}`, masked: true };
  }
  if (/\s/.test(value)) return maskPhrase(value, isReference, hidden);
  if (isUrl(value)) return maskUrlWith(value, isReference, hidden);
  if (pair && pairValue !== "") {
    const inner = maskValue(pairValue, isReference, hidden);
    return { value: `${pairName}=${inner.value}`, masked: inner.masked };
  }
  if (looksLikeSecretValue(value) && !isReference(value)) {
    hide(hidden, value);
    return { value: SECRET_MASK, masked: true };
  }
  return { value, masked: false };
}

/**
 * Several words in one value, masked word by word as an argument list, with
 * the whitespace between them kept: a whole command line in `command`, or
 * `Bearer …` as one argument. Inside a phrase an authorization scheme
 * (`Bearer`, `Basic`, `Token`) or a `Name:` that names a credential makes the
 * next word a secret.
 */
function maskPhrase(value: string, isReference: ReferenceTest, hidden?: HiddenParts): MaskedValue {
  const parts = value.split(/(\s+)/);
  const words = parts.filter((_, index) => index % 2 === 0);
  const result = maskSequence(words, isReference, true, hidden);
  return {
    value: parts.map((part, index) => (index % 2 === 0 ? result.values[index / 2] : part)).join(""),
    masked: result.masked,
  };
}

/** A command, masked like a single argument: a key passed as the executable, or a whole command line, still holds a key. */
export function maskCommand(command: string): MaskedValue {
  return maskValue(command, isPlaceholderOnly);
}

/** The raw parts `maskCommand()` hides, as `urlSecretParts()` lists a URL's. */
export function commandSecretParts(command: string): string[] {
  const hidden: string[] = [];
  maskValue(command, isPlaceholderOnly, hidden);
  return [...new Set(hidden)];
}

function flagTakesSecret(flag: string): boolean {
  if (SHORT_SECRET_FLAGS.has(flag)) return true;
  if (!/^--?[A-Za-z]/.test(flag)) return false;
  const name = flag.replace(/^-+/, "");
  // `--auth user:password`, `--basic-auth …`.
  return isSecretName(name) || nameWords(name).at(-1) === "auth";
}

const SCHEME_WORD = /^(?:bearer|basic|token)$/i;

function maskSequence(
  items: readonly string[],
  isReference: ReferenceTest,
  phrase: boolean,
  hidden?: HiddenParts,
): { values: string[]; masked: boolean } {
  let masked = false;
  let secretNext = false;
  const values = items.map((item) => {
    if (item === "") return item;
    if (secretNext) {
      // `Authorization: Bearer <token>`: the scheme stays readable.
      if (phrase && SCHEME_WORD.test(item)) return item;
      secretNext = false;
      if (!/^-[A-Za-z-]/.test(item)) {
        if (isReference(item)) return item;
        masked = true;
        hide(hidden, item);
        return SECRET_MASK;
      }
    }
    const flag = /^(--?[A-Za-z][A-Za-z0-9_.-]*)=([\s\S]*)$/.exec(item);
    if (flag) {
      const [, name = "", value = ""] = flag;
      if (value !== "" && flagTakesSecret(name) && !isReference(value)) {
        masked = true;
        hide(hidden, value);
        return `${name}=${SECRET_MASK}`;
      }
      const inner = maskValue(value, isReference, hidden);
      masked ||= inner.masked;
      return `${name}=${inner.value}`;
    }
    if (/^--?[A-Za-z][A-Za-z0-9_.-]*$/.test(item)) {
      secretNext = flagTakesSecret(item);
      return item;
    }
    if (phrase) {
      const headerName = /^([A-Za-z0-9_-]+):$/.exec(item);
      if (SCHEME_WORD.test(item) || (headerName && isSecretName(headerName[1] ?? ""))) {
        secretNext = true;
        return item;
      }
    }
    const inner = maskValue(item, isReference, hidden);
    masked ||= inner.masked;
    return inner.value;
  });
  return { values, masked };
}

/**
 * Arguments with credentials masked: the value of a flag that names one
 * (`--api-key=…`, `--token X`, `-k X`, `--auth X`), a `Name: value` header
 * whose name names one, a `NAME=value` pair or a connection string likewise,
 * URLs, the credential after `Bearer` in an argument of several words, and
 * values that look like tokens on their own. A value made only of `${VAR}`
 * placeholders is kept: it says where the secret comes from.
 */
export function maskArgs(args: readonly string[]): { args: string[]; masked: boolean } {
  const { values, masked } = maskSequence(args, isPlaceholderOnly, false);
  return { args: values, masked };
}

/** The raw parts `maskArgs()` hides (a flag's value, the argument after a secret flag, …), as `urlSecretParts()` lists a URL's. */
export function argSecretParts(args: readonly string[]): string[] {
  const hidden: string[] = [];
  maskSequence(args, isPlaceholderOnly, false, hidden);
  return [...new Set(hidden)];
}
