import { withoutServerVariables } from "@pi2web/shared/server-env";

/**
 * The environment pi runs with: the server's, minus Pi2Web's own settings and
 * secrets (S6, S13). Provider keys in the environment stay, pi needs them.
 */
export function childEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return withoutServerVariables(env);
}
