// The skills CLI (`npx skills`, skills.sh), pinned to one version (S8): third
// party code fetched from npm, so it runs with Pi2Web's settings and secrets
// removed from its environment, without a shell, with `--` before anything the
// user typed, a time limit and its whole process group stopped at the end.
import { spawn } from "node:child_process";
import { killProcessGroup } from "@pi2web/server";
import { withoutServerVariables } from "@pi2web/shared/server-env";

/** Published 2026-11-16; raise it on purpose, never to a range. */
export const SKILLS_CLI = "skills@1.9.0";
const MAX_OUTPUT = 1024 * 1024;

export interface SkillsCliResult {
  code: number;
  /** stdout and stderr, colors removed, at most 1 MiB. */
  output: string;
}

export type RunSkillsCli = (args: readonly string[], options: { cwd: string; timeoutMs: number }) => Promise<SkillsCliResult>;

export function cliEnvironment(base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return { ...withoutServerVariables(base), FORCE_COLOR: "0", NO_COLOR: "1", npm_config_yes: "true" };
}

// eslint-disable-next-line no-control-regex -- ANSI escape sequences start with ESC
const ANSI = /\u001b\[[0-9;?]*[A-Za-z]/g;

export const runSkillsCli: RunSkillsCli = (args, { cwd, timeoutMs }) =>
  new Promise((resolve, reject) => {
    const child = spawn("npx", ["--yes", SKILLS_CLI, ...args], { cwd, env: cliEnvironment(), stdio: ["ignore", "pipe", "pipe"], detached: true });
    let output = "";
    const collect = (chunk: Buffer) => {
      if (output.length < MAX_OUTPUT) output = (output + chunk.toString("utf8")).slice(0, MAX_OUTPUT);
    };
    child.stdout.on("data", collect);
    child.stderr.on("data", collect);
    const timer = setTimeout(() => killProcessGroup(child, "SIGKILL"), timeoutMs);
    child.on("error", () => {
      clearTimeout(timer);
      reject(new Error("npx could not be started"));
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code: code ?? 1, output: output.replace(ANSI, "") });
    });
  });
