// What a child's lists name, found in its folder through pi's own resolver
// in the control process (T14.6, T7.3/5): the built-in extensions the
// settings leave on, the files of the extensions an `extensions:` list names
// and the texts of the skills a `skills:` list names. The skill text's shape
// follows Pi Web's lib/subagent-skills.ts (MIT, Copyright (c) 2026 agegr):
// names are looked up only among the skills pi discovered, never used as paths.
import { readFile } from "node:fs/promises";
import { builtinSwitches, TrustStore } from "@pi2web/pi-config";
import { piResources, piSkills, type Logger, type ProcessManager } from "@pi2web/server";
import { namedExtensions } from "@pi2web/shared/extension-names";
import type { SubagentBuiltins, SubagentResolver } from "@pi2web/shared/subagent";
import { parseFrontmatter } from "./profiles.ts";

/** A skill file larger than this is named, not inlined. */
const MAX_SKILL_BYTES = 256 * 1024;

export interface ResolverDeps {
  processes: ProcessManager;
  agentDir: string;
  home: string;
  log: Logger;
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

async function skillText(name: string, skill: { filePath: string; baseDir: string } | undefined): Promise<string> {
  if (!skill) return `Skill ${JSON.stringify(name)} not found in pi's skill discovery.`;
  try {
    const raw = await readFile(skill.filePath);
    if (raw.byteLength > MAX_SKILL_BYTES) return `Skill ${JSON.stringify(name)} at ${skill.filePath} is larger than ${MAX_SKILL_BYTES / 1024} KB and was not inlined.`;
    const { rest } = parseFrontmatter(raw.toString("utf8"));
    return `## Skill: ${name}\nLocation: ${skill.filePath}\nBase directory for relative references: ${skill.baseDir}\n\n${rest.trim()}`;
  } catch (error) {
    return `Skill ${JSON.stringify(name)} unreadable at ${skill.filePath}: ${message(error)}`;
  }
}

/** The resolver for a child in `cwd`; a project's resources count only in a trusted folder. */
export function subagentResolver(deps: ResolverDeps, cwd: string): SubagentResolver {
  let trust: Promise<boolean> | undefined;
  const trusted = () => (trust ??= new TrustStore(deps.agentDir).status(cwd, deps.home).then((s) => s.trusted, () => false));
  return {
    // Without pi's answer none of the built-ins loads (fail closed).
    async builtins(): Promise<SubagentBuiltins> {
      const resolve = async (dir: string, own: boolean) => (await piResources(deps.processes, { cwd: dir, trusted: own })).resources;
      const switches = await builtinSwitches(deps.agentDir, cwd, await trusted(), resolve).catch((error: unknown) => {
        deps.log.warn(`pi's resolver did not answer; the subagent starts without built-in MCP, tool search and Code mode: ${message(error)}`);
        return undefined;
      });
      return { mcp: switches?.mcp.enabled ?? false, toolSearch: switches?.["tool-search"].enabled ?? false, codemode: switches?.codemode.enabled ?? false };
    },
    async extensionPaths(names) {
      const { resources } = await piResources(deps.processes, { cwd, trusted: await trusted() });
      const extensions = resources
        .filter((r) => r.type === "extensions" && r.enabled && !r.path.startsWith("builtin:"))
        .map((r) => ({ path: r.path, sourceInfo: { source: r.source, origin: r.origin } }));
      return namedExtensions(extensions, names).map((extension) => extension.path);
    },
    async skillsText(names) {
      const { skills } = await piSkills(deps.processes, { cwd, trusted: await trusted() });
      const texts = await Promise.all(names.map((name) => skillText(name, skills.find((skill) => skill.name === name))));
      return texts.join("\n\n");
    },
  };
}
