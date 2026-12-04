// Loading a workflow plugin package (11-plugins.md §1, §4): the `pi.workflow` manifest,
// its node and credential modules, isolated failures. A plugin with any broken module registers
// nothing (its errors are reported); the others load. plugins/discover.ts finds the packages.

import { existsSync, readFileSync, statSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { RESERVED_NAMESPACES, validateCredentialModule, validateNodeTypeModule, type NodeTypeRegistry } from "../registry.ts";
import type { CredentialTypeModule, NodeType } from "../node-types.ts";

export const SUPPORTED_PLUGIN_API_VERSIONS: readonly number[] = [1];
const NAMESPACE_PATTERN = /^[a-z][a-z0-9-]{1,31}$/;

export interface LoadedPlugin {
  name: string;
  version: string;
  dir: string;
  namespace?: string;
  nodeTypes: string[];
  credentialTypes: string[];
  errors: string[];
  /** Set by service.syncPlugins(): shipped with Pi2Web, or a package of Settings › Plugins. */
  origin?: "bundled" | "package";
  source?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A module path of the manifest, inside the package (no escaping with ../ or absolute paths). */
function modulePath(dir: string, entry: unknown): string {
  if (typeof entry !== "string" || !entry.trim()) throw new Error("a module path is empty");
  const file = resolve(dir, entry);
  const inside = relative(dir, file);
  if (isAbsolute(entry) || inside.startsWith("..")) throw new Error(`${entry} lies outside the package`);
  if (!existsSync(file)) throw new Error(`${entry} does not exist`);
  return file;
}

async function importDefault(file: string): Promise<unknown> {
  // The mtime busts the module cache after an update (hot reload, 11 §4).
  const url = `${pathToFileURL(file).href}?v=${statSync(file).mtimeMs}`;
  const loaded = await import(/* webpackIgnore: true */ /* turbopackIgnore: true */ url) as { default?: unknown };
  return loaded.default;
}

export async function loadWorkflowPlugin(dir: string, registry: NodeTypeRegistry): Promise<LoadedPlugin> {
  const result: LoadedPlugin = { name: dir, version: "0.0.0", dir, nodeTypes: [], credentialTypes: [], errors: [] };
  let manifest: Record<string, unknown>;
  try {
    const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as Record<string, unknown>;
    if (typeof pkg.name === "string") result.name = pkg.name;
    if (typeof pkg.version === "string") result.version = pkg.version;
    const workflow = isRecord(pkg.pi) ? pkg.pi.workflow : undefined;
    if (!isRecord(workflow)) throw new Error("package.json has no pi.workflow manifest");
    manifest = workflow;
  } catch (error) {
    result.errors.push(error instanceof Error ? error.message : String(error));
    return result;
  }
  if (!SUPPORTED_PLUGIN_API_VERSIONS.includes(manifest.apiVersion as number)) {
    result.errors.push(`unsupported_api_version: ${String(manifest.apiVersion)} (supported: ${SUPPORTED_PLUGIN_API_VERSIONS.join(", ")})`);
    return result;
  }
  const namespace = manifest.namespace;
  if (typeof namespace !== "string" || !NAMESPACE_PATTERN.test(namespace)) {
    result.errors.push(`invalid namespace: ${String(namespace)}`);
    return result;
  }
  result.namespace = namespace;
  if (RESERVED_NAMESPACES.has(namespace)) {
    result.errors.push(`namespace "${namespace}" is reserved`);
    return result;
  }
  const owner = registry.namespaceOwner(namespace);
  if (owner !== undefined && owner !== result.name) {
    result.errors.push(`namespace "${namespace}" is already used by ${owner}`);
    return result;
  }
  const nodes: NodeType[] = [];
  const names = new Set<string>();
  for (const entry of Array.isArray(manifest.nodes) ? manifest.nodes : []) {
    try {
      const definition = await importDefault(modulePath(dir, entry));
      validateNodeTypeModule(definition);
      if (names.has(definition.name)) throw new Error(`node type "${namespace}.${definition.name}" is defined twice`);
      if (registry.has(`${namespace}.${definition.name}`)) throw new Error(`node type "${namespace}.${definition.name}" is already registered`);
      names.add(definition.name);
      nodes.push(definition);
    } catch (error) {
      result.errors.push(`${String(entry)}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  const credentials: CredentialTypeModule[] = [];
  for (const entry of Array.isArray(manifest.credentials) ? manifest.credentials : []) {
    try {
      const definition = await importDefault(modulePath(dir, entry));
      validateCredentialModule(definition);
      if (credentials.some((known) => known.name === definition.name) || registry.credentialType(`${namespace}.${definition.name}`)) {
        throw new Error(`credential type "${namespace}.${definition.name}" is defined twice`);
      }
      credentials.push(definition);
    } catch (error) {
      result.errors.push(`${String(entry)}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  // One broken module disables the whole plugin: its workflows show placeholders, nothing half-loads.
  if (result.errors.length) return result;
  for (const definition of credentials) {
    try {
      result.credentialTypes.push(registry.registerCredentialType(definition, { namespace, owner: result.name }).name);
    } catch (error) {
      result.errors.push(error instanceof Error ? error.message : String(error));
    }
  }
  for (const definition of nodes) {
    const registered = registry.tryRegister(definition, { namespace, source: "plugin", owner: result.name });
    if (registered) result.nodeTypes.push(registered.type);
  }
  return result;
}
