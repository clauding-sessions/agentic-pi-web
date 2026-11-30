// [agentic-fork] GET/POST /form-waiting/<execution>/<token>: the next page of a hosted form, a Form
// node waiting for its submission (P6). Public; the one-time token is the guard.
import { formWaitingHandler } from "@/lib/workflows/hosted/routes";

export const dynamic = "force-dynamic";

export const GET = formWaitingHandler;
export const HEAD = formWaitingHandler;
export const POST = formWaitingHandler;
