// Pi2Web's own settings and secrets (`P2W_*`, and Pi Web's `PI_WEB_*` a user
// may still have set) never reach a program Pi2Web starts: pi, git, npm, the
// skills CLI (S6, S13). Every child environment is built from this one rule.

/** Whether an environment variable belongs to Pi2Web itself. */
export function isServerVariable(name: string): boolean {
  return name.startsWith("P2W_") || name.startsWith("PI_WEB_");
}

/** A copy of `env` without Pi2Web's own variables. */
export function withoutServerVariables(env: Readonly<Record<string, string | undefined>>): Record<string, string | undefined> {
  const out: Record<string, string | undefined> = {};
  for (const [name, value] of Object.entries(env)) if (!isServerVariable(name)) out[name] = value;
  return out;
}
