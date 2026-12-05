// Webhook routes (07 §4): the routes a workflow's trigger nodes declare, their public
// addresses, matching a request to a route, and the one-shot test routes of the editor.
import { WorkflowError } from "../errors.ts";
import { withDefaults } from "../parameters.ts";
import type { RegisteredNodeType } from "../registry.ts";
import type { WorkflowFile, WorkflowNode } from "../types.ts";
import type { WebhookRoute } from "./trigger-types.ts";

const TEST_WEBHOOK_TTL_MS = 120_000;

/** A route that matched, with the values of its `:name` segments. */
export type WebhookMatch = { route: WebhookRoute; params: Record<string, string> };

/** The public address of a route: hosted form and chat pages have their own prefixes (P6). */
export function publicRouteUrl(base: string, path: string, nodeType: string, kind: "production" | "test" = "production"): string {
  const test = kind === "test" ? "-test" : "";
  if (nodeType === "pi.formTrigger" && path.startsWith("form/")) return `${base}/form${test}/${path.slice(5)}`;
  if (nodeType === "pi.chatTrigger" && path.startsWith("chat/")) return `${base}/chat${test}/${path.slice(5)}`;
  return `${base}/webhook${test}/${path}`;
}

/** `path` without empty segments and surrounding blanks. */
export function normalizeWebhookPath(path: string): string {
  return path.split("/").map((segment) => segment.trim()).filter(Boolean).join("/");
}

/** One route per method of every webhook trigger among `triggers` (or only `onlyNode`'s). */
export function webhookRoutes(
  workflow: WorkflowFile,
  triggers: { node: WorkflowNode; registered: RegisteredNodeType }[],
  kind: "production" | "test",
  onlyNode?: string,
): WebhookRoute[] {
  const routes: WebhookRoute[] = [];
  for (const { node, registered } of triggers) {
    if (onlyNode && node.name !== onlyNode) continue;
    const webhook = registered.definition.webhook;
    if (!webhook) continue;
    const params = withDefaults(registered.definition.properties, node.parameters);
    const path = normalizeWebhookPath(webhook.path(node, params));
    if (!path) continue;
    const segments = path.split("/");
    for (const method of webhook.methods(params)) {
      routes.push({
        method: method.toUpperCase(),
        path,
        segments,
        isDynamic: segments.some((segment) => segment.startsWith(":")),
        workflow,
        node,
        kind,
      });
    }
  }
  return routes;
}

function staticSegments(route: WebhookRoute): number {
  return route.segments.filter((segment) => !segment.startsWith(":")).length;
}

/**
 * Exact route first, then dynamic routes of the same length, most static segments winning;
 * HEAD is answered by a GET route. 405 when only the method differs, else 404.
 */
export function matchWebhook(routes: WebhookRoute[], method: string, rawPath: string): WebhookMatch | { status: 404 | 405 } {
  const path = normalizeWebhookPath(rawPath);
  const segments = path ? path.split("/") : [];
  const matches = (route: WebhookRoute) => {
    if (route.segments.length !== segments.length) return null;
    const params: Record<string, string> = {};
    for (const [index, segment] of segments.entries()) {
      const expected = route.segments[index] ?? "";
      if (expected.startsWith(":")) params[expected.slice(1)] = segment;
      else if (expected !== segment) return null;
    }
    return params;
  };
  const candidates = routes
    .map((route) => ({ route, params: matches(route) }))
    .filter((entry): entry is WebhookMatch => entry.params !== null)
    .sort((left, right) => staticSegments(right.route) - staticSegments(left.route));
  const upper = method.toUpperCase();
  const hit = candidates.find((entry) => entry.route.method === upper || (upper === "HEAD" && entry.route.method === "GET"));
  if (hit) return hit;
  if (candidates.length) return { status: 405 };
  return { status: 404 };
}

/** The editor's test routes (07 §4): at most 120 s, one call; a test chat stays open while used. */
export class TestWebhooks {
  private readonly byWorkflow = new Map<string, WebhookRoute[]>();
  private readonly now: () => number;
  private readonly routesOf: (workflow: WorkflowFile, nodeName: string) => WebhookRoute[];

  constructor(now: () => number, routesOf: (workflow: WorkflowFile, nodeName: string) => WebhookRoute[]) {
    this.now = now;
    this.routesOf = routesOf;
  }

  /** Listens on `nodeName`'s path for the editor; replaces the workflow's earlier listener. */
  register(workflow: WorkflowFile, nodeName: string): { path: string; expiresAt: string } {
    const routes = this.routesOf(structuredClone(workflow), nodeName);
    const [first] = routes;
    if (!first) throw new WorkflowError("invalid_request", `"${nodeName}" is no webhook node with a path`);
    const expiresAt = this.now() + TEST_WEBHOOK_TTL_MS;
    for (const route of routes) route.expiresAt = expiresAt;
    this.byWorkflow.set(workflow.id, routes);
    return { path: first.path, expiresAt: new Date(expiresAt).toISOString() };
  }

  unregister(workflowId: string): void {
    this.byWorkflow.delete(workflowId);
  }

  /** The workflow's listener while it has not expired. */
  of(workflowId: string): { path: string; expiresAt: string } | undefined {
    const first = this.byWorkflow.get(workflowId)?.[0];
    if (first?.expiresAt === undefined || first.expiresAt < this.now()) return undefined;
    return { path: first.path, expiresAt: new Date(first.expiresAt).toISOString() };
  }

  /** Every listening route; expired listeners are dropped first. */
  live(): WebhookRoute[] {
    const now = this.now();
    for (const [id, list] of this.byWorkflow) if ((list[0]?.expiresAt ?? 0) < now) this.byWorkflow.delete(id);
    return [...this.byWorkflow.values()].flat();
  }

  /** Every route, expired ones included (Debug panel). */
  all(): WebhookRoute[] {
    return [...this.byWorkflow.values()].flat();
  }

  /** A test call is one-shot: the editor's listener ends with it. */
  consume(route: WebhookRoute): void {
    if (route.kind === "test") this.byWorkflow.delete(route.workflow.id);
  }

  /** A test chat stays open while it is used: each message gives it another 120 s (P6). */
  touch(route: WebhookRoute): void {
    if (route.kind !== "test") return;
    const expiresAt = this.now() + TEST_WEBHOOK_TTL_MS;
    for (const entry of this.byWorkflow.get(route.workflow.id) ?? []) entry.expiresAt = expiresAt;
  }

  clear(): void {
    this.byWorkflow.clear();
  }
}
