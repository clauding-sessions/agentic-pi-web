// The runner's installed copy (install-runner.sh, PLAN §7.8):
//
//   <home>/versions/<version>/   unpacked archives
//   <home>/current → versions/…  the confirmed version
//   <home>/next → versions/…     a staged version, started once on trial
//   <home>/trying                the version on trial (written by the launcher)
//   <home>/update-failed         a version that stopped before it confirmed
//   <home>/bin/pi2web-runner     the launcher the service runs
//
// A runner started from `next` confirms once it has reached the orchestrator:
// `next` becomes `current`. If it stops before that, the launcher starts
// `current` again and leaves `update-failed`, which the old runner reports.
import { existsSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync } from "node:fs";
import { basename, join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import type { AuditLog } from "@pi2web/remote-tls";

export interface Installation {
  home: string;
  /** The version folder this runner runs from. */
  version: string;
  launcher: string;
}

/** Where install-runner.sh puts the runner; the scripts use the same rule. */
export function runnerHome(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string {
  const set = env.P2W_RUNNER_HOME?.trim();
  if (set) return set;
  const home = env.HOME ?? "/";
  if (platform === "darwin") return join(home, "Library", "Application Support", "pi2web-runner", "app");
  const data = env.XDG_DATA_HOME?.startsWith("/") ? env.XDG_DATA_HOME : join(home, ".local", "share");
  return join(data, "pi2web-runner");
}

/** The installed copy this command runs from, or undefined (a checkout, a test). */
export function findInstallation(cli: string = fileURLToPath(new URL("./cli.ts", import.meta.url))): Installation | undefined {
  let real: string;
  try {
    real = realpathSync(cli);
  } catch {
    return undefined;
  }
  const parts = real.split(sep);
  const at = parts.length - 6;
  if (at < 1 || parts[at] !== "versions" || parts.slice(at + 2).join("/") !== "packages/runner/src/cli.ts") return undefined;
  const home = parts.slice(0, at).join(sep) || sep;
  const launcher = join(home, "bin", "pi2web-runner");
  if (!existsSync(launcher)) return undefined;
  return { home, version: parts[at + 1] as string, launcher };
}

function linkName(path: string): string | undefined {
  try {
    return basename(readlinkSync(path));
  } catch {
    return undefined;
  }
}

function readName(path: string): string | undefined {
  try {
    return readFileSync(path, "utf8").trim() || undefined;
  } catch {
    return undefined;
  }
}

/** This runner was started from `next` and has not confirmed yet. */
export function onTrial(install: Installation): boolean {
  return linkName(join(install.home, "next")) === install.version && readName(join(install.home, "trying")) === install.version;
}

/** The trial went well: `next` becomes `current`. */
export function confirmTrial(install: Installation): boolean {
  if (!onTrial(install)) return false;
  renameSync(join(install.home, "next"), join(install.home, "current"));
  rmSync(join(install.home, "trying"), { force: true });
  return true;
}

/** A staged version waits for its trial (update-runner.sh ran). */
export function staged(install: Installation): string | undefined {
  const next = linkName(join(install.home, "next"));
  return next && next !== install.version && existsSync(join(install.home, "versions", next)) ? next : undefined;
}

/** The version whose trial failed, while this one is current. */
export function failedUpdate(install: Installation): string | null {
  const failed = readName(join(install.home, "update-failed"));
  return failed && failed !== install.version && /^[\w.+-]{1,64}$/.test(failed) ? failed : null;
}


/** A version on trial gives up after this long without reaching the orchestrator. */
export const TRIAL_MS = 2 * 60_000;

export interface SelfUpdateOptions {
  install: Installation | undefined;
  service: boolean;
  audit: Pick<AuditLog, "record">;
  log: { info(message: string): void; warn(message: string): void };
  /** Ends the process with this code; its service starts it again. */
  exit?(code: number): void;
  trialMs?: number;
}

/** The runner's side of its own updates: the trial, the report of a failed one, the restart. */
export class SelfUpdate {
  private readonly options: SelfUpdateOptions;
  private trialTimer: NodeJS.Timeout | undefined;

  constructor(options: SelfUpdateOptions) {
    this.options = options;
  }

  get install(): Installation | undefined {
    return this.options.install;
  }

  status(): { installed: boolean; service: boolean; failedUpdate: string | null } {
    const { install, service } = this.options;
    return { installed: install !== undefined, service, failedUpdate: install ? failedUpdate(install) : null };
  }

  /** At start: a version on trial must reach the orchestrator in time, or it stops and the old one runs again. */
  start(): void {
    const { install } = this.options;
    const failed = install ? failedUpdate(install) : null;
    if (failed) this.options.audit.record("runner.update_failed", { version: failed });
    if (!install || !onTrial(install)) return;
    this.options.log.info(`pi2web-runner ${install.version} starts on trial.`);
    this.trialTimer = setTimeout(() => {
      if (!onTrial(install)) return;
      this.options.log.warn(`pi2web-runner ${install.version} did not reach the orchestrator; the previous version starts again.`);
      this.options.audit.record("runner.trial_failed", { version: install.version });
      this.options.exit?.(1);
    }, this.options.trialMs ?? TRIAL_MS);
    this.trialTimer.unref();
  }

  /** Reached the orchestrator, or has nothing to reach (not paired, paused): the trial went well. */
  confirm(): void {
    const { install } = this.options;
    if (!install || !confirmTrial(install)) return;
    clearTimeout(this.trialTimer);
    this.options.audit.record("runner.updated", { version: install.version });
    this.options.log.info(`pi2web-runner ${install.version} is now the current version.`);
  }

  stop(): void {
    clearTimeout(this.trialTimer);
  }

  /** After update-runner.sh staged a version: the service starts the launcher, which tries it. */
  restart(close: () => Promise<void>): void {
    this.options.log.info("A new version is staged; the runner starts again.");
    void close().then(() => this.options.exit?.(75));
  }
}
