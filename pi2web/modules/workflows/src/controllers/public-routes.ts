// The workflow routes of the public listener (W1, 07 §4–§5, 08 §8): production and test webhooks,
// the resume of a Wait node, hosted forms and chats and the next page of a form. They live on the
// public port only, never on the admin one; each checks its node's own auth, rate limit and size.
import type { PublicApp } from "@pi2web/server";
import type { WorkflowService } from "@pi2web/workflows";
import { handleResumeWebhook } from "@pi2web/workflows/engine/resume-route";
import { handleFormWaiting, handleHostedForm } from "@pi2web/workflows/hosted/routes";
import { handleHostedChat } from "@pi2web/workflows/hosted/chat-routes";
import { handleWebhook } from "@pi2web/workflows/triggers/webhook-router";

type Kind = "production" | "test";
type Open = () => WorkflowService | undefined;

const ALL = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"];
const RESUME = ["GET", "POST", "PUT", "PATCH", "DELETE"];
const PAGE = ["GET", "HEAD", "POST"];

/** The decoded path segments after `prefix`; undefined for a path that does not decode. */
export function segmentsAfter(pathname: string, prefix: string): string[] | undefined {
  try {
    return pathname.slice(prefix.length).split("/").filter(Boolean).map(decodeURIComponent);
  } catch {
    return undefined;
  }
}

function unavailable(): Response {
  return Response.json({ code: "manager_unavailable", message: "Workflows are not available" }, { status: 503, headers: { "Retry-After": "30" } });
}

const notFound = () => new Response("Not found", { status: 404 });

export function publicWorkflowRoutes(app: PublicApp, open: () => Open | undefined, log: (message: string, error: unknown) => void): void {
  const withService = async (handle: (service: WorkflowService) => Promise<Response>): Promise<Response> => {
    const service = open()?.();
    if (!service) return unavailable();
    try {
      await service.started;
      return await handle(service);
    } catch (error) {
      log("public workflow route failed", error);
      return unavailable();
    }
  };
  const path = (request: Request) => new URL(request.url).pathname;

  for (const [prefix, kind] of [["/webhook", "production"], ["/webhook-test", "test"]] as [string, Kind][]) {
    app.on(ALL, [prefix, `${prefix}/*`], (c) => {
      const segments = segmentsAfter(path(c.req.raw), prefix);
      return segments ? withService((service) => handleWebhook(service, c.req.raw, kind, segments)) : notFound();
    });
  }
  app.on(RESUME, "/webhook-waiting/:executionId/:token", (c) =>
    withService((service) => handleResumeWebhook(service, c.req.raw, c.req.param("executionId"), c.req.param("token"))));

  for (const [prefix, kind] of [["/form", "production"], ["/form-test", "test"]] as [string, Kind][]) {
    app.on(PAGE, `${prefix}/*`, (c) => {
      const segments = segmentsAfter(path(c.req.raw), prefix);
      return segments ? withService((service) => handleHostedForm(service, c.req.raw, kind, segments)) : notFound();
    });
  }
  app.on(PAGE, "/form-waiting/:executionId/:token", (c) =>
    withService((service) => handleFormWaiting(service, c.req.raw, c.req.param("executionId"), c.req.param("token"))));

  for (const [prefix, kind] of [["/chat", "production"], ["/chat-test", "test"]] as [string, Kind][]) {
    app.on([...PAGE, "OPTIONS"], `${prefix}/*`, (c) => {
      const segments = segmentsAfter(path(c.req.raw), prefix);
      return segments ? withService((service) => handleHostedChat(service, c.req.raw, kind, segments)) : notFound();
    });
  }
}
