// The model selector for a new session on a remote PC (T12.4/7): the models
// that session will have. A PC on the orchestrator's models gets the offer and
// starts with its default model (model-proxy.ts); a PC on its own logins lists
// its own (`models.list`, protocol 1.5) with the part of pi's settings there
// that chooses the scope and the start. Undefined when the PC cannot answer:
// the selector then lists this machine's models, as before 1.5.
import type { RemotePcModels } from "@pi2web/server";
import { parseRemotePath } from "@pi2web/shared/remote-ids";
import type { ModelOffer } from "@pi2web/remote-protocol";
import type { RemoteConnections } from "./connections.ts";

const LIST_TIMEOUT_MS = 40_000;

export interface PcModelListDeps {
  connections: RemoteConnections;
  /** The orchestrator's models when the device uses them (T12.6), else undefined. */
  models?(deviceId: string): Promise<{ offer: ModelOffer; defaultModel: { provider: string; modelId: string } | undefined } | undefined>;
}

const fromOffer = (offer: ModelOffer): RemotePcModels["models"] =>
  offer.providers.flatMap((provider) =>
    provider.models.map((model) => ({
      id: model.id,
      provider: provider.id,
      name: model.name,
      reasoning: model.reasoning,
      input: [...model.input],
      ...(model.thinkingLevelMap ? { thinkingLevelMap: { ...model.thinkingLevelMap } } : {}),
    })),
  );

export async function pcModelList(deps: PcModelListDeps, cwd: string): Promise<RemotePcModels | undefined> {
  const deviceId = parseRemotePath(cwd)?.deviceId;
  if (!deviceId) return undefined;
  const lent = await deps.models?.(deviceId).catch(() => undefined);
  if (lent) {
    const start = lent.defaultModel;
    return { models: fromOffer(lent.offer), settings: start ? { defaultProvider: start.provider, defaultModel: start.modelId } : {} };
  }
  const control = deps.connections.control(deviceId);
  if (!control.online || control.minor < 5) return undefined;
  const answer = await control.request("models.list", {}, LIST_TIMEOUT_MS).catch(() => undefined);
  return answer ? { models: fromOffer(answer.offer), settings: answer.settings } : undefined;
}
