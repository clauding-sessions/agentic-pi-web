// Control methods of protocol 1.4 (T12.7, PLAN §7.8): keeping pi and the
// runner up to date on the remote PC. `maintenance.pi` runs one of pi's
// package commands (`list`, `install`, `remove`, `update` of packages, never
// pi itself); `maintenance.run` runs an update script that the orchestrator
// sends over a transfer channel, with its fixed version and SHA-256. Both act
// only while the PC's "remote maintenance" switch is on (Q2), except `list`,
// which only reads. There is no free shell: the runner builds every command.
import { z } from "zod";
import { SoftwareSchema, TokenIdSchema } from "./common.ts";
import { LIMITS } from "./limits.ts";

export const PI_PACKAGE_COMMANDS = ["list", "install", "remove", "update"] as const;
export type PiPackageCommand = (typeof PI_PACKAGE_COMMANDS)[number];

/**
 * A package source as pi reads it: `npm:…`, git (`git:…`, `https://…`,
 * `ssh://…`, `git@host:…`) or an absolute path on the remote PC. Never an
 * option, a relative path (it would depend on the runner's folder), a line
 * break or a NUL.
 */
export const PackageSourceSchema = z
  .string()
  .min(1)
  .max(LIMITS.packageSourceChars)
  .regex(/^[^-\p{Cc}\s][^\p{Cc}]*$/u, "package source")
  .refine((source) => /^(npm:|git:|https:\/\/|ssh:\/\/|git@|\/)/.test(source), "npm, git or absolute source");

export const MAINTENANCE_SCRIPTS = ["update-runner", "update-pi"] as const;
export type MaintenanceScript = (typeof MAINTENANCE_SCRIPTS)[number];

export const Sha256Schema = z.string().regex(/^[0-9a-f]{64}$/);

/** What a command or script printed, its tail when longer than the limit. */
const Output = {
  exitCode: z.number().int().min(-1).max(255),
  output: z.string().max(LIMITS.maintenanceOutputChars),
  truncated: z.boolean(),
};

export const MAINTENANCE_METHODS = {
  "maintenance.pi": {
    since: 4,
    params: z
      .strictObject({ command: z.enum(PI_PACKAGE_COMMANDS), source: PackageSourceSchema.optional() })
      .refine((p) => (p.command === "install" || p.command === "remove" ? p.source !== undefined : p.command === "update" || p.source === undefined), "source"),
    result: z.strictObject(Output),
  },
  /**
   * The script comes over the transfer channel `transferId`; the runner keeps
   * it only if its size and SHA-256 match these. `restart`: the runner staged
   * a new version of itself and starts again as soon as this answer is out.
   */
  "maintenance.run": {
    since: 4,
    params: z.strictObject({
      script: z.enum(MAINTENANCE_SCRIPTS),
      version: SoftwareSchema,
      sha256: Sha256Schema,
      size: z.number().int().positive().max(LIMITS.scriptBytes),
      transferId: TokenIdSchema,
    }),
    result: z.strictObject({ ...Output, restart: z.boolean() }),
  },
} as const;

/** 1.4: how the runner is installed, in its status. */
export const RunnerInstallSchema = z.strictObject({
  /** Runs from a copy that install-runner.sh made (it can stage a new version of itself). */
  installed: z.boolean(),
  /** Runs under systemd or launchd, which start it again after an update. */
  service: z.boolean(),
  /** The version whose first start failed; the runner went back to this one. */
  failedUpdate: SoftwareSchema.nullable(),
});
export type RunnerInstall = z.infer<typeof RunnerInstallSchema>;

/** A short reason the runner gives with `not_allowed` while remote maintenance is off. */
export const MAINTENANCE_OFF =
  "Remote maintenance is off on this PC (pi2web-runner maintenance on). Run the command or script there.";
