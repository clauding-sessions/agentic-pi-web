// The node contract: properties the editor shows, the execute context, waits, hosted forms, sub-workflows,
// the node type itself and credential types.
// Part of the plugin contract, frozen as apiVersion 1 (docs/specs/workflows/11-plugins.md): additions within
// apiVersion 1 are allowed, changes and removals need apiVersion 2. test/compat.ts fails the typecheck when it
// and Pi Web's own copy in packages/workflows/src/node-types.ts drift apart.

import type { HttpRequestOptions, NodeLogger } from "./node-helper-types.ts";
import type { TriggerImplementation, WebhookImplementation, WebhookResponse } from "./trigger-node-types.ts";
import type {
  BinaryRef,
  ConnectionType,
  CustomData,
  ExecutionMode,
  ExecutionStatus,
  Item,
  NodeError,
  NodeProgressEvent,
  PairedItem,
  ParameterValue,
  Params,
  Usage,
  WorkflowNode,
} from "./types.ts";

export const NODE_API_VERSION = 1;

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

export interface SubNodeHandle {
  node: Readonly<WorkflowNode>;
  /** Resolves a parameter of the sub-node; expressions see the root node's current item. */
  getParameter<T = unknown>(name: string, itemIndex: number, fallback?: T): T;
}

export interface ExecuteContext {
  readonly node: Readonly<WorkflowNode>;
  readonly workflow: { id: string; name: string; active: boolean; timezone: string };
  /** `dryRun`: a builder test run (10 §2); nodes with side effects only simulate their work. */
  readonly execution: { id: string; mode: ExecutionMode; resumeUrl?: string; resumeFormUrl?: string; customData: CustomData; dryRun?: true };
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
  /**
   * Respond to Webhook: answers the request that started this execution (07 §4). Returns false
   * when nothing waits for a response node or another one answered already.
   */
  sendWebhookResponse(response: WebhookResponse): boolean;
  /**
   * Wait (02 §1, 05 Wait): ends this run of the execution as `waiting`; the node runs again with
   * `getResumeData()` set when the time is reached or the resume webhook is called.
   */
  putExecutionToWait(request: WaitRequest): never;
  /** What resumed this node after a wait: `{ items }` from the resume webhook, `{ timeout: true }` … */
  getResumeData(): ResumeData | undefined;
  /** State the node keeps for the whole execution (Loop Over Items), saved across waits. */
  getNodeContext(): Record<string, unknown>;
  /** Output (first main output of the latest run) of every node that ran so far: Code's `$('Node')`. */
  getNodeOutputs(): Record<string, Item[]>;
  /** Lines for the NDV's console (Code: console.log / print), kept with the run. */
  addConsoleOutput(lines: string[]): void;
  /** Execute Workflow: runs another workflow in mode `integrated` (05, Execute Workflow). */
  executeWorkflow(input: SubWorkflowRequest): Promise<SubWorkflowResult>;
  helpers: {
    /** Stores bytes for an item's `binary` (01 §3); small files also inline. */
    prepareBinaryData(data: Buffer, fileName?: string, mimeType?: string): Promise<BinaryRef>;
    /** The bytes of `item.binary[property]` of an input item. */
    getBinaryDataBuffer(itemIndex: number, property: string, inputIndex?: number): Promise<Buffer>;
    returnJsonArray(data: unknown[]): Item[];
    constructExecutionMetaData(items: Item[], opts: { itemData: PairedItem | PairedItem[] }): Item[];
    /** HTTP with Pi Web's credential handling (OAuth2 refresh included); P7, additive in apiVersion 1. */
    httpRequest(options: HttpRequestOptions): Promise<unknown>;
  };
  logger: NodeLogger;
}

export interface WaitRequest {
  /** ISO time; missing = until the resume webhook is called. */
  waitTill?: string;
  /** The resume webhook (`/webhook-waiting/<execution>/<token>`, `$execution.resumeUrl`). */
  webhook?: { method: string; responseMode: "onReceived" | "lastNode" };
  /** A page the browser fills in at `/form-waiting/<execution>/<token>` (`$execution.resumeFormUrl`, P6). */
  form?: HostedFormPage;
  /** Execute Workflow: until this sub-workflow execution ends; it resumes the caller with its result. */
  subExecution?: string;
  reason: string;
}

/** One page of a hosted form (Form Trigger, Form node). */
export interface HostedFormPage {
  title: string;
  description?: string;
  buttonLabel: string;
  fields: HostedFormField[];
  /** Several submit buttons instead of one; the chosen value arrives as `__decision` (Approval node). */
  buttons?: { label: string; value: string }[];
}

export interface HostedFormField {
  label: string;
  /** The key in the item's JSON. */
  name: string;
  type: "text" | "textarea" | "number" | "email" | "password" | "date" | "dropdown" | "checkbox" | "file";
  required: boolean;
  placeholder?: string;
  /** Choices of a dropdown or a checkbox group. */
  options?: string[];
  multiple?: boolean;
  defaultValue?: string;
  /** File types a file field accepts, e.g. ".pdf,image/*". */
  accept?: string;
}

export interface ResumeData {
  /** The resume webhook's request as items. */
  items?: Item[];
  /** The time limit ran out (a webhook wait with `limitWaitTime`). */
  timeout?: boolean;
  /** The sub-workflow a `subExecution` wait waited for ended (Execute Workflow). */
  subExecution?: { executionId: string; status: string; error?: { message: string; code?: string } };
}

export interface SubWorkflowRequest {
  /** A saved workflow, or a workflow given as JSON (`source: parameter`). */
  workflowId?: string;
  workflow?: unknown;
  items: Item[];
  waitForCompletion: boolean;
}

export interface SubWorkflowResult {
  executionId: string;
  status?: ExecutionStatus;
  /** Output of the target's last executed node (n8n behaviour). */
  items?: Item[];
  error?: NodeError;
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
  /**
   * The node changes something outside the workflow (commands, files, git, notifications). In a
   * builder dry run (10 §2) it does not run: `dryRun()` simulates it, or its input passes through
   * marked `dryRun: true`.
   */
  sideEffects?: boolean;
  dryRun?(ctx: ExecuteContext): Promise<Item[][]>;
  trigger?: TriggerImplementation;
  webhook?: WebhookImplementation;
  /**
   * The node's output is data from outside: anyone who can send to it controls it (a received
   * mail, a chat message). Agents it reaches work read-only unless their node says otherwise, as
   * behind a webhook (W2). Webhook nodes count without it.
   */
  publicInput?: boolean;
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
  credentials: { name: string; required: boolean; displayOptions?: DisplayOptions }[];
  isTrigger: boolean;
  isWebhook: boolean;
  /** Its output is public data (a webhook, or `publicInput`). */
  publicInput: boolean;
  /** Simulated in a builder dry run (10 §2). */
  sideEffects: boolean;
}

/** A credential type of a plugin (11 §3). Fields with `typeOptions.password` are secrets. */
export interface CredentialTypeModule {
  apiVersion: 1;
  name: string;
  displayName: string;
  description?: string;
  icon?: string;
  documentationUrl?: string;
  properties: NodeProperty[];
  extends?: ("oauth2" | "headerAuth" | "basicAuth")[];
  /** Fixed endpoints: the user only enters client id and secret, then connects. */
  oauth2?: { authUrl: string; accessTokenUrl: string; scope: string; authQueryParameters?: string; grantType: "authorizationCode" | "clientCredentials" | "pkce" };
  /** Adds the credential to a request (headers, query …). OAuth2 types get the bearer token without it. */
  authenticate?(data: Record<string, unknown>, request: HttpRequestOptions): Promise<HttpRequestOptions> | HttpRequestOptions;
  /** A request that must succeed, or a function that checks the credential against the service. */
  test?: { request: HttpRequestOptions } | ((data: Record<string, unknown>, ctx: { httpRequest(options: HttpRequestOptions): Promise<unknown> }) => Promise<{ ok: boolean; message?: string }>);
}
