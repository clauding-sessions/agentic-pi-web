// [agentic-fork] The node contract every node type implements, built-in and plugin alike
// (docs/specs/workflows/11-plugins.md §2, 02-engine.md §5). Plugins see only these types.

import type {
  ConnectionType,
  CustomData,
  ExecutionMode,
  Item,
  NodeError,
  NodeProgressEvent,
  PairedItem,
  ParameterValue,
  Params,
  Usage,
  WorkflowNode,
} from "./types";

export const NODE_API_VERSION = 1;

export type NodeGroup = "trigger" | "flow" | "transform" | "action" | "core" | "agent" | "subnode";

export interface PortSpec {
  type: ConnectionType;
  displayName?: string;
  maxConnections?: number;
  required?: boolean;
}

export type PropertyType =
  | "string"
  | "number"
  | "boolean"
  | "options"
  | "multiOptions"
  | "collection"
  | "fixedCollection"
  | "json"
  | "code"
  | "dateTime"
  | "color"
  | "resourceLocator"
  | "filter"
  | "assignmentCollection"
  | "notice"
  | "credentialsSelect";

export interface OptionValue {
  name: string;
  value: string | number | boolean;
  description?: string;
}

export interface DisplayOptions {
  show?: Record<string, ParameterValue[]>;
  hide?: Record<string, ParameterValue[]>;
}

export interface NodeProperty {
  name: string;
  displayName: string;
  type: PropertyType;
  default: ParameterValue;
  description?: string;
  placeholder?: string;
  hint?: string;
  required?: boolean;
  noDataExpression?: boolean;
  options?: (OptionValue | NodeProperty)[];
  typeOptions?: {
    rows?: number;
    password?: boolean;
    minValue?: number;
    maxValue?: number;
    numberPrecision?: number;
    loadOptionsMethod?: string;
    loadOptionsDependsOn?: string[];
    multipleValues?: boolean;
    editor?: "json" | "javaScript" | "python" | "sql" | "markdown";
  };
  displayOptions?: DisplayOptions;
}

export interface SubNodeHandle {
  node: Readonly<WorkflowNode>;
  /** Resolves a parameter of the sub-node; expressions see the root node's current item. */
  getParameter<T = unknown>(name: string, itemIndex: number, fallback?: T): T;
}

export interface NodeLogger {
  debug(message: string, meta?: object): void;
  info(message: string, meta?: object): void;
  warn(message: string, meta?: object): void;
  error(message: string, meta?: object): void;
}

export interface ExecuteContext {
  readonly node: Readonly<WorkflowNode>;
  readonly workflow: { id: string; name: string; active: boolean; timezone: string };
  readonly execution: { id: string; mode: ExecutionMode; resumeUrl?: string; customData: CustomData };
  readonly runIndex: number;
  readonly signal: AbortSignal;
  getInputData(inputIndex?: number): Item[];
  /** Number of main inputs the node received data on this run (null = not connected or empty). */
  getInputCount(): number;
  getNodeParameter<T = unknown>(name: string, itemIndex: number, fallback?: T): T;
  /** Evaluates an expression ("=…") against an item, like a parameter value. */
  evaluateExpression(expression: string, itemIndex: number): unknown;
  /** Throws `cwd_not_allowed` unless Pi Web may work in this folder (lib/file-access.ts). */
  assertCwdAllowed(cwd: string): Promise<void>;
  getCredentials<T = Record<string, unknown>>(name: string): Promise<T>;
  getSubNodes(type: ConnectionType): SubNodeHandle[];
  getStaticData(scope: "global" | "node"): Record<string, unknown>;
  sendProgress(event: NodeProgressEvent): void;
  addCost(usage: { costUsd: number; tokens: Usage }): void;
  reportItemError(itemIndex: number, error: NodeError): void;
  addHint(message: string, type?: "info" | "warning"): void;
  helpers: {
    returnJsonArray(data: unknown[]): Item[];
    constructExecutionMetaData(items: Item[], opts: { itemData: PairedItem | PairedItem[] }): Item[];
  };
  logger: NodeLogger;
}

export interface TriggerContext {
  readonly node: Readonly<WorkflowNode>;
  readonly workflow: { id: string; name: string; active: boolean; timezone: string };
  getNodeParameter<T = unknown>(name: string, fallback?: T): T;
  emit(items: Item[]): void;
  logger: NodeLogger;
}

export interface TriggerImplementation {
  activate?(ctx: TriggerContext): Promise<{ deactivate(): Promise<void> }>;
  /** "Execute workflow" in the editor: the items the trigger starts the run with. */
  manualTrigger?(ctx: TriggerContext): Promise<Item[]>;
}

export interface NodeType {
  apiVersion: 1;
  /** Without namespace, e.g. "if"; the registry prefixes it ("core.if"). */
  name: string;
  displayName: string;
  description: string;
  icon: string;
  group: NodeGroup[];
  aliases?: string[];
  versions: number[];
  defaultVersion: number;
  inputs: PortSpec[] | ((params: Params) => PortSpec[]);
  outputs: PortSpec[] | ((params: Params) => PortSpec[]);
  /** Labels of main outputs, in order (e.g. ["true", "false"]). */
  outputNames?: string[] | ((params: Params) => string[]);
  properties: NodeProperty[];
  credentials?: { name: string; required: boolean; displayOptions?: DisplayOptions }[];
  execute?(ctx: ExecuteContext): Promise<Item[][]>;
  trigger?: TriggerImplementation;
  migrate?(params: Params, fromVersion: number): Params;
}

/** The node type as the client sees it: no functions. */
export interface NodeTypeDescription {
  type: string;
  namespace: string;
  source: "builtin" | "plugin";
  displayName: string;
  description: string;
  icon: string;
  group: NodeGroup[];
  aliases: string[];
  versions: number[];
  defaultVersion: number;
  /** Ports for the default parameters; dynamic ports are re-resolved per node on the client via `dynamicPorts`. */
  inputs: PortSpec[];
  outputs: PortSpec[];
  outputNames: string[];
  dynamicPorts: boolean;
  properties: NodeProperty[];
  credentials: { name: string; required: boolean }[];
  isTrigger: boolean;
}
