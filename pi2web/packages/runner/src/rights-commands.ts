// `pi2web-runner sandbox` and `approvals` (T12.3/2, T12.3/4): the device's
// rights, set here on the remote PC and never by the orchestrator (PLAN §7.4).
// The sandbox switch and the approvals apply from a session's next start and
// at once; the sandbox's grant list and its choice for tools outside it reach
// the running sessions through the service (`settings`, a fresh setup).
import { resolve } from "node:path";
import { MAX_SANDBOX_FOLDERS } from "@pi2web/bridge";
import { allowedFolder } from "./folders.ts";
import { askRunner } from "./local.ts";
import { readSettings, updateSettings, type RunnerSettings } from "./settings.ts";
import { UsageError } from "./usage-error.ts";

type Say = (text: string) => void;

const onOff = (value: string | undefined, command: string): boolean | undefined => {
  if (value === undefined) return undefined;
  if (value !== "on" && value !== "off") throw new UsageError(`${command} takes on or off.`);
  return value === "on";
};

async function save(dir: string, change: (settings: RunnerSettings) => RunnerSettings): Promise<RunnerSettings> {
  const next = updateSettings(dir, change);
  await askRunner(dir, "settings").catch(() => undefined);
  return next;
}

/** `approvals [on | off]`: whether risky tool calls are asked about in the orchestrator's page. */
export async function approvalsCommand(dir: string, args: readonly string[], say: Say): Promise<void> {
  if (args.length > 1) throw new UsageError("approvals takes on or off.");
  const on = onOff(args[0], "approvals");
  const settings = on === undefined ? readSettings(dir) : await save(dir, (s) => ({ ...s, approvals: on }));
  say(`Tool approvals are ${settings.approvals ? "on: risky tool calls are asked about." : "off: tool calls run unasked, as the orchestrator's rules allow."}`);
}

/** `sandbox [on | off]`, `sandbox folders [add <path> [--write] | remove <path>]`, `sandbox outside-tools [ask | allow]`. */
export async function sandboxCommand(dir: string, args: readonly string[], say: Say): Promise<void> {
  const [action, ...rest] = args;
  if (action === "folders") return sandboxFolders(dir, rest, say);
  if (action === "outside-tools") return outsideTools(dir, rest, say);
  if (rest.length > 0) throw new UsageError("sandbox takes on, off, folders or outside-tools.");
  const on = onOff(action, "sandbox");
  const settings = on === undefined ? readSettings(dir) : await save(dir, (s) => ({ ...s, sandbox: on }));
  say(`The sandbox is ${settings.sandbox ? "on: every session runs in it" : "off: sessions run with this user's rights"}${on === undefined ? "." : ", from each session's next start."}`);
}

async function sandboxFolders(dir: string, args: readonly string[], say: Say): Promise<void> {
  const [action, path, ...flags] = args;
  if (action === "add" || action === "remove") {
    if (!path) throw new UsageError(`sandbox folders ${action} takes a folder or file.`);
    const write = flags.length === 1 && flags[0] === "--write";
    if (flags.length > (action === "add" && write ? 1 : 0)) throw new UsageError("sandbox folders add takes a path and, to allow writing, --write.");
    let real: string | undefined;
    try {
      real = allowedFolder(path);
    } catch {
      if (action === "add") throw new UsageError(`${path} does not exist.`);
    }
    // A path that is gone is removed as written.
    const named = new Set([resolve(path), ...(real ? [real] : [])]);
    await save(dir, (s) => {
      const others = (s.sandboxFolders ?? []).filter((folder) => !named.has(folder.path));
      if (action === "add" && others.length >= MAX_SANDBOX_FOLDERS) throw new UsageError(`At most ${MAX_SANDBOX_FOLDERS} paths can be granted.`);
      return { ...s, sandboxFolders: action === "add" && real ? [...others, { path: real, access: write ? "write" : "read" }] : others };
    });
  } else if (action !== undefined) throw new UsageError("sandbox folders takes add or remove.");
  const folders = readSettings(dir).sandboxFolders ?? [];
  say(folders.length ? folders.map((folder) => `${folder.access === "write" ? "write" : "read "}  ${folder.path}`).join("\n") : "The sandbox grants nothing besides each session's project.");
}

async function outsideTools(dir: string, args: readonly string[], say: Say): Promise<void> {
  const [choice, ...extra] = args;
  if ((choice !== undefined && choice !== "ask" && choice !== "allow") || extra.length > 0) throw new UsageError("sandbox outside-tools takes ask or allow.");
  const settings = choice === undefined ? readSettings(dir) : await save(dir, (s) => ({ ...s, outsideTools: choice }));
  say(settings.outsideTools === "allow" ? "Tools outside the sandbox (other extensions', MCP) run unasked." : "Tools outside the sandbox (other extensions', MCP) are asked about first.");
}
