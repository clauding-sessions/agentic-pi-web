// `models.list` (protocol 1.5, T12.4/7): the PC's own models for the model
// selector before a session runs here. A short pi (`--no-session`, no prompt,
// no tool) is asked for its available models, which come from the PC's own
// logins, and pi's global settings give the scope and the start. The answer
// has the shape of the orchestrator's offer: never a key, header or URL. It
// is kept a moment, so a page that asks again does not start pi each time.
import { buildOffer, PcModelSettingsSchema, type MethodResult, type PcModelSettings } from "@pi2web/remote-protocol";
import { globalSettingsPath, readSettingsLenient } from "@pi2web/pi-config";
import { getAvailableModels, RpcClient } from "@pi2web/pi-rpc";
import { RequestError } from "./control-error.ts";
import { agentDir } from "./settings.ts";

const CACHE_MS = 30_000;
const PI_TIMEOUT_MS = 30_000;

type Answer = MethodResult<"models.list">;

export interface PcModelsOptions {
  piPath(): string | undefined;
  env: NodeJS.ProcessEnv;
  now?: () => number;
}

export class PcModels {
  private readonly options: PcModelsOptions;
  private cached: { at: number; answer: Promise<Answer> } | undefined;

  constructor(options: PcModelsOptions) {
    this.options = options;
  }

  list(): Promise<Answer> {
    const now = (this.options.now ?? Date.now)();
    if (this.cached && now - this.cached.at < CACHE_MS) return this.cached.answer;
    const answer = this.load();
    this.cached = { at: now, answer };
    answer.catch(() => (this.cached = undefined));
    return answer;
  }

  private async load(): Promise<Answer> {
    const piPath = this.options.piPath();
    if (!piPath) throw new RequestError("failed", "pi is not installed on the remote PC.");
    const { env } = this.options;
    const client = new RpcClient({ command: piPath, args: ["--mode", "rpc", "--no-session"], cwd: env.HOME ?? "/", env, requestTimeoutMs: PI_TIMEOUT_MS, processGroup: true });
    try {
      const [models, settings] = await Promise.all([getAvailableModels(client), readSettingsLenient(globalSettingsPath(agentDir(env)))]);
      return { offer: buildOffer(models), settings: modelSettings(settings) };
    } catch {
      throw new RequestError("failed", "pi on the remote PC did not list its models.");
    } finally {
      void client.close().catch(() => undefined);
    }
  }
}

/** The fields the selector uses, each kept only when it fits. */
function modelSettings(settings: Record<string, unknown>): PcModelSettings {
  const shape = PcModelSettingsSchema.shape;
  const picked: Record<string, unknown> = {};
  for (const key of Object.keys(shape) as (keyof typeof shape)[]) {
    const parsed = shape[key].safeParse(settings[key]);
    if (parsed.success && parsed.data !== undefined) picked[key] = parsed.data;
  }
  return picked as PcModelSettings;
}
