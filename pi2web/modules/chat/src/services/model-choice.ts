// A session's model choice: the new-session bar's model and reasoning level,
// and pi's refusal of a model. Chat only runs pi without extensions (T7.4/5,
// Pi Web #804), so pi refuses a model an extension provides as "Model not
// found"; when a process with the extensions knows the model, the refusal
// says why.
import { getAvailableModels, RpcCommandError } from "@pi2web/pi-rpc";
import { ServiceError, type ServerContext, type SessionProcess } from "@pi2web/server";
import { chatOnlyModelMessage } from "@pi2web/shared/chat-only-model";

export interface ModelChoice {
  provider?: string | undefined;
  modelId?: string | undefined;
  thinkingLevel?: string | undefined;
}

/** pi's refusal of a `set_model`, as the user reads it. */
export async function modelRefusal(ctx: ServerContext, proc: SessionProcess, model: Readonly<Record<string, unknown>>, message: string): Promise<string> {
  if (proc.relation !== "chat-only" || !message.startsWith("Model not found")) return message;
  // A plain session of the folder loads its project's extensions too; the control process the global ones.
  const full = ctx.processes.sessions().find((p) => p.cwd === proc.cwd && p.relation === undefined && !p.remote) ?? (await ctx.processes.control().catch(() => undefined));
  const models = full ? await getAvailableModels(full.client).catch(() => []) : [];
  return models.some((m) => m.provider === model.provider && m.id === model.modelId) ? chatOnlyModelMessage(`${model.provider}/${model.modelId}`) : message;
}

/** The model and reasoning level the new-session bar chose; pi's own refusal reaches the user. */
export async function applyModelChoice(ctx: ServerContext, proc: SessionProcess, choice: ModelChoice, details: Record<string, unknown>): Promise<void> {
  const { provider, modelId } = choice;
  try {
    if (provider && modelId) await proc.client.request({ type: "set_model", provider, modelId });
    if (choice.thinkingLevel) await proc.client.request({ type: "set_thinking_level", level: choice.thinkingLevel });
  } catch (error) {
    if (!(error instanceof RpcCommandError)) throw error;
    const message = error.command === "set_model" && provider && modelId ? await modelRefusal(ctx, proc, { provider, modelId }, error.message) : error.message;
    throw new ServiceError("invalid", message, details);
  }
}

/** The model and reasoning level pi runs the session with. */
export async function stateSummary(proc: SessionProcess) {
  const state = (await proc.client.request({ type: "get_state" })) as { model?: { id: string; provider: string }; thinkingLevel?: string };
  return {
    model: state.model ? { provider: state.model.provider, modelId: state.model.id } : null,
    thinkingLevel: state.thinkingLevel,
  };
}
