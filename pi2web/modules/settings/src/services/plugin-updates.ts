// "Check for updates" on the Plugins panel, as pi decides an update: an npm
// package whose registry version (within its range) is newer than the
// installed one, a git package whose remote branch moved. pi has no dry run,
// so Pi2Web asks the same sources pi asks: the npm command pi is configured
// with (`npmCommand`, in the folder, so its .npmrc applies as for pi) and git
// in pi's own clone, hardened (runGit). Pinned and local packages are not
// checked. Nothing is installed; `pi update` does that.
import { spawn } from "node:child_process";
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { join } from "node:path";
import { runGit } from "@pi2web/git";
import { isRecord } from "@pi2web/shared/is-record";
import { compareVersions, isGitSource, isSourceCheckable, parseNpmSource } from "./plugin-source.ts";
import type { PluginScope, PluginUpdateResult } from "../models/plugin-types.ts";

export interface CheckedPackage {
  source: string;
  scope: PluginScope;
  installedPath?: string;
}

/** Runs a command to its end and resolves with stdout; rejects on a failure. */
export type RunCommand = (command: string, args: readonly string[], options: { cwd: string }) => Promise<string>;

export interface CheckOptions {
  cwd: string;
  /** pi's `npmCommand` setting; `["npm"]` when unset. */
  npmCommand: readonly string[];
  offline: boolean;
  env: NodeJS.ProcessEnv;
  runCommand?: RunCommand;
  git?: (cwd: string, args: readonly string[]) => Promise<string>;
}

const TIMEOUT_MS = 15_000;
const MAX_OUTPUT = 1024 * 1024;

export function commandRunner(env: NodeJS.ProcessEnv): RunCommand {
  return (command, args, { cwd }) =>
    new Promise((resolve, reject) => {
      const child = spawn(command, args, { cwd, env, stdio: ["ignore", "pipe", "ignore"], detached: true });
      let out = "";
      child.stdout.on("data", (chunk: Buffer) => {
        if (out.length < MAX_OUTPUT) out += chunk.toString("utf8");
      });
      const timer = setTimeout(() => {
        try {
          if (child.pid) process.kill(-child.pid, "SIGKILL");
        } catch {
          child.kill("SIGKILL");
        }
      }, TIMEOUT_MS);
      child.on("error", () => {
        clearTimeout(timer);
        reject(new Error(`${command} could not be started`));
      });
      child.on("close", (code) => {
        clearTimeout(timer);
        if (code === 0) resolve(out);
        else reject(new Error(`${command} exited with ${code ?? "a signal"}`));
      });
    });
}

function result(pkg: CheckedPackage, state: PluginUpdateResult["state"], message?: string): PluginUpdateResult {
  const npm = parseNpmSource(pkg.source);
  return { source: pkg.source, scope: pkg.scope, displayName: npm?.name ?? pkg.source, type: npm ? "npm" : "git", state, ...(message ? { message } : {}) };
}

async function installedVersion(installedPath: string): Promise<string> {
  const handle = await open(join(installedPath, "package.json"), constants.O_RDONLY | constants.O_NONBLOCK).catch(() => undefined);
  try {
    const info = await handle?.stat();
    if (handle && info?.isFile() && info.size <= 1024 * 1024) {
      const parsed: unknown = JSON.parse(await handle.readFile("utf8"));
      if (isRecord(parsed) && typeof parsed.version === "string" && compareVersions(parsed.version, parsed.version) === 0) return parsed.version;
    }
  } catch {
    // Reported below.
  } finally {
    await handle?.close();
  }
  throw new Error("Installed package version is unavailable.");
}

/** `npm view <spec> version --json`: one version, or every version the range allows. */
export function newestVersion(stdout: string): string {
  const parsed: unknown = JSON.parse(stdout.trim());
  const versions = (Array.isArray(parsed) ? parsed : [parsed]).filter((v): v is string => typeof v === "string" && compareVersions(v, v) === 0);
  const newest = versions.reduce<string | undefined>((best, v) => (best === undefined || (compareVersions(v, best) ?? 0) > 0 ? v : best), undefined);
  if (!newest) throw new Error("Unexpected response from npm view.");
  return newest;
}

async function checkNpm(pkg: CheckedPackage, installedPath: string, options: CheckOptions, run: RunCommand): Promise<PluginUpdateResult> {
  const npm = parseNpmSource(pkg.source);
  if (!npm) return result(pkg, "unsupported");
  const current = await installedVersion(installedPath);
  const [command = "npm", ...prefix] = options.npmCommand;
  // The spec is the settings' text after `npm:`; `--` keeps it from reading as an option.
  const stdout = await run(command, [...prefix, "view", "--json", "--", npm.version ? npm.spec : npm.name, "version"], { cwd: options.cwd });
  return result(pkg, (compareVersions(newestVersion(stdout), current) ?? 0) > 0 ? "update-available" : "up-to-date");
}

async function checkGit(pkg: CheckedPackage, installedPath: string, git: NonNullable<CheckOptions["git"]>): Promise<PluginUpdateResult> {
  const local = (await git(installedPath, ["rev-parse", "HEAD"])).trim();
  const upstream = (await git(installedPath, ["rev-parse", "--abbrev-ref", "@{upstream}"]).catch(() => "")).trim();
  const ref = upstream.startsWith("origin/") ? `refs/heads/${upstream.slice("origin/".length)}` : "HEAD";
  const remote = /^([0-9a-f]{40,64})\s+/m.exec(await git(installedPath, ["ls-remote", "origin", ref]))?.[1];
  if (!remote) throw new Error("The remote branch could not be read.");
  return result(pkg, local === remote ? "up-to-date" : "update-available");
}

export async function checkPluginUpdates(packages: readonly CheckedPackage[], options: CheckOptions): Promise<PluginUpdateResult[]> {
  const run = options.runCommand ?? commandRunner(options.env);
  const git = options.git ?? ((cwd: string, args: readonly string[]) => runGit(cwd, args, { timeoutMs: TIMEOUT_MS }));
  return Promise.all(
    packages.map(async (pkg) => {
      if (!isSourceCheckable(pkg.source)) return result(pkg, "unsupported", "Pinned or local packages cannot be checked automatically.");
      if (options.offline) return result(pkg, "error", "Update checks are off while PI_OFFLINE is set.");
      if (!pkg.installedPath) return result(pkg, "error", "Package is not installed.");
      try {
        return isGitSource(pkg.source) ? await checkGit(pkg, pkg.installedPath, git) : await checkNpm(pkg, pkg.installedPath, options, run);
      } catch (error) {
        return result(pkg, "error", error instanceof Error && error.message ? error.message.slice(0, 300) : "The check failed.");
      }
    }),
  );
}
