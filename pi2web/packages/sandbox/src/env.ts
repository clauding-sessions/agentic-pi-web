// The environment sandboxed commands get: a short list of harmless variables
// instead of pi's. pi's environment holds provider keys (ANTHROPIC_API_KEY …),
// tokens and agent sockets (SSH_AUTH_SOCK); none of that goes in.

const ALWAYS = new Set(["PATH", "HOME", "USER", "LOGNAME", "SHELL", "LANG", "LANGUAGE", "TERM", "COLORTERM", "TZ", "PI_SESSION_ID", "PI_PROVIDER", "PI_MODEL", "PI_REASONING_LEVEL", "NO_COLOR", "FORCE_COLOR"]);
/** Only with network: what reaching the network through a proxy needs (paths and proxy URLs). */
const NETWORK = new Set(["HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY", "ALL_PROXY", "SSL_CERT_FILE", "SSL_CERT_DIR", "NODE_EXTRA_CA_CERTS", "REQUESTS_CA_BUNDLE", "CURL_CA_BUNDLE"]);

export function sandboxEnv(env: Readonly<Record<string, string | undefined>>, options: { network: boolean; tmpDir: string; shell: string }): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) continue;
    const upper = key.toUpperCase();
    if (ALWAYS.has(key) || key.startsWith("LC_") || (options.network && NETWORK.has(upper))) out[key] = value;
  }
  out.TMPDIR = options.tmpDir;
  out.SHELL = options.shell;
  out.PI_SANDBOX = "1";
  return out;
}
