// How the Plugins panel names a resource pi's resolver found: a skill by its
// folder, an extension's index file by its folder, any other file without
// its extension; its path shown relative to the package or settings folder.
import { basename, dirname, extname, relative, sep } from "node:path";
import type { PluginResourceInfo, PluginResourceKind } from "../models/plugin-types.ts";

export const RESOURCE_TYPES = ["extensions", "skills", "prompts", "themes"] as const;
export type ResourceType = (typeof RESOURCE_TYPES)[number];

const KIND: Record<ResourceType, PluginResourceKind> = { extensions: "extension", skills: "skill", prompts: "prompt", themes: "theme" };
const posix = (p: string) => p.split(sep).join("/");

/** The name the panel shows: a skill's folder, an index file's folder, a file without its extension. */
export function resourceName(path: string, kind: PluginResourceKind): string {
  const file = basename(path);
  const ext = extname(file);
  if (kind === "skill" && file.toLowerCase() === "skill.md") return basename(dirname(path));
  if (kind === "extension" && /^index\.(ts|js)$/.test(file)) return basename(dirname(path));
  return ext ? file.slice(0, -ext.length) : file;
}

export function resourceInfo(path: string, type: ResourceType, baseDir: string): PluginResourceInfo {
  const kind = KIND[type];
  const rel = relative(baseDir, path);
  return { kind, name: resourceName(path, kind), path, relativePath: rel && !rel.startsWith("..") ? posix(rel) : path };
}
