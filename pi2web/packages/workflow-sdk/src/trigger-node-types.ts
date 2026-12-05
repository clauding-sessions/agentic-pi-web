// Triggers and webhooks: what a trigger node starts with and how a webhook answers.
// Part of the plugin contract, frozen as apiVersion 1 (docs/specs/workflows/11-plugins.md): additions within
// apiVersion 1 are allowed, changes and removals need apiVersion 2. test/compat.ts fails the typecheck when it
// and Pi Web's own copy in packages/workflows/src/trigger-node-types.ts drift apart.

import type { HttpRequestOptions, NodeLogger } from "./node-helper-types.ts";
import type { CustomData, Item, Params, WorkflowNode, WorkflowSettings } from "./types.ts";

export interface WebhookResponse {
  status: number;
  headers?: Record<string, string>;
  /** A JSON value, a string (sent as is) or nothing. */
  body?: unknown;
}

/** What a trigger keeps between activations (`trigger_state`, 07 §1.3). */
export interface TriggerState {
  lastFiredAt?: string;
  nextDueAt?: string;
  cursor?: unknown;
  lastError?: string;
}

export interface EmitOptions {
  customData?: CustomData;
  /** Used within the last 24 h → no new execution (idempotency). */
  dedupeKey?: string;
}

export interface TriggerContext {
  readonly node: Readonly<WorkflowNode>;
  readonly workflow: { id: string; name: string; active: boolean; timezone: string };
  /** The workflow's settings (missed runs, concurrency, …). */
  readonly settings: Readonly<WorkflowSettings>;
  getNodeParameter<T = unknown>(name: string, fallback?: T): T;
  /** Starts an execution in mode `trigger`; resolves its id, or undefined when deduplicated or skipped. */
  emit(items: Item[], options?: EmitOptions): Promise<string | undefined>;
  getState(): TriggerState;
  setState(patch: Partial<TriggerState>): void;
  getStaticData(): Record<string, unknown>;
  /** One scheduler timer for every time trigger: `callback` runs at `at` (or at once when late). */
  schedule(at: Date, callback: () => void): void;
  /** True while an execution of this workflow runs (skipIfRunning). */
  isWorkflowRunning(): boolean;
  /** Pi Web's file allow-list for folders a trigger watches or polls. */
  assertPathAllowed(path: string): Promise<void>;
  /** Values of a credential the node declared (P7, additive in apiVersion 1). */
  getCredentials<T = Record<string, unknown>>(name: string): Promise<T>;
  /** Aborted when the trigger is deactivated: for long polls (P7, additive). */
  readonly signal: AbortSignal;
  helpers: {
    /** HTTP with the node's credentials applied (P7, additive). */
    httpRequest(options: HttpRequestOptions): Promise<unknown>;
  };
  logger: NodeLogger;
}

export interface TriggerHandle {
  deactivate(): Promise<void> | void;
  /** Shown in the activation state (e.g. the next schedule). */
  nextRunAt?(): string | undefined;
}

export interface TriggerImplementation {
  activate?(ctx: TriggerContext): Promise<TriggerHandle>;
  /** "Execute workflow" in the editor: the items the trigger starts the run with. */
  manualTrigger?(ctx: Pick<TriggerContext, "node" | "workflow" | "getNodeParameter" | "logger">): Promise<Item[]>;
  /** Only starts runs from the editor (no activation): pi.manualTrigger. */
  manualOnly?: boolean;
  /** Started by the engine, not by activation: Error Trigger, Execute Workflow Trigger. */
  invokedOnly?: boolean;
}

export interface WebhookRequestData {
  method: string;
  path: string;
  params: Record<string, string>;
  query: Record<string, string | string[]>;
  headers: Record<string, string>;
  rawBody: Buffer;
  ip: string;
  webhookUrl: string;
  executionMode: "production" | "test";
}

export interface WebhookContext {
  readonly node: Readonly<WorkflowNode>;
  readonly workflow: { id: string; name: string };
  getNodeParameter<T = unknown>(name: string, fallback?: T): T;
  getCredentials(name: string): Promise<Record<string, unknown>>;
}

export type WebhookResponseMode = "onReceived" | "lastNode" | "responseNode";

export interface WebhookOutcome {
  /** Answer now without starting an execution (failed auth, bots, …). */
  reject?: WebhookResponse;
  items?: Item[];
  /** Header names the item must not keep in clear (e.g. the HMAC signature). */
  maskHeaders?: string[];
  dedupeKey?: string;
}

export interface WebhookImplementation {
  methods(params: Params): string[];
  /** Path without leading slash; ":name" segments are parameters. */
  path(node: Readonly<WorkflowNode>, params: Params): string;
  responseMode(params: Params): WebhookResponseMode;
  handle(ctx: WebhookContext, request: WebhookRequestData): Promise<WebhookOutcome>;
}
