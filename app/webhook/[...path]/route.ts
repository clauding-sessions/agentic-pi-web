// [agentic-fork] ALL /webhook/[...path]: public, outside the web password (proxy.ts matcher); the
// webhook node's own authentication is the only guard (07-triggers.md §4, 12 §2).
import { webhookHandlers } from "@/lib/workflows/triggers/webhook-route";

export const dynamic = "force-dynamic";

const handlers = webhookHandlers("production");

export const GET = handlers.GET;
export const POST = handlers.POST;
export const PUT = handlers.PUT;
export const PATCH = handlers.PATCH;
export const DELETE = handlers.DELETE;
export const HEAD = handlers.HEAD;
export const OPTIONS = handlers.OPTIONS;
