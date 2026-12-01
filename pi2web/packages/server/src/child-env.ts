/**
 * The environment pi runs with: the server's, minus Pi2Web's own settings and
 * secrets (S6, S13). Provider keys in the environment stay, pi needs them.
 */
export function childEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(env)) {
    if (key.startsWith("P2W_") || key.startsWith("PI_WEB_")) continue;
    out[key] = value;
  }
  return out;
}
