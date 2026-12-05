// Secret classification and masking for MCP server entries (ADR 0006). The
// Settings panel and the trust dialog show a server's command, arguments and
// URL to a browser that may be on another machine, and a project's `mcp.json`
// is whatever its repository committed. Env and header values are never sent
// at all (names only); this module covers what is shown: it masks the parts
// of a URL or an argument list that look like credentials. The same rules
// decide which values of an entry are literal secrets, which may only be
// saved in the global file.
//
// It is pure (no Node APIs), so the browser-side importer can use it too.
// Masked strings are for display only; nothing parses them back. What a mask
// hid can be listed (`urlSecretParts()`, `commandSecretParts()`,
// `argSecretParts()`), for code that must find those values again in other
// text, such as a connection test's error message.

export const SECRET_MASK = "•••";

/** Words that name a credential wherever they appear in a name: `OPENAI_API_KEY`, `x-api-key`, `accessToken`. */
const SECRET_WORDS = new Set([
  "key",
  "apikey",
  "token",
  "secret",
  "password",
  "passwd",
  "passphrase",
  "pwd",
  "pass",
  "credential",
  "credentials",
  "authorization",
  "bearer",
  "jwt",
  "cookie",
  "signature",
  "pat",
]);

/** Names that hold credentials in a query string as well: `?auth=…`, Azure's `sig=…`. */
const SECRET_PARAMETER_WORDS = new Set([...SECRET_WORDS, "auth", "sig", "code", "pw"]);

/** A word that ends in one of these is a credential too, as all-caps names run words together: `GITHUBTOKEN`. */
const SECRET_SUFFIXES = ["token", "secret", "password", "passwd", "apikey"];

/**
 * A name that ends in one of these words describes a credential rather than
 * holding one: `API_KEY_FILE`, `TOKEN_URL`, `AWS_ACCESS_KEY_ID`.
 */
const QUALIFIER_WORDS = new Set([
  "file",
  "path",
  "dir",
  "url",
  "uri",
  "endpoint",
  "id",
  "name",
  "type",
  "header",
  "env",
  "var",
  "length",
  "ttl",
  "expiry",
  "expires",
  "timeout",
  "mode",
  "format",
]);

/** Short flags that take a credential as their next argument. */
export const SHORT_SECRET_FLAGS = new Set(["-k"]);

export function nameWords(name: string): string[] {
  return name
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

function namesSecret(name: string, words: ReadonlySet<string>): boolean {
  const parts = nameWords(name);
  if (parts.length > 1 && QUALIFIER_WORDS.has(parts[parts.length - 1] ?? "")) return false;
  return parts.some(
    (word) => words.has(word) || SECRET_SUFFIXES.some((suffix) => word.length > suffix.length && word.endsWith(suffix)),
  );
}

/** Whether an env variable, header, or flag name names a credential. */
export function isSecretName(name: string): boolean {
  return namesSecret(name, SECRET_WORDS);
}

export function isSecretParameterName(name: string): boolean {
  let decoded = name;
  try {
    decoded = decodeURIComponent(name);
  } catch {
    // Keep the raw name.
  }
  return namesSecret(decoded, SECRET_PARAMETER_WORDS);
}

/** Prefixes that well-known services give their keys and tokens. */
const KNOWN_TOKEN = new RegExp(
  "^(?:" + [
    "sk-[A-Za-z0-9_-]{16,}",
    "(?:sk|pk|rk)_(?:live|test)_[A-Za-z0-9]{16,}",
    "gh[pousr]_[A-Za-z0-9]{20,}",
    "github_pat_[A-Za-z0-9_]{20,}",
    "glpat-[A-Za-z0-9_-]{16,}",
    "xox[abposr]-[A-Za-z0-9-]{10,}",
    "(?:AKIA|ASIA)[0-9A-Z]{16}",
    "AIza[0-9A-Za-z_-]{30,}",
    "ya29\\.[0-9A-Za-z_-]{20,}",
    "npm_[A-Za-z0-9]{30,}",
    "hf_[A-Za-z0-9]{30,}",
    "shp(?:at|ss|ca|pa)_[A-Fa-f0-9]{20,}",
    "dop_v1_[a-f0-9]{40,}",
    "lin_api_[A-Za-z0-9]{20,}",
  ].join("|") + ")",
);
const JWT = /^eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*$/;
const TOKEN_CHARACTERS = /^[A-Za-z0-9_\-+/=.~]+$/;
const GENERIC_TOKEN_MIN_LENGTH = 24;
const GENERIC_TOKEN_MIN_ENTROPY = 3.5;

function entropyPerCharacter(value: string): number {
  const counts = new Map<string, number>();
  for (const character of value) counts.set(character, (counts.get(character) ?? 0) + 1);
  let entropy = 0;
  for (const count of counts.values()) {
    const p = count / value.length;
    entropy -= p * Math.log2(p);
  }
  return entropy;
}

/**
 * Whether a bare value looks like a key or a token: a well-known prefix, a
 * JWT, or a long random-looking string. Paths, file names, package names and
 * URLs do not count, and neither does a value made only of `${VAR}`
 * references.
 */
export function looksLikeSecretValue(value: string): boolean {
  if (/\s/.test(value) || isReferenceOnly(value)) return false;
  if (KNOWN_TOKEN.test(value) || JWT.test(value)) return true;
  if (value.length < GENERIC_TOKEN_MIN_LENGTH || !TOKEN_CHARACTERS.test(value)) return false;
  // Paths, relative paths, home paths, and file names.
  if (/^[./~]/.test(value) || /\.[A-Za-z][A-Za-z0-9]{0,4}$/.test(value) || value.split("/").length > 2) return false;
  if (!/\d/.test(value) || !/[A-Za-z]/.test(value)) return false;
  // Random keys mix cases, are hex, or run without separators; dashed words
  // with dates and versions (`mcp-server-postgres-2024-10-01`) are names.
  const opaque = (/[a-z]/.test(value) && /[A-Z]/.test(value)) || /^[0-9a-f]+$/i.test(value) || !/[-_.]/.test(value);
  return opaque && entropyPerCharacter(value) >= GENERIC_TOKEN_MIN_ENTROPY;
}

const REFERENCE = /\$\{[A-Za-z_][A-Za-z0-9_]*\}|\$[A-Za-z_][A-Za-z0-9_]*/;
const REFERENCES = new RegExp(REFERENCE.source, "g");
/** The scheme word and its space that start an `Authorization` header value. */
export const AUTHORIZATION_SCHEME = /^(?:bearer|basic|token)\s+/i;

/** Whether `value`, after an optional authorization scheme, is only `pattern` matches and separators. */
function onlyMatches(value: string, pattern: RegExp, patterns: RegExp): boolean {
  const withoutScheme = value.replace(AUTHORIZATION_SCHEME, "");
  // Separators between references (`${USER}:${PASS}`) add nothing secret.
  return pattern.test(withoutScheme) && /^[^A-Za-z0-9]*$/.test(withoutScheme.replace(patterns, ""));
}

/**
 * Whether a value the SDK resolves (an env value, a header value,
 * `oauth.clientSecret`) is only `${VAR}` / `$VAR` references, optionally after
 * an authorization scheme (`Bearer ${TOKEN}`): it names where the secret
 * lives, not the secret.
 */
export function isReferenceOnly(value: string): boolean {
  // `$$` and `$!` are escapes for a literal `$` and `!`, never a reference.
  return onlyMatches(value.replace(/\$[$!]/g, "_x"), REFERENCE, REFERENCES);
}

/**
 * `${NAME}`, or `$NAME` spelled as an environment variable (`$GITHUB_TOKEN`).
 * The SDK uses `command`, `args` and `url` as written and expands neither
 * there, so `$Passw0rd` is just a password that starts with `$`. A wrapper
 * that does expand them (mcp-remote's `--header "Authorization: Bearer
 * ${TOKEN}"`, `sh -c`) reads the value from its environment.
 */
const PLACEHOLDER = /\$\{[A-Za-z_][A-Za-z0-9_]*\}|\$[A-Z_][A-Z0-9_]*(?![A-Za-z0-9_])/;
const PLACEHOLDERS = new RegExp(PLACEHOLDER.source, "g");

/** Whether a value used as written is only placeholders, optionally after an authorization scheme. */
export function isPlaceholderOnly(value: string): boolean {
  return onlyMatches(value, PLACEHOLDER, PLACEHOLDERS);
}
