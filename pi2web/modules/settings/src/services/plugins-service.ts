// Settings › Plugins: the packages pi loads in a folder; install, remove and
// update through pi's CLI; enable and disable in settings.json
// (plugin-toggle.ts); whether pi would update a package (plugin-updates.ts).
// pi installs, removes and updates; Pi2Web never touches a package's files.
// The control process starts afresh after a change (a package can add a
// provider); open sessions see a change after /reload, as in pi. One change
// runs at a time: two npm installs into pi's package folder would race. After
// a change `onChanged` tells whoever loads packages too (workflow plugins, T9.5/4).
import { globalSettingsPath, mergeSettings, projectSettingsPath, readSettingsLenient } from "@pi2web/pi-config";
import { childEnv, ServiceError, type ServerContext } from "@pi2web/server";
import { isOffline } from "../models/offline.ts";
import { PluginLister } from "./plugin-list.ts";
import { setPackagesDisabled, UNTRUSTED_PROJECT } from "./plugin-toggle.ts";
import { checkPluginUpdates, type RunCommand } from "./plugin-updates.ts";
import type { PluginScope } from "../models/plugin-types.ts";

const CLI_TIMEOUT_MS = 10 * 60_000;

// eslint-disable-next-line no-control-regex -- ANSI escape sequences start with ESC
const ANSI = /\u001b\[[0-9;?]*[A-Za-z]/g;

export type PluginAction = "install" | "remove" | "update" | "enable" | "disable";

export interface PluginsServiceOptions {
  /** The npm command of the update check; tests answer it. */
  runCommand?: RunCommand;
  /** A package was installed, removed, updated or switched. */
  onChanged?: () => void;
}

export class PluginsService {
  readonly #ctx: ServerContext;
  readonly #options: PluginsServiceOptions;
  readonly #lister: PluginLister;
  #queue: Promise<unknown> = Promise.resolve();

  constructor(ctx: ServerContext, options: PluginsServiceOptions = {}) {
    this.#ctx = ctx;
    this.#options = options;
    this.#lister = new PluginLister(ctx);
  }

  list(cwd: string) {
    return this.#lister.list(cwd);
  }

  /** Enables or disables several packages at once; the list and each package's result. */
  async setManyEnabled(cwd: string, packages: { source: string; scope: PluginScope }[], enabled: boolean) {
    const target = await this.#target(cwd);
    const unique = [...new Map(packages.map((p) => [`${p.scope}\0${p.source}`, p])).values()];
    const results = await this.#serial(() => setPackagesDisabled(target, unique, !enabled, true));
    if (results.some((r) => !r.error)) this.#options.onChanged?.();
    return { ...(await this.#lister.list(cwd)), results };
  }

  /** One action on one package (or, for `update` without a source, on every package); the list afterwards. */
  async change(cwd: string, action: PluginAction, source: string | undefined, scope: PluginScope) {
    const target = await this.#target(cwd);
    if (scope === "project" && !target.projectTrusted && action !== "update") throw new ServiceError("forbidden", UNTRUSTED_PROJECT);
    if (action !== "update" && !source) throw new ServiceError("invalid", "source required");

    if (action === "enable" || action === "disable") {
      const [result] = await this.#serial(() => setPackagesDisabled(target, [{ source: source as string, scope }], action === "disable", false));
      if (result?.error) throw new ServiceError(result.error === "Package is not configured" ? "not_found" : "failed", result.error);
      this.#options.onChanged?.();
      return this.#lister.list(cwd);
    }

    // Trust as pi has it saved, said explicitly: pi then runs no project code to ask.
    const approve = target.projectTrusted ? "--approve" : "--no-approve";
    const local = scope === "project" ? ["-l"] : [];
    const args =
      action === "install" ? ["install", ...local, approve, source as string]
      : action === "remove" ? ["remove", ...local, approve, source as string]
      // `--extension`: a source named `self` or `pi` must never update pi itself.
      : source ? ["update", approve, "--extension", source]
      : ["update", "--extensions", approve];
    const { processes } = this.#ctx;
    const run = await this.#serial(async () => {
      try {
        return await processes.cli(args, { cwd, timeoutMs: CLI_TIMEOUT_MS, env: { FORCE_COLOR: "0", NO_COLOR: "1" } });
      } finally {
        await processes.close("control");
      }
    }).catch(() => undefined);
    if (!run) throw new ServiceError("failed", `pi could not ${action} the package`);
    if (run.code !== 0) throw new ServiceError("failed", piReason(run.stderr, run.stdout, `pi could not ${action} the package`));
    this.#options.onChanged?.();
    return this.#lister.list(cwd);
  }

  /** Which packages (or the one named) pi would update, asked with pi's npm command and offline switch. */
  async checkUpdates(cwd: string, only: { source: string; scope: PluginScope } | undefined) {
    const { packages } = await this.#lister.list(cwd);
    const selected = packages.filter((p) => !only || (p.source === only.source && p.scope === only.scope));
    if (only && selected.length === 0) throw new ServiceError("not_found", "Configured package not found");
    const trusted = await this.#lister.trusted(cwd);
    const settings = mergeSettings(
      await readSettingsLenient(globalSettingsPath(this.#ctx.config.piAgentDir)),
      trusted ? await readSettingsLenient(projectSettingsPath(cwd)) : {},
    );
    const npmCommand = Array.isArray(settings.npmCommand) && settings.npmCommand.length > 0 && settings.npmCommand.every((v) => typeof v === "string" && v !== "") ? (settings.npmCommand as string[]) : ["npm"];
    const offline = isOffline();
    return checkPluginUpdates(selected, {
      cwd,
      npmCommand,
      offline,
      env: childEnv(process.env),
      ...(this.#options.runCommand ? { runCommand: this.#options.runCommand } : {}),
    });
  }

  async #target(cwd: string) {
    return { agentDir: this.#ctx.config.piAgentDir, cwd, projectTrusted: await this.#lister.trusted(cwd) };
  }

  #serial<T>(work: () => Promise<T>): Promise<T> {
    const run = this.#queue.then(work, work);
    this.#queue = run.catch(() => undefined);
    return run;
  }
}

/** pi's reason, short: its first error line, never all it wrote. */
function piReason(stderr: string, stdout: string, fallback: string): string {
  const lines = `${stderr}\n${stdout}`.replace(ANSI, "").split("\n").map((l) => l.trim()).filter(Boolean);
  const line = lines.find((l) => /^error\b|failed|not trusted|no matching/i.test(l)) ?? lines.find((l) => !/^(installing|removing|updating)\b/i.test(l));
  return (line ?? fallback).slice(0, 300);
}
