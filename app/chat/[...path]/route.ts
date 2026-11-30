// [agentic-fork] GET/POST /chat/[...path]: a hosted Chat Trigger page and its message stream
// (07 §5, P6). Public, outside the web password (proxy.ts matcher); the node's own Basic Auth is the guard.
import { hostedChatHandlers } from "@/lib/workflows/hosted/routes";

export const dynamic = "force-dynamic";

const handlers = hostedChatHandlers("production");

export const GET = handlers.GET;
export const HEAD = handlers.HEAD;
export const POST = handlers.POST;
export const OPTIONS = handlers.OPTIONS;
