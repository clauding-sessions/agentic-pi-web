// Provider sign-in through the bridge of the control process (T6.2, PLAN §8
// E30). The bridge lists the providers and runs a provider's login inside pi;
// its prompts come here (`auth_prompt`) and its events as notes
// (`auth_event`). The credential the login returns is stored here, in pi's
// auth.json, and the control process starts again so pi's lists see it.
import { randomUUID } from "node:crypto";
import { BridgeError, type BridgeSlot, type ServerContext } from "@pi2web/server";
import { globalSettingsPath, isValidCredential, modifySettingsFile, type StoredCredential } from "@pi2web/pi-config";
import { z } from "zod";

const TEXT = z.string().max(2_000);
const URL_TEXT = z.string().max(4_096).refine((value) => /^https?:\/\//i.test(value), "http(s) only");

export const LoginPromptSchema = z.object({
  type: z.enum(["text", "secret", "select", "manual_code"]),
  message: TEXT,
  placeholder: TEXT.optional(),
  options: z.array(z.object({ id: z.string().max(200), label: TEXT, description: TEXT.optional() })).max(50).optional(),
});
export type LoginPrompt = z.infer<typeof LoginPromptSchema>;

/** pi-ai's AuthEvent; links and URLs only http(s), so a page never opens anything else. */
export const LoginEventSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("auth_url"), url: URL_TEXT, instructions: TEXT.optional() }),
  z.object({ type: z.literal("device_code"), userCode: z.string().max(200), verificationUri: URL_TEXT, intervalSeconds: z.number().optional(), expiresInSeconds: z.number().optional() }),
  z.object({ type: z.literal("progress"), message: TEXT }),
  z.object({ type: z.literal("info"), message: TEXT }),
]);
export type LoginEvent = z.infer<typeof LoginEventSchema>;

const ProviderSchema = z.object({
  id: z.string().min(1).max(100),
  name: z.string().max(200),
  hasApiKeyLogin: z.boolean(),
  hasOAuth: z.boolean(),
  oauthName: z.string().max(200).optional(),
  status: z.object({ configured: z.boolean(), source: z.string().max(100).optional(), label: z.string().max(200).optional() }),
  modelCount: z.number().int().min(0),
});
export type RuntimeProvider = z.infer<typeof ProviderSchema>;

const PromptRequestSchema = z.object({ loginId: z.string().max(100), promptId: z.number().int().positive(), prompt: LoginPromptSchema });
const NoteSchema = z.object({ loginId: z.string().max(100) }).passthrough();

export interface LoginHandlers {
  prompt(promptId: number, prompt: LoginPrompt): Promise<string>;
  /** pi no longer waits for that prompt (the browser callback answered first). */
  promptClosed(promptId: number): void;
  event(event: LoginEvent): void;
}

export class ProviderAuthError extends Error {
  override name = "ProviderAuthError";
  readonly status: 400 | 409 | 503;
  constructor(message: string, status: 400 | 409 | 503 = 400) {
    super(message);
    this.status = status;
  }
}

/** Provider texts reach the page: no control characters, bounded. */
export const cleanText = (text: string, max = 300): string =>
  text
    // eslint-disable-next-line no-control-regex -- control characters are what is removed
    .replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ")
    .trim()
    .slice(0, max);

export class ProviderAuth {
  private readonly ctx: ServerContext;
  private readonly logins = new Map<string, { slot: BridgeSlot; handlers: LoginHandlers }>();

  constructor(ctx: ServerContext) {
    this.ctx = ctx;
    ctx.bridge?.handle("auth_prompt", (slot, params) => {
      const request = PromptRequestSchema.safeParse(params);
      const login = request.success ? this.logins.get(request.data.loginId) : undefined;
      // Only the bridge running that login may ask for it.
      if (!request.success || !login || login.slot !== slot) throw new BridgeError("Unknown login.");
      return login.handlers.prompt(request.data.promptId, request.data.prompt);
    });
  }

  /** A login is under way: the control process must not restart now. */
  get busy(): boolean {
    return this.logins.size > 0;
  }

  /** Every provider of pi's runtime (extensions included), with names, login methods and status. */
  async providers(): Promise<RuntimeProvider[]> {
    const slot = await this.slot();
    const list = z.array(ProviderSchema).max(1_000).safeParse(await slot.request("auth_providers").catch(() => undefined));
    if (!list.success) throw new ProviderAuthError("pi did not list its providers.", 503);
    return list.data;
  }

  /** Runs the provider's own login in pi; resolves with the credential to store, rejects with pi's reason. */
  async login(providerId: string, type: "oauth" | "api_key", handlers: LoginHandlers, signal: AbortSignal): Promise<StoredCredential> {
    const slot = await this.slot();
    const loginId = randomUUID();
    const deviceId = await this.deviceId();
    this.logins.set(loginId, { slot, handlers });
    const off = slot.onNote((event, data) => {
      const note = NoteSchema.safeParse(data);
      if (!note.success || note.data.loginId !== loginId) return;
      if (event === "auth_event") {
        const parsed = LoginEventSchema.safeParse(note.data.event);
        if (parsed.success) handlers.event(parsed.data);
      } else if (event === "auth_prompt_closed" && typeof note.data.promptId === "number") {
        handlers.promptClosed(note.data.promptId);
      }
    });
    const cancel = () => void slot.request("auth_cancel", { loginId }).catch(() => undefined);
    signal.addEventListener("abort", cancel, { once: true });
    try {
      const result = await slot.request("auth_login", { loginId, providerId, type, deviceId }, { timeoutMs: 0 });
      const credential = (result as { credential?: unknown } | null)?.credential;
      if (!isValidCredential(credential) || credential.type !== type) throw new ProviderAuthError("The provider returned no usable credential.", 409);
      return credential;
    } catch (error) {
      if (error instanceof BridgeError) throw new ProviderAuthError(cleanText(error.message), 409);
      throw error;
    } finally {
      signal.removeEventListener("abort", cancel);
      off();
      this.logins.delete(loginId);
    }
  }

  /** pi's device id (`deviceId` in its global settings), made the way pi makes it when missing. */
  private async deviceId(): Promise<string | undefined> {
    const path = globalSettingsPath(this.ctx.config.piAgentDir);
    const settings = await modifySettingsFile(path, (current) => (typeof current.deviceId === "string" && current.deviceId ? undefined : { deviceId: randomUUID() })).catch(() => undefined);
    return typeof settings?.deviceId === "string" ? settings.deviceId : undefined;
  }

  private async slot(): Promise<BridgeSlot> {
    const control = await this.ctx.processes.control();
    if (!control.bridge) throw new ProviderAuthError("Provider sign-in needs Pi2Web's bridge extension.", 503);
    return control.bridge;
  }
}
