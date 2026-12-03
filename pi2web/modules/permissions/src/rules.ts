// Tool permissions (T7.4, PLAN §8 E34): rules that allow, ask about or deny a
// tool call, by tool name and, for the shell and pi's file tools, by a command
// or path pattern. The strictest matching rule wins (deny, then ask, then
// allow); a call no rule matches gets the default. Ask and deny patterns match
// generously, allow patterns strictly (shell.ts), so a mistake in a rule errs
// towards asking. A guard against the model's mistakes and injected
// instructions, not a sandbox.
import { realpathSync } from "node:fs";
import { basename, dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { looseMatch, looseSegments, strictMatch, strictSegments, wordMatcher } from "./shell.ts";

export const ACTIONS = ["allow", "ask", "deny"] as const;
export type PermissionAction = (typeof ACTIONS)[number];

/** Tools whose calls carry a shell command. */
export const COMMAND_TOOLS: readonly string[] = ["bash"];
/** pi's file tools and the input field that names their path (`.` when left out). */
export const PATH_TOOLS: readonly string[] = ["read", "write", "edit", "ls", "grep", "find"];
const SEARCH_TOOLS = new Set(["ls", "grep", "find"]);

const ToolName = z.string().trim().min(1).max(128).regex(/^[\w*?.:-]+$/, "A tool name is letters, digits, _ - . : and * ? as wildcards.");

export const RuleSchema = z
  .object({ tool: ToolName, pattern: z.string().trim().max(2_000).optional(), action: z.enum(ACTIONS) })
  .refine((rule) => !rule.pattern || COMMAND_TOOLS.includes(rule.tool) || PATH_TOOLS.includes(rule.tool), {
    message: "Only bash and pi's file tools (read, write, edit, ls, grep, find) take a pattern.",
  });
export type PermissionRule = z.infer<typeof RuleSchema>;

export const SettingsSchema = z.object({
  version: z.literal(1),
  enabled: z.boolean(),
  defaultAction: z.enum(["allow", "ask"]),
  rules: z.array(RuleSchema).max(500),
});
export type PermissionSettings = z.infer<typeof SettingsSchema>;

/** On from the start: commands that destroy work are asked about. */
export const DEFAULT_SETTINGS: PermissionSettings = {
  version: 1,
  enabled: true,
  defaultAction: "allow",
  rules: [
    { tool: "bash", pattern: "rm -*r*", action: "ask" },
    { tool: "bash", pattern: "rm -*R*", action: "ask" },
    { tool: "bash", pattern: "sudo", action: "ask" },
    { tool: "bash", pattern: "git push --force*", action: "ask" },
    { tool: "bash", pattern: "git push -f", action: "ask" },
    { tool: "bash", pattern: "git reset --hard", action: "ask" },
    { tool: "bash", pattern: "git clean -*f*", action: "ask" },
  ],
};

/** What a call is judged by: its tool, and for the shell and file tools its command or path. */
export interface ToolCall {
  toolName: string;
  subject?: string;
}

export interface Decision {
  action: PermissionAction;
  /** The rule that decided; none for the default. */
  rule?: PermissionRule;
}

const nameMatches = (pattern: string, name: string): boolean => wordMatcher(pattern).test(name);

/** The decision for one call in a session folder. */
export function decide(settings: PermissionSettings, call: ToolCall, cwd: string, home: string): Decision {
  if (!settings.enabled) return { action: "allow" };
  const rules = settings.rules.filter((rule) => nameMatches(rule.tool, call.toolName));
  const generous = (rule: PermissionRule) => !rule.pattern || matches(rule.pattern, call, cwd, home, false);
  const deny = rules.find((rule) => rule.action === "deny" && generous(rule));
  if (deny) return { action: "deny", rule: deny };
  const ask = rules.find((rule) => rule.action === "ask" && generous(rule));
  if (ask) return { action: "ask", rule: ask };
  const allows = rules.filter((rule) => rule.action === "allow");
  if (allowed(allows, call, cwd, home)) return { action: "allow", rule: allows[0] };
  return { action: settings.defaultAction };
}

function allowed(rules: readonly PermissionRule[], call: ToolCall, cwd: string, home: string): boolean {
  if (rules.some((rule) => !rule.pattern)) return true;
  if (rules.length === 0 || call.subject === undefined) return false;
  if (COMMAND_TOOLS.includes(call.toolName)) {
    // Every simple command of the line needs a rule of its own.
    const segments = strictSegments(call.subject);
    const patterns = rules.map((rule) => commandPattern(rule.pattern ?? ""));
    return segments !== undefined && segments.length > 0 && segments.every((segment) => patterns.some((pattern) => strictMatch(pattern, segment)));
  }
  return rules.some((rule) => matches(rule.pattern ?? "", call, cwd, home, true));
}

const commandPattern = (pattern: string): RegExp[] => (strictSegments(pattern)?.[0] ?? pattern.split(/\s+/).filter(Boolean)).map(wordMatcher);

function matches(pattern: string, call: ToolCall, cwd: string, home: string, strict: boolean): boolean {
  if (call.subject === undefined) return !strict;
  if (COMMAND_TOOLS.includes(call.toolName)) {
    const words = commandPattern(pattern);
    return looseSegments(call.subject).some((segment) => looseMatch(words, segment));
  }
  return pathMatches(pattern, call, cwd, home, strict);
}

const UNICODE_SPACES = /[\u00A0\u2000-\u200A\u202F\u205F\u3000]/g;
const expandHome = (path: string, home: string): string => (path === "~" ? home : path.startsWith("~/") ? join(home, path.slice(2)) : path);

/** A file tool's path as pi reads it (pi's `resolveToCwd`): odd spaces, a leading `@`, `~` and `file://`. */
function piPath(input: string, cwd: string, home: string): string {
  let path = input.replace(UNICODE_SPACES, " ");
  if (path.startsWith("@")) path = path.slice(1);
  path = expandHome(path, home);
  if (path.startsWith("file://")) {
    try {
      path = fileURLToPath(path);
    } catch {
      // pi refuses it too.
    }
  }
  return resolve(cwd, path);
}

/** The path through its links: the nearest part that exists, resolved, with the rest after it. */
function realPath(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    const parent = dirname(path);
    return parent === path ? path : join(realPath(parent), basename(path));
  }
}

/**
 * A path pattern names the path and everything under it. Without a `/` it is a
 * name, matched against every part of the path (`.env`, `*.pem`); with one it
 * is a path, absolute, from `~/` or from the session folder, where `*` stays
 * within one part and `**` spans several. A deny or ask rule checks the path
 * as written and through its links, and also catches a search tool's run over a
 * folder above the pattern's place; an allow rule needs both forms to match.
 */
function pathMatches(pattern: string, call: ToolCall, cwd: string, home: string, strict: boolean): boolean {
  const written = piPath(call.subject || ".", cwd, home);
  const forms = [written, realPath(written)];
  const test = (path: string) => {
    if (!pattern.includes("/")) return path.split(sep).some((part) => nameMatches(pattern, part));
    const absolute = resolve(cwd, expandHome(pattern, home));
    const glob = pathGlob(absolute);
    if (ancestors(path).some((candidate) => glob.test(candidate))) return true;
    // A search from a folder above the pattern's fixed part reaches it.
    if (strict || !SEARCH_TOOLS.has(call.toolName)) return false;
    const fixed = absolute.split(/[*?]/)[0] ?? "";
    const root = fixed.endsWith(sep) ? fixed.slice(0, -1) : dirname(fixed);
    return root === path || root.startsWith(path === sep ? sep : path + sep);
  };
  return strict ? forms.every(test) : forms.some(test);
}

function ancestors(path: string): string[] {
  const out = [path];
  for (let dir = dirname(path); dir !== out[out.length - 1]; dir = dirname(dir)) out.push(dir);
  return out;
}

function pathGlob(pattern: string): RegExp {
  let body = "";
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i] ?? "";
    if (c === "*" && pattern[i + 1] === "*") {
      body += "[\\s\\S]*";
      i++;
    } else if (c === "*") body += "[^/]*";
    else if (c === "?") body += "[^/]";
    else body += c.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${body}$`);
}

/** The subject of a call: the command of the shell, the path of a file tool. Anything else has none. */
export function subjectOf(toolName: string, input: { command?: string; path?: string }): string | undefined {
  if (COMMAND_TOOLS.includes(toolName)) return input.command ?? "";
  if (PATH_TOOLS.includes(toolName)) return input.path ?? ".";
  return undefined;
}
