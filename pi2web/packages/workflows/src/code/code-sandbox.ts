// Where the Code node's code runs (T11.1/3, W3): a child process in the OS
// sandbox pi's sessions use (bubblewrap on Linux, sandbox-exec on macOS). It
// sees the system read-only, an empty temporary folder of its own as its only
// writable place, the folders it needs to run (the interpreter's, the modules'
// it may load) read-only, and no home, pi or Pi2Web folders; the network only
// when the node allows it. Without a sandbox program it runs unsandboxed, and
// the node says so.
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { findLauncher, probe, sandboxArgv, sandboxPolicy, shellQuote, type Launcher, type ProbeResult } from "@pi2web/sandbox";
import { commandEnvironment } from "../command-env.ts";

export interface CodeLaunchOptions {
  /** The program and its arguments. */
  command: readonly string[];
  network: boolean;
  /** Folders the code needs to read (the interpreter's, modules'). */
  readable: readonly string[];
}

export interface CodeLaunch {
  argv: string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  /** Why the code runs without the sandbox; undefined when it runs in it. */
  unsandboxed?: string;
  /** Removes the temporary folder. */
  cleanup(): void;
}

const protectedDirs = new Set<string>();
let probed: { program: string; result: Promise<ProbeResult> } | undefined;

/** Folders the code must never see, besides the home, pi's folder and the temp folders (the workflow service's state). */
export function protectFromCode(dirs: readonly string[]): void {
  for (const dir of dirs) protectedDirs.add(dir);
}

/** The prefix (`node`, `python3`) for a program's installation, through its links: two levels above the binary. */
export function installationDir(program: string): string {
  try {
    return dirname(dirname(realpathSync(program)));
  } catch {
    return dirname(dirname(program));
  }
}

const UNAVAILABLE: Partial<Record<NodeJS.Platform, string>> = {
  linux: "bubblewrap (bwrap) is not installed",
  darwin: "sandbox-exec was not found",
};

/** How to start `command` for one run: in the sandbox where there is one, else unsandboxed. */
export async function codeLaunch(options: CodeLaunchOptions): Promise<CodeLaunch> {
  const cwd = mkdtempSync(join(tmpdir(), "p2w-code-"));
  const cleanup = () => rmSync(cwd, { recursive: true, force: true });
  const unsandboxed = (reason: string): CodeLaunch => ({
    argv: [...options.command],
    cwd,
    env: { ...commandEnvironment(), HOME: cwd, TMPDIR: cwd },
    unsandboxed: reason,
    cleanup,
  });
  const launcher = findLauncher(process.platform, process.env.PATH);
  if (!launcher) return unsandboxed(UNAVAILABLE[process.platform] ?? `there is no sandbox on ${process.platform}`);
  let policy;
  try {
    policy = sandboxPolicy({
      cwd,
      home: homedir(),
      agentDir: process.env.PI_CODING_AGENT_DIR || join(homedir(), ".pi", "agent"),
      extraHidden: [tmpdir(), ...(process.env.TMPDIR ? [process.env.TMPDIR] : []), ...protectedDirs],
      extraProtected: [...protectedDirs],
      folders: options.readable.map((path) => ({ path, access: "read" as const })),
      network: options.network,
      platform: launcher.platform,
    });
  } catch (error) {
    cleanup();
    throw error;
  }
  const started = await probeOnce(launcher, policy, cwd);
  if (!started.ok) return unsandboxed(started.reason);
  const command = options.command.map(shellQuote).join(" ");
  return { argv: sandboxArgv(launcher, policy, process.env, `exec ${command}`, cwd), cwd, env: {}, cleanup };
}

/** Whether the sandbox starts here, asked once per process. */
function probeOnce(launcher: Launcher, policy: Parameters<typeof probe>[1], tmpDir: string): Promise<ProbeResult> {
  if (probed?.program !== launcher.program) probed = { program: launcher.program, result: probe(launcher, policy, tmpDir) };
  return probed.result;
}
