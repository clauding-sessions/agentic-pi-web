import { isRecord } from "./is-record.ts";
import { maskArgs, maskCommand, maskUrl, maskValue } from "./mcp-secret-mask.ts";
import { isReferenceOnly, isSecretName } from "./mcp-secrets.ts";

// Which values of a server entry are literal secrets, written out rather than
// referenced: those may only be saved in the global mcp.json.

export type LiteralSecretField =
  | { kind: "env" | "header"; name: string }
  | { kind: "oauth-client-secret" | "url" | "args" | "command" };

/** A resolved value (env, header, `oauth.clientSecret`) written out rather than referenced or computed. */
function isLiteral(value: string): boolean {
  return !value.startsWith("!") && !isReferenceOnly(value);
}

function literalSecretValue(name: string, value: string): boolean {
  if (!isLiteral(value) || value === "") return false;
  return isSecretName(name) || /^(?:bearer|basic|token)\s+\S/i.test(value) || maskValue(value, isReferenceOnly).masked;
}

/**
 * The parts of an entry that carry a credential written into the file itself:
 * env and header values that are not `${VAR}` references or `!command`s and
 * are named like or look like a secret, a literal `oauth.clientSecret`, and
 * credentials in the URL, the command, or the arguments. The entry need not
 * be valid; values that are not strings are skipped.
 */
export function literalSecretFields(config: unknown): LiteralSecretField[] {
  if (!isRecord(config)) return [];
  const fields: LiteralSecretField[] = [];
  for (const kind of ["env", "headers"] as const) {
    const values = config[kind];
    if (!isRecord(values)) continue;
    for (const [name, value] of Object.entries(values)) {
      if (typeof value === "string" && literalSecretValue(name, value)) {
        fields.push({ kind: kind === "env" ? "env" : "header", name });
      }
    }
  }
  const clientSecret = isRecord(config.oauth) ? config.oauth.clientSecret : undefined;
  if (typeof clientSecret === "string" && clientSecret !== "" && isLiteral(clientSecret)) {
    fields.push({ kind: "oauth-client-secret" });
  }
  if (typeof config.url === "string" && maskUrl(config.url).masked) fields.push({ kind: "url" });
  if (typeof config.command === "string" && maskCommand(config.command).masked) fields.push({ kind: "command" });
  if (Array.isArray(config.args)) {
    const args = config.args.filter((arg): arg is string => typeof arg === "string");
    if (maskArgs(args).masked) fields.push({ kind: "args" });
  }
  return fields;
}
