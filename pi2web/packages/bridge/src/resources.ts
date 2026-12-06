// What pi loads for a folder, as pi's own resolver finds it (T14.5, T6.3/1,
// T6.4/1, T6.5/7): `DefaultPackageManager.resolve()` on the folder's settings,
// a project's only when pi trusts it, and `loadSkills()` on the skill paths it
// names, with pi's diagnostics. A package that is not installed is skipped and
// named, never installed here (pi installs a missing npm or git package when a
// session starts). No extension
// code runs: the resolver and the skill loader read files only.
import { existsSync, statSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
import { BridgeError } from "./channel.ts";
import { importPiSdk } from "./pi-sdk.ts";
import type { ResolvedResourceView, ResourcesAnswer, ResourcesRequest, SkillsAnswer } from "./settings-protocol.ts";

/** pi's built-in extensions; their switches in the `extensions` settings resolve like any other. */
const BUILTINS = ["codemode", "tool-search", "mcp"];
const TYPES = ["extensions", "skills", "prompts", "themes"] as const;

interface PathMetadata {
  source: string;
  scope: "user" | "project" | "temporary";
  origin: "package" | "top-level";
  baseDir?: string;
}
interface Resolved {
  path: string;
  enabled: boolean;
  metadata: PathMetadata;
}
interface Diagnostic {
  type: "warning" | "error" | "collision";
  message: string;
  path?: string;
  collision?: { resourceType: string; name: string; winnerPath: string; loserPath: string; winnerSource?: string; loserSource?: string };
}
interface Skill {
  name: string;
  description: string;
  filePath: string;
  baseDir: string;
  disableModelInvocation: boolean;
  sourceInfo?: { source?: string; scope?: string };
}

export interface ResourcesSdk {
  VERSION: string;
  getAgentDir(): string;
  SettingsManager: { create(cwd: string, agentDir: string, options: { projectTrusted: boolean }): unknown };
  DefaultPackageManager: new (options: { cwd: string; agentDir: string; settingsManager: unknown; commandOutput: "capture"; builtinExtensions: string[] }) => {
    resolve(onMissing: (source: string) => Promise<"skip">): Promise<Record<(typeof TYPES)[number], Resolved[]>>;
    listConfiguredPackages(): { source: string; scope: "user" | "project"; filtered: boolean; installedPath?: string }[];
  };
  loadSkills(options: { cwd: string; agentDir: string; skillPaths: string[]; includeDefaults: false }): { skills: Skill[]; diagnostics: Diagnostic[] };
}

type Load = () => Promise<ResourcesSdk>;
const loadSdk: Load = () => importPiSdk<ResourcesSdk>();

function request(params: unknown): ResourcesRequest {
  const { cwd, trusted } = (params ?? {}) as Partial<Record<keyof ResourcesRequest, unknown>>;
  if (typeof cwd !== "string" || !isAbsolute(cwd) || typeof trusted !== "boolean") throw new BridgeError("bad_request", "Invalid resources request.");
  return { cwd, trusted };
}

async function resolveIn(sdk: ResourcesSdk, { cwd, trusted }: ResourcesRequest) {
  const agentDir = sdk.getAgentDir();
  // Settings and resources of an untrusted project are not read, as in a session pi starts there.
  const settingsManager = sdk.SettingsManager.create(cwd, agentDir, { projectTrusted: trusted });
  const manager = new sdk.DefaultPackageManager({ cwd, agentDir, settingsManager, commandOutput: "capture", builtinExtensions: BUILTINS });
  const resolved = await manager.resolve(async () => "skip");
  const packages = manager.listConfiguredPackages();
  return { agentDir, resolved, packages, missing: [...new Set(packages.filter((p) => !p.installedPath).map((p) => p.source))] };
}

const view = (type: ResolvedResourceView["type"], r: Resolved): ResolvedResourceView => ({
  type,
  path: r.path,
  enabled: r.enabled,
  source: r.metadata.source,
  scope: r.metadata.scope,
  origin: r.metadata.origin,
  ...(r.metadata.baseDir ? { baseDir: r.metadata.baseDir } : {}),
});

/** Every resource pi's resolver finds for the folder, each on or off, and the configured packages. */
export async function resolveResources(params: unknown, load: Load = loadSdk): Promise<ResourcesAnswer> {
  const req = request(params);
  const { resolved, packages, missing } = await resolveIn(await load(), req);
  return {
    resources: TYPES.flatMap((type) => resolved[type].map((r) => view(type, r))),
    packages: packages.map((p) => ({ source: p.source, scope: p.scope, filtered: p.filtered, ...(p.installedPath ? { installedPath: p.installedPath } : {}) })),
    missing,
  };
}

/** A package's or an auto-discovered skill folder holds SKILL.md: that file is the skill (pi's resource loader does the same). */
function skillPath(resource: Resolved): string {
  if (resource.metadata.source !== "auto" && resource.metadata.origin !== "package") return resource.path;
  try {
    if (!statSync(resource.path).isDirectory()) return resource.path;
  } catch {
    return resource.path;
  }
  const file = join(resource.path, "SKILL.md");
  return existsSync(file) ? file : resource.path;
}

const within = (dir: string, path: string) => {
  const rel = relative(dir, path);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
};

/** The skills pi loads in the folder, where each comes from, and pi's diagnostics; a package not installed is named. */
export async function listSkills(params: unknown, load: Load = loadSdk): Promise<SkillsAnswer> {
  const req = request(params);
  const sdk = await load();
  const { agentDir, resolved, missing } = await resolveIn(sdk, req);
  const enabled = resolved.skills.filter((r) => r.enabled);
  const paths = [...new Set(enabled.map(skillPath))];
  const { skills, diagnostics } = sdk.loadSkills({ cwd: req.cwd, agentDir, skillPaths: paths, includeDefaults: false });
  const origin = (file: string) => {
    const path = resolve(file);
    return resolved.skills.find((r) => resolve(r.path) === path || skillPath(r) === path) ?? resolved.skills.find((r) => within(resolve(r.path), path));
  };
  return {
    skills: skills.map((skill) => {
      const metadata = origin(skill.filePath)?.metadata;
      const source = metadata?.source ?? skill.sourceInfo?.source;
      const scope = metadata?.scope ?? skill.sourceInfo?.scope;
      return {
        name: skill.name,
        description: skill.description,
        filePath: skill.filePath,
        baseDir: skill.baseDir,
        disableModelInvocation: skill.disableModelInvocation,
        sourceInfo: { ...(source ? { source } : {}), ...(scope ? { scope } : {}) },
      };
    }),
    diagnostics: diagnostics.map((d) => ({
      type: d.type,
      message: d.message,
      ...(d.path ? { path: d.path } : {}),
      ...(d.collision ? { collision: d.collision } : {}),
    })),
    missing,
  };
}
