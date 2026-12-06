// A session's automatic title, asked inside its own pi (T12.8/1): on a remote
// PC the runner hands the first message here, and the session's model names it
// through pi's model registry, with the PC's credentials or, for a PC on the
// orchestrator's models, through the model proxy. One request, no tools, no
// session entry; the answer is read with the server's rules.
import { parseGeneratedTitle, TITLE_SYSTEM_PROMPT, titleInput } from "@pi2web/shared/session-title";
import { BridgeError } from "./channel.ts";
import type { ExtensionContext } from "./pi-api.ts";

const TIMEOUT_MS = 90_000;
const MAX_MESSAGE_CHARS = 8_000;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** `{ message }` → `{ title }`: the title, or null when the model gave no usable one. */
export async function sessionTitle(ctx: ExtensionContext, params: unknown): Promise<{ title: string | null }> {
  const message = (params as { message?: unknown } | undefined)?.message;
  if (typeof message !== "string" || !message.trim() || message.length > MAX_MESSAGE_CHARS) throw new BridgeError("bad_request", "Invalid title request.");
  const model = ctx.model;
  if (!model) throw new BridgeError("not_found", "The session has no model.");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const stream = ctx.modelRegistry.streamSimple(
      model,
      { systemPrompt: TITLE_SYSTEM_PROMPT, messages: [{ role: "user", content: [{ type: "text", text: titleInput(message) }], timestamp: Date.now() }] } as { messages: unknown[] },
      { signal: controller.signal },
    );
    const answer = await stream.result();
    return { title: parseGeneratedTitle(answerText(answer) ?? "") ?? null };
  } catch {
    throw new BridgeError("failed", "The session's model could not name it.");
  } finally {
    clearTimeout(timer);
  }
}

/** The text of pi-ai's final assistant message; undefined after an error or an abort. */
function answerText(message: unknown): string | undefined {
  if (!isRecord(message) || message.stopReason === "error" || message.stopReason === "aborted" || !Array.isArray(message.content)) return undefined;
  return message.content
    .filter((block): block is { type: "text"; text: string } => isRecord(block) && block.type === "text" && typeof block.text === "string")
    .map((block) => block.text)
    .join("\n");
}
