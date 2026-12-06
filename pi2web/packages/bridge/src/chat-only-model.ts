// Chat only (T7.4/5, Pi Web #804): the server runs such a session without
// extensions, so pi does not know a model an extension provides and quietly
// starts with its default instead. The session says so as it starts.
import { chatOnlyModelMessage } from "@pi2web/shared/chat-only-model";
import type { ExtensionContext } from "./pi-api.ts";

/** The warning for a Chat-only session whose recorded model pi does not know; undefined when there is none. */
export function chatOnlyModelNotice(ctx: Pick<ExtensionContext, "sessionManager" | "modelRegistry" | "model">): string | undefined {
  const wanted = ctx.sessionManager.buildSessionContext().model;
  if (!wanted || ctx.modelRegistry.find(wanted.provider, wanted.modelId)) return undefined;
  const now = ctx.model && ctx.modelRegistry.find(ctx.model.provider, ctx.model.id) ? `${ctx.model.provider}/${ctx.model.id}` : undefined;
  return chatOnlyModelMessage(`${wanted.provider}/${wanted.modelId}`, now);
}
