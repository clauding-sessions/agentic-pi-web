// [agentic-fork] NodeTypeRegistry: built-in and plugin node types behind one registration
// function (11-plugins.md §4). Built-ins are registered exactly like plugins will be.

import type { NodeProperty, NodeType, NodeTypeDescription, PortSpec } from "./node-types";
import { NODE_API_VERSION } from "./node-types";
import type { Params, WorkflowNode } from "./types";
import { CONNECTION_TYPES } from "./types";

export const RESERVED_NAMESPACES = new Set(["core", "pi"]);
const NAMESPACE_PATTERN = /^[a-z][a-z0-9-]{1,31}$/;
const NAME_PATTERN = /^[a-zA-Z][a-zA-Z0-9_]{0,63}$/;

export interface RegisteredNodeType {
  type: string;
  namespace: string;
  source: "builtin" | "plugin";
  definition: NodeType;
}

export interface RegistryError {
  source: string;
  message: string;
}

export class NodeTypeRegistryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NodeTypeRegistryError";
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function checkPorts(ports: unknown, label: string): void {
  if (typeof ports === "function") return;
  if (!Array.isArray(ports)) throw new NodeTypeRegistryError(`${label} must be an array or a function`);
  for (const port of ports) {
    if (!isRecord(port) || !CONNECTION_TYPES.includes(port.type as never)) {
      throw new NodeTypeRegistryError(`${label} has an invalid port`);
    }
  }
}

function checkProperties(properties: unknown, path: string): void {
  if (!Array.isArray(properties)) throw new NodeTypeRegistryError(`${path} must be an array`);
  const names = new Set<string>();
  for (const property of properties) {
    if (!isRecord(property) || typeof property.name !== "string" || typeof property.type !== "string" || typeof property.displayName !== "string") {
      throw new NodeTypeRegistryError(`${path} has an invalid property`);
    }
    if (names.has(property.name) && !property.displayOptions) {
      throw new NodeTypeRegistryError(`${path} declares "${property.name}" twice`);
    }
    names.add(property.name);
    if ((property.type === "collection" || property.type === "fixedCollection") && Array.isArray(property.options)) {
      checkProperties(property.options.filter((option) => isRecord(option) && "type" in option), `${path}.${property.name}`);
    }
  }
}

/** Validates a node module's shape; throws a NodeTypeRegistryError naming what is wrong. */
export function validateNodeTypeModule(definition: unknown): asserts definition is NodeType {
  if (!isRecord(definition)) throw new NodeTypeRegistryError("node module must export an object");
  if (definition.apiVersion !== NODE_API_VERSION) {
    throw new NodeTypeRegistryError(`unsupported_api_version: ${String(definition.apiVersion)}`);
  }
  if (typeof definition.name !== "string" || !NAME_PATTERN.test(definition.name)) {
    throw new NodeTypeRegistryError(`invalid node name: ${String(definition.name)}`);
  }
  for (const key of ["displayName", "description", "icon"] as const) {
    if (typeof definition[key] !== "string") throw new NodeTypeRegistryError(`${definition.name}: ${key} must be a string`);
  }
  if (!Array.isArray(definition.group)) throw new NodeTypeRegistryError(`${definition.name}: group must be an array`);
  if (!Array.isArray(definition.versions) || definition.versions.length === 0
    || !definition.versions.every((version) => Number.isInteger(version) && (version as number) > 0)) {
    throw new NodeTypeRegistryError(`${definition.name}: versions must list positive integers`);
  }
  if (!definition.versions.includes(definition.defaultVersion)) {
    throw new NodeTypeRegistryError(`${definition.name}: defaultVersion must be one of versions`);
  }
  checkPorts(definition.inputs, `${definition.name}.inputs`);
  checkPorts(definition.outputs, `${definition.name}.outputs`);
  checkProperties(definition.properties, `${definition.name}.properties`);
  const isTrigger = (definition.group as unknown[]).includes("trigger");
  const isSubnode = (definition.group as unknown[]).includes("subnode");
  if (!isTrigger && !isSubnode && typeof definition.execute !== "function" && definition.name !== "stickyNote") {
    throw new NodeTypeRegistryError(`${definition.name}: execute() is required`);
  }
}

export class NodeTypeRegistry {
  private readonly types = new Map<string, RegisteredNodeType>();
  private readonly namespaces = new Map<string, string>();
  readonly errors: RegistryError[] = [];

  register(definition: unknown, options: { namespace: string; source: "builtin" | "plugin"; owner?: string }): RegisteredNodeType {
    validateNodeTypeModule(definition);
    const { namespace, source } = options;
    if (!NAMESPACE_PATTERN.test(namespace)) throw new NodeTypeRegistryError(`invalid namespace: ${namespace}`);
    if (source === "plugin" && RESERVED_NAMESPACES.has(namespace)) {
      throw new NodeTypeRegistryError(`namespace "${namespace}" is reserved`);
    }
    const owner = options.owner ?? (source === "builtin" ? "builtin" : namespace);
    const existingOwner = this.namespaces.get(namespace);
    if (existingOwner !== undefined && existingOwner !== owner) {
      throw new NodeTypeRegistryError(`namespace "${namespace}" is already used by ${existingOwner}`);
    }
    const type = `${namespace}.${definition.name}`;
    if (this.types.has(type)) throw new NodeTypeRegistryError(`node type "${type}" is already registered`);
    this.namespaces.set(namespace, owner);
    const registered: RegisteredNodeType = { type, namespace, source, definition };
    this.types.set(type, registered);
    return registered;
  }

  /** Registers, recording a failure instead of throwing (a broken plugin disables only its own types). */
  tryRegister(definition: unknown, options: { namespace: string; source: "builtin" | "plugin"; owner?: string }): RegisteredNodeType | null {
    try {
      return this.register(definition, options);
    } catch (error) {
      this.errors.push({ source: options.owner ?? options.namespace, message: error instanceof Error ? error.message : String(error) });
      return null;
    }
  }

  /** Who registered a namespace (a plugin's package name, or "builtin"). */
  namespaceOwner(namespace: string): string | undefined {
    return this.namespaces.get(namespace);
  }

  get(type: string): RegisteredNodeType | undefined {
    return this.types.get(type);
  }

  has(type: string): boolean {
    return this.types.has(type);
  }

  list(): RegisteredNodeType[] {
    return [...this.types.values()];
  }

  describe(): NodeTypeDescription[] {
    return this.list().map(describeNodeType);
  }
}

export function defaultParameters(properties: readonly NodeProperty[]): Params {
  const params: Params = {};
  for (const property of properties) {
    if (property.type === "notice") continue;
    if (!(property.name in params)) params[property.name] = structuredClone(property.default);
  }
  return params;
}

export function resolvePorts(definition: NodeType, params: Params, direction: "inputs" | "outputs"): PortSpec[] {
  const ports = definition[direction];
  if (typeof ports !== "function") return ports;
  try {
    return ports({ ...defaultParameters(definition.properties), ...params });
  } catch {
    return [];
  }
}

export function resolveOutputNames(definition: NodeType, params: Params): string[] {
  const names = definition.outputNames;
  if (names === undefined) return [];
  if (typeof names !== "function") return names;
  try {
    return names({ ...defaultParameters(definition.properties), ...params });
  } catch {
    return [];
  }
}

/** Ports of a concrete node, including the extra "Error" output of continueErrorOutput (02 §7). */
export function nodePorts(definition: NodeType, node: Pick<WorkflowNode, "parameters" | "onError">): { inputs: PortSpec[]; outputs: PortSpec[] } {
  const inputs = resolvePorts(definition, node.parameters, "inputs");
  const outputs = resolvePorts(definition, node.parameters, "outputs");
  if (node.onError === "continueErrorOutput" && outputs.some((port) => port.type === "main")) {
    return { inputs, outputs: [...outputs, { type: "main", displayName: "Error" }] };
  }
  return { inputs, outputs };
}

export function describeNodeType(registered: RegisteredNodeType): NodeTypeDescription {
  const { definition } = registered;
  const defaults = defaultParameters(definition.properties);
  return {
    type: registered.type,
    namespace: registered.namespace,
    source: registered.source,
    displayName: definition.displayName,
    description: definition.description,
    icon: definition.icon,
    group: [...definition.group],
    aliases: [...(definition.aliases ?? [])],
    versions: [...definition.versions],
    defaultVersion: definition.defaultVersion,
    inputs: resolvePorts(definition, defaults, "inputs"),
    outputs: resolvePorts(definition, defaults, "outputs"),
    outputNames: resolveOutputNames(definition, defaults),
    dynamicPorts: typeof definition.inputs === "function" || typeof definition.outputs === "function",
    properties: structuredClone(definition.properties),
    credentials: (definition.credentials ?? []).map(({ name, required, displayOptions }) => ({ name, required, ...(displayOptions ? { displayOptions: structuredClone(displayOptions) } : {}) })),
    isTrigger: definition.group.includes("trigger"),
    isWebhook: Boolean(definition.webhook),
    sideEffects: Boolean(definition.sideEffects || definition.dryRun),
  };
}

export function isTriggerType(registered: RegisteredNodeType | undefined): boolean {
  return Boolean(registered?.definition.group.includes("trigger"));
}

export function isSubnodeType(registered: RegisteredNodeType | undefined): boolean {
  return Boolean(registered?.definition.group.includes("subnode"));
}
