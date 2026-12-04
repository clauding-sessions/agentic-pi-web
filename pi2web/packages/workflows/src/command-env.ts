// The environment of commands a workflow runs (Execute Command, Git): the server's, without
// Pi2Web's own settings and secrets (P2W_*: the encryption key, the password) and the server's
// runtime variables, like pi's (S13).

const HOST_RUNTIME = new Set(["PORT", "NODE_ENV", "NODE_OPTIONS"]);

export function commandEnvironment(base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(base)) {
    if (key.startsWith("P2W_") || key.startsWith("PI_WEB_") || HOST_RUNTIME.has(key)) continue;
    out[key] = value;
  }
  return out;
}
