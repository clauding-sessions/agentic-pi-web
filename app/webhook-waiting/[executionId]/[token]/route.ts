// [agentic-fork] ALL /webhook-waiting/<execution>/<token>: resumes a Wait node (08 §8). Public,
// outside the web password (proxy.ts matcher); the one-time token is the guard.
import { resumeWebhook } from "@/lib/workflows/engine/resume-route";

export const dynamic = "force-dynamic";

export const GET = resumeWebhook;
export const POST = resumeWebhook;
export const PUT = resumeWebhook;
export const PATCH = resumeWebhook;
export const DELETE = resumeWebhook;
