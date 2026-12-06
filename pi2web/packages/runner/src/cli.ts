#!/usr/bin/env node
// pi2web-runner: pair this PC with one Pi2Web orchestrator and run its
// sessions here (PLAN §7). Everything that limits the orchestrator (allowed
// folders, sandbox and its grants, approvals, pause, unpair) is set here, on
// the remote PC.
import { readFileSync, realpathSync, statSync } from "node:fs";
import { hostname } from "node:os";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { checkPi } from "@pi2web/pi-rpc";
import { PairingError, RunnerIdentity, pairRunner } from "@pi2web/remote-tls";
import { allowedFolder } from "./folders.ts";
import { LocalControl, askRunner } from "./local.ts";
import { Runner } from "./runner.ts";
import { approvalsCommand, sandboxCommand } from "./rights-commands.ts";
import { renderService } from "./service.ts";
import { readSettings, runnerDir, updateSettings } from "./settings.ts";
import { WireGuardSetupError, wireguardPublicKey, wireguardSetup } from "./wireguard.ts";
import { findInstallation } from "./install.ts";
import { heldProtected, protectedFolders } from "./protected.ts";
import { UsageError } from "./usage-error.ts";

const USAGE = `Usage: pi2web-runner <command>

  pair --folder <dir> [--folder <dir>…] [--name <name>] [--no-sandbox] [--no-approvals]
                 Pair with the orchestrator that made the invitation (Settings › Remote).
                 The invitation comes on stdin (pasted, or piped), never as an argument.
                 Sessions may start only in the given folders. The sandbox and tool
                 approvals stay on unless turned off here.
  start          Run the service (in the foreground; see \`service\`).
  status         The connection and the sessions running here.
  pause          Disconnect now and stay away until \`resume\`. Sessions keep running.
  resume         Connect again.
  unpair         Stop every session and forget the orchestrator.
  folders [add <dir> | remove <dir>]
                 The allowed folders.
  service <systemd|launchd>
                 Print a service definition for this machine.
  sandbox [on | off]
                 Whether every session runs in the sandbox (from its next start).
  sandbox folders [add <path> [--write] | remove <path>]
                 What the sandbox grants besides the project: read, or with --write writable.
  sandbox outside-tools [ask | allow]
                 Whether tools outside the sandbox (other extensions', MCP) are asked about.
  approvals [on | off]
                 Whether risky tool calls are asked about in the orchestrator's page.
  maintenance [on | off]
                 Remote maintenance: whether the orchestrator may run pi install,
                 update and remove and the update scripts here (off until turned on).
  version        This runner's version.
  wireguard key  This PC's WireGuard public key (the private key is made here and stays).
  wireguard setup <line>
                 Write this PC's wg-quick file from the setup line in Settings › Remote.

The runner's folder: $P2W_RUNNER_DIR, else ${runnerDir()}`;

export const VERSION = (JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string }).version;


/** One or more lines to stdout. */
function say(text: string): void {
  process.stdout.write(`${text}\n`);
}

/** pi's environment: the runner's own, without its variables (and Pi Web's). */
export function piEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(env).filter(([key]) => !key.startsWith("P2W_") && !key.startsWith("PI_WEB_")));
}

/**
 * The runner runs as the user who installs it. As root, the orchestrator's
 * sessions, tools and maintenance orders would run as root (the scripts the
 * runner runs skip their own root check), so `pair` and `start` refuse it
 * unless the user opts in, as in a container.
 */
export function rootProblem(env: NodeJS.ProcessEnv, uid: number | undefined = process.getuid?.()): string | undefined {
  if (uid !== 0 || env.P2W_RUNNER_ALLOW_ROOT === "1") return undefined;
  return "Run the runner as the user it runs for, not as root (in a container: P2W_RUNNER_ALLOW_ROOT=1).";
}

function folderArg(path: string): string {
  let real: string;
  try {
    real = allowedFolder(path);
  } catch {
    throw new UsageError(`${path} does not exist.`);
  }
  if (!statSync(real).isDirectory()) throw new UsageError(`${path} is not a folder.`);
  return real;
}

/**
 * The invitation from stdin: its first line. As an argument it would stand in
 * the process list while pairing runs, for anyone on the PC to take first.
 */
export async function readInvitation(input: NodeJS.ReadableStream & { isTTY?: boolean }, prompt: (text: string) => void): Promise<string> {
  if (input.isTTY) prompt("Invitation (from Settings › Remote): ");
  let text = "";
  for await (const chunk of input) {
    text += typeof chunk === "string" ? chunk : (chunk as Buffer).toString("utf8");
    if (text.includes("\n") || text.length > 4096) break;
  }
  const line = text.split("\n", 1)[0]?.trim() ?? "";
  if (!line) throw new UsageError("Pass the invitation on stdin, e.g. printf '%s\\n' '<invitation>' | pi2web-runner pair --folder <dir>.");
  return line;
}

/** Warns about allowed folders that hold the runner's or pi's secrets: the file tree leaves those out. */
function warnProtected(dir: string, folders: readonly string[]): void {
  const held = heldProtected(folders, protectedFolders({ dir, env: process.env, installHome: findInstallation()?.home }).map((p) => realOrSame(p)));
  if (held.length === 0) return;
  console.warn(`Note: an allowed folder holds ${held.join(", ")}. Sessions run in it; the orchestrator's file tree leaves these folders out, and the sandbox hides them. Prefer project folders over your home.`);
}

function realOrSame(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

async function pair(dir: string, args: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: { folder: { type: "string", multiple: true }, name: { type: "string" }, "no-sandbox": { type: "boolean" }, "no-approvals": { type: "boolean" } },
  });
  if (positionals.length > 0) throw new UsageError("pair reads the invitation from stdin, not from an argument (the process list would show it).");
  const folders = (values.folder ?? []).map(folderArg);
  if (folders.length === 0) throw new UsageError("Name at least one folder sessions may start in: --folder <dir>.");
  warnProtected(dir, folders);
  const invitation = await readInvitation(process.stdin, (text) => process.stderr.write(text));
  const identity = new RunnerIdentity(dir);
  const pairing = await pairRunner(identity, {
    invitation,
    name: (values.name ?? hostname()).slice(0, 64) || "remote PC",
    software: VERSION,
    onVerification: (code) => say(`Verification code: ${code.slice(0, 4)} ${code.slice(4)}\nCompare it with the code in Settings › Remote and confirm it there.`),
  });
  updateSettings(dir, (s) => ({ ...s, folders, sandbox: !values["no-sandbox"], approvals: !values["no-approvals"], paused: false }));
  say(`Paired as ${pairing.name}. Sandbox ${values["no-sandbox"] ? "off" : "on"}, tool approvals ${values["no-approvals"] ? "off" : "on"}.`);
  // A service already running waits for a pairing; this wakes it.
  await askRunner(dir, "resume").catch(() => undefined);
}

async function start(dir: string): Promise<void> {
  const check = await checkPi(process.env);
  if (!check.ok) console.warn(`${check.message} Sessions cannot start until pi is installed.`);
  const control = new LocalControl(dir);
  const runner = new Runner({
    dir,
    software: VERSION,
    piPath: check.ok ? check.path : undefined,
    piVersion: check.ok ? check.version : null,
    findPi: async () => {
      const found = await checkPi(process.env);
      return found.ok ? { path: found.path, version: found.version } : { path: undefined, version: null };
    },
    install: findInstallation(),
    service: Boolean(process.env.P2W_RUNNER_SERVICE),
    exit: (code) => void control.close().finally(() => process.exit(code)),
    env: piEnv(process.env),
    log: { info: say, warn: (m) => console.warn(m) },
  });
  await control.listen(async (cmd) => {
    if (cmd === "status") return runner.localStatus();
    if (cmd === "pause") return runner.pause();
    if (cmd === "resume") return runner.resume();
    if (cmd === "settings") return runner.settingsChanged();
    return runner.unpair();
  });
  runner.start();
  say(runner.identity.pairing ? `pi2web-runner ${VERSION}: connecting to ${runner.identity.pairing.addresses.map((a) => `${a.host}:${a.port}`).join(", ")}` : "pi2web-runner: not paired yet; waiting for `pi2web-runner pair`.");
  const stop = () => void runner.close().then(() => control.close()).then(() => process.exit(0));
  process.once("SIGTERM", stop);
  process.once("SIGINT", stop);
}

function wireguard(dir: string, args: string[]): void {
  const [action, line, ...extra] = args;
  if (action === "key" && line === undefined) {
    const { publicKey, created } = wireguardPublicKey(dir);
    say(`${publicKey}\n${created ? "A new WireGuard key was made on this PC. " : ""}Enter this public key in Settings › Remote › WireGuard; the private key stays here.`);
    return;
  }
  if (action !== "setup" || !line || extra.length > 0) throw new UsageError("wireguard takes key, or setup with one line.");
  const result = wireguardSetup(dir, line);
  say(`Wrote ${result.file} (this PC is ${result.address} in the tunnel).\nStart the tunnel with the system's WireGuard:\n  sudo wg-quick up ${result.file}`);
  say(result.paired ? "The runner reaches the orchestrator through the tunnel from its next connection." : "Then pair over the tunnel with an invitation from Settings › Remote.");
}

function printStatus(status: unknown): void {
  const s = status as ReturnType<Runner["localStatus"]>;
  say(`Connection: ${s.connection}${s.problem ? ` (${s.problem})` : ""}`);
  if (s.orchestrator) say(`Orchestrator: ${s.orchestrator.addresses.join(", ")} as ${s.orchestrator.name} (${s.orchestrator.deviceId})`);
  say(`Folders: ${s.folders.join(", ") || "none"}\nSandbox: ${s.sandbox ? "on" : "off"}, tool approvals: ${s.approvals ? "on" : "off"}, remote maintenance: ${s.maintenance ? "on" : "off"}`);
  say(s.sessions.length ? s.sessions.map((x) => `  ${x.sessionId}  ${x.state}  ${x.cwd}`).join("\n") : "No sessions.");
}

async function main(argv: string[]): Promise<void> {
  const [command, ...rest] = argv;
  const dir = runnerDir();
  const asRoot = command === "pair" || command === "start" ? rootProblem(process.env) : undefined;
  if (asRoot) throw new Error(asRoot);
  switch (command) {
    case "pair":
      return pair(dir, rest);
    case "start":
      return start(dir);
    case "status": {
      const status = await askRunner(dir, "status");
      if (status !== undefined) return printStatus(status);
      const pairing = new RunnerIdentity(dir).pairing;
      const settings = readSettings(dir);
      say(`The runner service is not running.\nPaired: ${pairing ? `${pairing.name} with ${pairing.addresses.map((a) => `${a.host}:${a.port}`).join(", ")}` : "no"}`);
      say(`Folders: ${settings.folders.join(", ") || "none"}${settings.paused ? "\nPaused." : ""}`);
      return;
    }
    case "pause":
    case "resume":
      if ((await askRunner(dir, command)) === undefined) updateSettings(dir, (s) => ({ ...s, paused: command === "pause" }));
      say(command === "pause" ? "Paused: disconnected, and no reconnect until `pi2web-runner resume`." : "Resumed.");
      return;
    case "unpair": {
      const answer = await askRunner(dir, "unpair");
      const was = answer === undefined ? new RunnerIdentity(dir).unpair() : answer === true;
      say(was ? "Unpaired: the orchestrator's key and this device's certificate are gone." : "This runner was not paired.");
      return;
    }
    case "folders": {
      const [action, path] = rest;
      if (action === "add" || action === "remove") {
        if (!path) throw new UsageError(`folders ${action} takes a folder.`);
        const folder = action === "add" ? folderArg(path) : allowedFolder(path);
        if (action === "add") warnProtected(dir, [folder]);
        updateSettings(dir, (s) => ({ ...s, folders: action === "add" ? [...new Set([...s.folders, folder])] : s.folders.filter((f) => f !== folder) }));
        await askRunner(dir, "settings").catch(() => undefined);
      } else if (action !== undefined) throw new UsageError("folders takes add or remove.");
      say(readSettings(dir).folders.join("\n") || "No folders are allowed.");
      return;
    }
    case "service": {
      const [kind] = rest;
      if (kind !== "systemd" && kind !== "launchd") throw new UsageError("service takes systemd or launchd.");
      // An installed copy runs through its launcher, which starts a staged update on trial.
      const install = findInstallation();
      const command = install ? [install.launcher] : [process.execPath, fileURLToPath(import.meta.url)];
      process.stdout.write(renderService(kind, { command, dir, path: process.env.PATH ?? "/usr/bin:/bin" }));
      return;
    }
    case "wireguard":
      return wireguard(dir, rest);
    case "version":
      return say(VERSION);
    case "sandbox":
      return sandboxCommand(dir, rest, say);
    case "approvals":
      return approvalsCommand(dir, rest, say);
    case "maintenance": {
      const [state, ...extra] = rest;
      if ((state !== undefined && state !== "on" && state !== "off") || extra.length > 0) throw new UsageError("maintenance takes on or off.");
      if (state) {
        updateSettings(dir, (s) => ({ ...s, maintenance: state === "on" }));
        await askRunner(dir, "settings").catch(() => undefined);
      }
      const on = readSettings(dir).maintenance;
      say(`Remote maintenance is ${on ? "on: the orchestrator may install, update and remove pi packages and run update scripts here, as this user." : "off: the orchestrator may only list pi's packages."}`);
      return;
    }
    default:
      if (command !== undefined && command !== "help" && command !== "--help") throw new UsageError(`Unknown command ${command}.`);
      say(USAGE);
  }
}

/** Run as a command (also through npm's bin link), not imported by a test. */
function invokedDirectly(): boolean {
  try {
    return process.argv[1] !== undefined && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (invokedDirectly()) {
  main(process.argv.slice(2)).catch((error: unknown) => {
    if (error instanceof UsageError) console.error(`${error.message}\n\n${USAGE}`);
    else if (error instanceof PairingError || error instanceof WireGuardSetupError || error instanceof Error) console.error(error.message);
    else console.error("pi2web-runner failed.");
    process.exitCode = 1;
  });
}

export { main };
