// [agentic-fork] Which workflow plugin packages load (11 §4, P7):
// 1. the bundled connectors in <app>/workflow-plugins/* (HTTP Request, E-Mail, GitHub, Telegram;
//    PI_WEB_WORKFLOW_BUNDLED_PLUGINS=0 leaves them out, or names another folder);
// 2. the global Pi packages of Settings › Plugins that have a `pi.workflow` manifest and are not
//    switched off there. Project packages do not load: the registry is one for every workflow,
//    and a project's code would then run for all of them.

import { existsSync, readdirSync, readFileSync, statSync } from "fs";
import { dirname, join } from "path";

export interface DiscoveredPlugin {
  dir: string;
  origin: "bundled" | "package";
  /** The package source in Pi's settings (origin "package"). */
  source?: string;
}

export function hasWorkflowManifest(dir: string): boolean {
  try {
    const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as { pi?: { workflow?: unknown } };
    return Boolean(pkg.pi && typeof pkg.pi === "object" && pkg.pi.workflow && typeof pkg.pi.workflow === "object");
  } catch {
    return false;
  }
}

/** Whether an installed package (its folder or a file in it) has a workflow manifest. */
export function isWorkflowPackage(installedPath: string): boolean {
  try {
    return hasWorkflowManifest(statSync(installedPath).isDirectory() ? installedPath : dirname(installedPath));
  } catch {
    return false;
  }
}

export function bundledPluginsDir(environment: NodeJS.ProcessEnv = process.env): string | undefined {
  const setting = environment.PI_WEB_WORKFLOW_BUNDLED_PLUGINS;
  if (setting === "0") return undefined;
  return setting && setting !== "1" ? setting : join(process.cwd(), "workflow-plugins");
}

export function bundledPlugins(environment: NodeJS.ProcessEnv = process.env): DiscoveredPlugin[] {
  const root = bundledPluginsDir(environment);
  if (!root || !existsSync(root)) return [];
  return readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => join(root, entry.name))
    .filter(hasWorkflowManifest)
    .sort()
    .map((dir) => ({ dir, origin: "bundled" as const }));
}

function isDisabledEntry(entry: unknown): boolean {
  if (!entry || typeof entry !== "object") return false;
  const record = entry as Record<string, unknown>;
  return ["extensions", "skills", "prompts", "themes"].every((key) => Array.isArray(record[key]) && (record[key] as unknown[]).length === 0);
}

/** Global Pi packages with a workflow manifest (Settings › Plugins), the switched-off ones left out. */
export async function packagePlugins(agentDir: string): Promise<DiscoveredPlugin[]> {
  const { DefaultPackageManager, SettingsManager } = await import("@earendil-works/pi-coding-agent");
  const settingsManager = SettingsManager.create(agentDir, agentDir, { projectTrusted: false });
  const disabled = new Set(
    (settingsManager.getGlobalSettings().packages ?? [])
      .filter(isDisabledEntry)
      .map((entry) => (typeof entry === "string" ? entry : (entry as { source: string }).source)),
  );
  const manager = new DefaultPackageManager({ cwd: agentDir, agentDir, settingsManager });
  const found: DiscoveredPlugin[] = [];
  for (const pkg of manager.listConfiguredPackages()) {
    if (pkg.scope !== "user" || !pkg.installedPath || disabled.has(pkg.source)) continue;
    let dir = pkg.installedPath;
    try {
      if (!statSync(dir).isDirectory()) dir = dirname(dir);
    } catch {
      continue;
    }
    if (hasWorkflowManifest(dir)) found.push({ dir, origin: "package", source: pkg.source });
  }
  return found;
}

export async function discoverWorkflowPlugins(agentDir: string): Promise<DiscoveredPlugin[]> {
  let packages: DiscoveredPlugin[] = [];
  try {
    packages = await packagePlugins(agentDir);
  } catch (error) {
    console.error("[pi-web:workflow] could not list the plugin packages:", error instanceof Error ? error.message : error);
  }
  return [...bundledPlugins(), ...packages];
}
