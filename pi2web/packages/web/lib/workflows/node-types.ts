// Types only: the node descriptions the editor reads. The plugin API around them
// (execution context, helpers) lives with the engine in the workflows module (T9.1).

import type { ConnectionType, ParameterValue } from "./types";

export type NodeGroup = "trigger" | "flow" | "transform" | "action" | "core" | "agent" | "subnode" | "human";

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
  credentials: { name: string; required: boolean; displayOptions?: DisplayOptions }[];
  isTrigger: boolean;
  isWebhook: boolean;
  /** Its output is public data (a webhook, or `publicInput`). */
  publicInput: boolean;
  /** Simulated in a builder dry run (10 §2). */
  sideEffects: boolean;
}
