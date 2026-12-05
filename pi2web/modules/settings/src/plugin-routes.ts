// Settings › Plugins:
//   GET  /api/plugins?cwd=     the packages pi loads there (plugin-list.ts)
//   POST /api/plugins          install / remove / update through pi's CLI;
//                              enable / disable in settings.json (plugin-toggle.ts)
//   POST /api/plugins/check    whether pi would update a package (plugin-updates.ts)
// pi installs, removes and updates; Pi2Web never touches a package's files.
// The control process starts afresh after a change (a package can add a
// provider); open sessions see a change after /reload, as in pi.
import { z } from "zod";
import { childEnv, readJson, readQuery, type App, type ServerContext } from "@pi2web/server";
import { globalSettingsPath, mergeSettings, projectSettingsPath, readSettingsLenient } from "@pi2web/pi-config";
import { checkedCwd } from "@pi2web/files";
import type { CwdChecker } from "./cwd.ts";
import { PluginLister } from "./plugin-list.ts";
import { setPackagesDisabled, UNTRUSTED_PROJECT } from "./plugin-toggle.ts";
import { checkPluginUpdates, type RunCommand } from "./plugin-updates.ts";

const Cwd = z.string().min(1).max(4096);
// A source as pi reads it (npm:, git, URL, path): never an option, a line break or a NUL.
const Source = z.string().trim().min(1).max(1_000).regex(/^[^-\p{Cc}][^\p{Cc}]*$/u, "Invalid package source");
const Scope = z.enum(["global", "project"]);
const CLI_TIMEOUT_MS = 10 * 60_000;

export interface PluginRouteOptions {
  /** The npm command of the update check; tests answer it. */
  runCommand?: RunCommand;
}

// eslint-disable-next-line no-control-regex -- ANSI escape sequences start with ESC
const ANSI = /\u001b\[[0-9;?]*[A-Za-z]/g;

/** pi's reason, short: its first error line, never all it wrote. */
function piReason(stderr: string, stdout: string, fallback: string): string {
  const lines = `${stderr}\n${stdout}`.replace(ANSI, "").split("\n").map((l) => l.trim()).filter(Boolean);
  const line = lines.find((l) => /^error\b|failed|not trusted|no matching/i.test(l)) ?? lines.find((l) => !/^(installing|removing|updating)\b/i.test(l));
  return (line ?? fallback).slice(0, 300);
}

export function pluginRoutes(app: App, ctx: ServerContext, cwdScope: CwdChecker, options: PluginRouteOptions = {}): void {
  const lister = new PluginLister(ctx);
  const cwdOf = async (value: string) => (await checkedCwd(cwdScope, value)) as string;
  // One change at a time: two npm installs into pi's package folder would race.
  let queue: Promise<unknown> = Promise.resolve();
  const serial = <T>(work: () => Promise<T>): Promise<T> => {
    const run = queue.then(work, work);
    queue = run.catch(() => undefined);
    return run;
  };

  app.get("/api/plugins", async (c) => {
    const cwd = await cwdOf(readQuery(c, z.object({ cwd: Cwd })).cwd);
    c.header("Cache-Control", "no-store");
    return c.json(await lister.list(cwd));
  });

  app.post("/api/plugins", async (c) => {
    const body = await readJson(
      c,
      z.object({
        action: z.enum(["install", "remove", "update", "enable", "disable"]),
        cwd: Cwd,
        source: Source.optional(),
        scope: Scope.default("global"),
        packages: z.array(z.object({ source: Source, scope: Scope.default("global") })).min(1).max(500).optional(),
      }),
    );
    const cwd = await cwdOf(body.cwd);
    const trusted = await lister.trusted(cwd);
    const target = { agentDir: ctx.config.piAgentDir, cwd, projectTrusted: trusted };

    if (body.packages) {
      if (body.action !== "enable" && body.action !== "disable") return c.json({ error: "packages is only supported by enable and disable" }, 400);
      const unique = [...new Map(body.packages.map((p) => [`${p.scope}\0${p.source}`, p])).values()];
      const results = await serial(() => setPackagesDisabled(target, unique, body.action === "disable", true));
      return c.json({ ...(await lister.list(cwd)), results });
    }

    if (body.scope === "project" && !trusted && body.action !== "update") return c.json({ error: UNTRUSTED_PROJECT }, 403);
    if (body.action !== "update" && !body.source) return c.json({ error: "source required" }, 400);
    const source = body.source as string;

    if (body.action === "enable" || body.action === "disable") {
      const [result] = await serial(() => setPackagesDisabled(target, [{ source, scope: body.scope }], body.action === "disable", false));
      if (result?.error) return c.json({ error: result.error }, result.error === "Package is not configured" ? 404 : 500);
      return c.json(await lister.list(cwd));
    }

    // Trust as pi has it saved, said explicitly: pi then runs no project code to ask.
    const approve = trusted ? "--approve" : "--no-approve";
    const local = body.scope === "project" ? ["-l"] : [];
    const args =
      body.action === "install" ? ["install", ...local, approve, source]
      : body.action === "remove" ? ["remove", ...local, approve, source]
      // `--extension`: a source named `self` or `pi` must never update pi itself.
      : body.source ? ["update", approve, "--extension", source]
      : ["update", "--extensions", approve];
    const run = await serial(async () => {
      try {
        return await ctx.processes.cli(args, { cwd, timeoutMs: CLI_TIMEOUT_MS, env: { FORCE_COLOR: "0", NO_COLOR: "1" } });
      } finally {
        await ctx.processes.close("control");
      }
    }).catch(() => undefined);
    if (!run) return c.json({ error: `pi could not ${body.action} the package` }, 500);
    if (run.code !== 0) return c.json({ error: piReason(run.stderr, run.stdout, `pi could not ${body.action} the package`) }, 500);
    return c.json(await lister.list(cwd));
  });

  app.post("/api/plugins/check", async (c) => {
    const body = await readJson(
      c,
      z.object({ cwd: Cwd, source: Source.optional(), scope: Scope.optional() }).refine((b) => (b.source === undefined) === (b.scope === undefined), "source and scope must be provided together"),
    );
    const cwd = await cwdOf(body.cwd);
    const { packages } = await lister.list(cwd);
    const selected = packages.filter((p) => !body.source || (p.source === body.source && p.scope === body.scope));
    if (body.source && selected.length === 0) return c.json({ error: "Configured package not found" }, 404);
    const trusted = await lister.trusted(cwd);
    const settings = mergeSettings(
      await readSettingsLenient(globalSettingsPath(ctx.config.piAgentDir)),
      trusted ? await readSettingsLenient(projectSettingsPath(cwd)) : {},
    );
    const npmCommand = Array.isArray(settings.npmCommand) && settings.npmCommand.length > 0 && settings.npmCommand.every((v) => typeof v === "string" && v !== "") ? (settings.npmCommand as string[]) : ["npm"];
    const offline = ["1", "true", "yes"].includes((process.env.PI_OFFLINE ?? "").toLowerCase());
    const updates = await checkPluginUpdates(selected, {
      cwd,
      npmCommand,
      offline,
      env: childEnv(process.env),
      ...(options.runCommand ? { runCommand: options.runCommand } : {}),
    });
    return c.json({ updates });
  });
}
