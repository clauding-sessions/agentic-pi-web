// What pi loads in a folder, asked of pi's own resolver in the control
// process's bridge (resources.resolve, skills.list; packages/bridge/src/resources.ts):
// Settings › Skills and Plugins list it, Settings › MCP and a subagent's start
// read the built-in extensions' switches from it (T14.5, T6.3/1, T6.4/1, T6.5/7).
import { TO_BRIDGE, type ResourcesAnswer, type ResourcesRequest, type SkillsAnswer } from "@pi2web/bridge";
import { z } from "zod";
import type { ProcessManager } from "./processes.ts";
import { ServiceError } from "./service-error.ts";

const CONNECT_WAIT_MS = 10_000;
/** The resolver reads files only; a package folder of many files takes a while. */
const RESOLVE_TIMEOUT_MS = 60_000;

const text = z.string().max(8_192);
const path = z.string().max(4_096);
const ResourcesSchema = z.object({
  resources: z.array(
    z.object({
      type: z.enum(["extensions", "skills", "prompts", "themes"]),
      path,
      enabled: z.boolean(),
      source: text,
      scope: z.enum(["user", "project", "temporary"]),
      origin: z.enum(["package", "top-level"]),
      baseDir: path.optional(),
    }),
  ),
  packages: z.array(z.object({ source: text, scope: z.enum(["user", "project"]), filtered: z.boolean(), installedPath: path.optional() })),
  missing: z.array(text),
});
const SkillsSchema = z.object({
  skills: z.array(
    z.object({
      name: text,
      description: z.string().max(65_536),
      filePath: path,
      baseDir: path,
      disableModelInvocation: z.boolean(),
      sourceInfo: z.object({ source: text.optional(), scope: text.optional() }),
    }),
  ),
  diagnostics: z.array(z.object({ type: z.enum(["warning", "error", "collision"]), message: text, path: path.optional(), collision: z.record(z.string(), z.string()).optional() })),
  missing: z.array(text),
});

async function ask<T>(processes: ProcessManager, method: string, request: ResourcesRequest, schema: z.ZodType<T>): Promise<T> {
  const { bridge } = await processes.control();
  if (!bridge || !(await bridge.waitConnected(CONNECT_WAIT_MS))) throw new ServiceError("unavailable", "pi's bridge is not connected.");
  return bridge.request(method, request, schema, RESOLVE_TIMEOUT_MS).catch(() => {
    throw new ServiceError("failed", "pi could not resolve the folder's resources.");
  });
}

/** Every resource pi loads in `cwd` (a project's only when `trusted`), each on or off, and the configured packages. */
export function piResources(processes: ProcessManager, request: ResourcesRequest): Promise<ResourcesAnswer> {
  return ask(processes, TO_BRIDGE.resourcesResolve, request, ResourcesSchema) as Promise<ResourcesAnswer>;
}

/** The skills pi loads in `cwd`, with pi's diagnostics. */
export function piSkills(processes: ProcessManager, request: ResourcesRequest): Promise<SkillsAnswer> {
  return ask(processes, TO_BRIDGE.skillsList, request, SkillsSchema) as Promise<SkillsAnswer>;
}
