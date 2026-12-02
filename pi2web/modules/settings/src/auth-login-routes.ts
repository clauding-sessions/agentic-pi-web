// `GET /api/auth/login/:provider`: an account sign-in as Pi Web streamed it
// (server-sent events `auth`, `device_code`, `prompt_request`,
// `select_request`, `progress`, `success`, `error`, `cancelled`), and
// `POST` with `{ token, code }` for the page's answer. The login itself runs
// in pi (provider-auth.ts); leaving the page cancels it.
import { randomUUID } from "node:crypto";
import { storeCredential } from "@pi2web/pi-config";
import { fail, readJson, sse, type App, type ServerContext } from "@pi2web/server";
import { z } from "zod";
import { ProviderAuthError, cleanText, type LoginEvent, type LoginPrompt, type ProviderAuth } from "./provider-auth.ts";

interface Pending {
  providerId: string;
  resolve(value: string): void;
  reject(error: Error): void;
}

/** At most this many sign-ins at once, so a page cannot pile up provider flows. */
const MAX_LOGINS = 8;

const parseProvider = (value: string): string => {
  if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,99}$/.test(value)) fail(400, "Invalid provider");
  return value;
};

export function loginRoutes(app: App, ctx: ServerContext, auth: ProviderAuth, afterChange: () => Promise<void>): void {
  /** Answers the page may give, by one-time token (`<provider>-<uuid>`, as Pi Web's). */
  const answers = new Map<string, Pending>();
  let running = 0;

  app.post("/api/auth/login/:provider", async (c) => {
    const providerId = parseProvider(c.req.param("provider"));
    const { token, code } = await readJson(c, z.object({ token: z.string().min(1).max(200), code: z.string().min(1).max(8_192) }));
    const pending = answers.get(token);
    if (!pending) fail(404, "No pending login for token");
    if (pending.providerId !== providerId || !token.startsWith(`${providerId}-`)) fail(400, "Token does not match provider");
    answers.delete(token);
    pending.resolve(code);
    return c.json({ ok: true, provider: providerId });
  });

  app.get("/api/auth/login/:provider", (c) => {
    const providerId = parseProvider(c.req.param("provider"));
    if (running >= MAX_LOGINS) fail(429, "Too many sign-ins at once");
    running++;
    return sse(c, (sink) => {
      const abort = new AbortController();
      const mine = new Set<string>();
      const byPrompt = new Map<number, string>();
      let manual: { token: string; promise: Promise<string> } | undefined;

      const request = () => {
        const token = `${providerId}-${randomUUID()}`;
        mine.add(token);
        const promise = new Promise<string>((resolve, reject) => answers.set(token, { providerId, resolve, reject }));
        promise.finally(() => mine.delete(token)).catch(() => {});
        return { token, promise };
      };
      // The pasted redirect answers the browser step and pi's manual-code prompt alike.
      const manualRequest = () => {
        if (!manual) {
          const current = request();
          manual = current;
          current.promise.finally(() => (manual = manual === current ? undefined : manual)).catch(() => {});
        }
        return manual;
      };
      const drop = (token: string) => {
        answers.get(token)?.reject(new Error("Login cancelled"));
        answers.delete(token);
        mine.delete(token);
      };

      const prompt = (promptId: number, p: LoginPrompt): Promise<string> => {
        const req = p.type === "manual_code" ? manualRequest() : request();
        byPrompt.set(promptId, req.token);
        if (p.type === "select") sink.send({ type: "select_request", message: cleanText(p.message, 2_000), options: p.options ?? [], token: req.token });
        else sink.send({ type: "prompt_request", message: cleanText(p.message, 2_000), placeholder: p.placeholder ?? null, token: req.token });
        return req.promise;
      };
      const event = (e: LoginEvent) => {
        if (e.type === "auth_url") sink.send({ type: "auth", url: e.url, instructions: e.instructions ?? null, token: manualRequest().token });
        else if (e.type === "device_code") {
          sink.send({ type: "device_code", userCode: e.userCode, verificationUri: e.verificationUri, intervalSeconds: e.intervalSeconds ?? null, expiresInSeconds: e.expiresInSeconds ?? null });
        } else sink.send({ type: "progress", message: cleanText(e.message, 2_000) });
      };
      const promptClosed = (promptId: number) => {
        const token = byPrompt.get(promptId);
        // The pasted redirect stays wanted while the browser step may still need it.
        if (token && token !== manual?.token) drop(token);
      };

      void (async () => {
        try {
          const credential = await auth.login(providerId, "oauth", { prompt, promptClosed, event }, abort.signal);
          await storeCredential(ctx.config.piAgentDir, providerId, credential);
          await afterChange();
          sink.send({ type: "success" });
        } catch (error) {
          const message = error instanceof ProviderAuthError || (error instanceof Error && error.name === "AuthJsonError") ? error.message : "Login failed.";
          if (abort.signal.aborted || message === "Login cancelled") sink.send({ type: "cancelled" });
          else sink.send({ type: "error", message });
        } finally {
          for (const token of [...mine]) drop(token);
          running--;
          sink.close();
        }
      })();
      return () => abort.abort();
    });
  });
}
