// [agentic-fork] GET/POST /form/[...path]: a hosted Form Trigger page (07 §5, P6). Public,
// outside the web password (proxy.ts matcher); the node's own Basic Auth is the guard.
import { hostedFormHandlers } from "@/lib/workflows/hosted/routes";

export const dynamic = "force-dynamic";

const handlers = hostedFormHandlers("production");

export const GET = handlers.GET;
export const HEAD = handlers.HEAD;
export const POST = handlers.POST;
