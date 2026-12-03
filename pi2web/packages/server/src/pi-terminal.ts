// A pi CLI command in a pseudo-terminal. `pi auth login` refuses to run
// without one (stdin and stdout must be TTYs), and Pi2Web has no native
// module for terminals: the system's `script` gives pi one. Linux has
// util-linux's `script -c <command>`, which runs the command through a
// shell; the command is built from pi's absolute path and arguments, each
// single-quoted, and the shell is /bin/sh. macOS has BSD `script`, which
// takes the command as arguments, no shell. Input goes in on stdin (pi reads
// it from the terminal), the terminal's output (stdout and stderr together)
// comes out on stdout.
import { spawn, type ChildProcess } from "node:child_process";
import { PiOnceError, trackCliChild } from "./pi-once.ts";

/** One shell word for /bin/sh: single quotes, an embedded quote closed and escaped. */
export const shellQuote = (word: string): string => `'${word.replaceAll("'", "'\\''")}'`;

/** How `script` runs pi on this platform: its arguments and the variables it needs. */
export function terminalCommand(platform: NodeJS.Platform, piPath: string, args: readonly string[]): { args: string[]; env: Record<string, string> } {
  if (platform === "darwin") return { args: ["-q", "/dev/null", piPath, ...args], env: {} };
  // -e: pi's exit code; -E never: script echoes nothing we write (a key would come back).
  return { args: ["-q", "-e", "-E", "never", "-c", [piPath, ...args].map(shellQuote).join(" "), "/dev/null"], env: { SHELL: "/bin/sh" } };
}

/** Starts pi in a terminal, in its own process group, stopped at shutdown unless it exited. */
export function spawnPiInTerminal(piPath: string | undefined, env: NodeJS.ProcessEnv, args: readonly string[], cwd: string): ChildProcess {
  if (!piPath) throw new PiOnceError("pi is not available");
  const command = terminalCommand(process.platform, piPath, args);
  const child = spawn("script", command.args, {
    cwd,
    env: { ...env, ...command.env, TERM: "dumb", NO_COLOR: "1", FORCE_COLOR: "0" },
    stdio: ["pipe", "pipe", "pipe"],
    detached: true,
  });
  trackCliChild(child);
  return child;
}
