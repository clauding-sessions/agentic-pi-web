// Logins through pi's own provider flows in the control process (T6.2,
// T14.3, PLAN §8 E30): the bridge runs pi's ModelRuntime login, which stores
// the credential in auth.json under pi's lock, and sends each step here
// (AUTH_EVENT). An account sign-in is shown to the page as it happens and
// answered by the flow's token; an API key is typed into pi's question by
// this server and never put on a command line or in a page event.
import { randomUUID } from "node:crypto";
import { AUTH_EVENT, TO_BRIDGE, type AuthFlowEvent } from "@pi2web/bridge";
import { BridgeError, ServiceError, type BridgeLink } from "@pi2web/server";
import type { LoginPageEvent } from "@pi2web/shared/login-events";
import { z } from "zod";

export const LOGIN_TIMEOUT_MS = 10 * 60_000;
const MAX_FLOWS = 4;
const MAX_ANSWER = 8_192;
/** pi asks for the pasted code right after it gives the address: an answer that comes first waits this long for the question. */
const QUESTION_WAIT_MS = 2_000;

type Prompt = Extract<AuthFlowEvent, { type: "prompt" }>;

interface Flow {
  provider: string;
  bridge: BridgeLink;
  open: Prompt | undefined;
  /** pi gave an address to open: its pasted code answers the open question. */
  sawAuthUrl: boolean;
  /** Called when pi asks its next question. */
  asked: (() => void)[];
}

const flows = new Map<string, Flow>();
const FlowEventSchema = z.object({ flowId: z.string(), event: z.looseObject({ type: z.string() }) });

/** Runs one login in the control process; `onStep` gets its steps. Ends with success, cancelled or error. */
async function run(bridge: BridgeLink, provider: string, type: "oauth" | "api_key", onStep: (flowId: string, flow: Flow, step: AuthFlowEvent) => void, signal: AbortSignal): Promise<LoginPageEvent> {
  // A new login for the provider replaces one still open (a second tab, a page that came back).
  for (const [flowId, flow] of flows) if (flow.provider === provider) void flow.bridge.request(TO_BRIDGE.authCancel, { flowId }, z.unknown()).catch(() => undefined);
  if (flows.size >= MAX_FLOWS) throw new ServiceError("too_many", "Too many logins are open. Finish or cancel one.");
  const flowId = randomUUID();
  const flow: Flow = { provider, bridge, open: undefined, sawAuthUrl: false, asked: [] };
  flows.set(flowId, flow);
  const off = bridge.onEvent((name, data) => {
    if (name !== AUTH_EVENT) return;
    const parsed = FlowEventSchema.safeParse(data);
    if (!parsed.success || parsed.data.flowId !== flowId) return;
    const step = parsed.data.event as AuthFlowEvent;
    if (step.type === "prompt") {
      flow.open = step;
      for (const resolve of flow.asked.splice(0)) resolve();
    }
    if (step.type === "prompt_closed" && flow.open?.promptId === step.promptId) flow.open = undefined;
    if (step.type === "auth_url") flow.sawAuthUrl = true;
    onStep(flowId, flow, step);
  });
  const cancel = () => void bridge.request(TO_BRIDGE.authCancel, { flowId }, z.unknown()).catch(() => undefined);
  if (signal.aborted) cancel();
  signal.addEventListener("abort", cancel, { once: true });
  try {
    await bridge.request(TO_BRIDGE.authLogin, { flowId, providerId: provider, type }, z.unknown(), LOGIN_TIMEOUT_MS);
    return { type: "success" };
  } catch (error) {
    if (error instanceof BridgeError && error.code === "cancelled") return { type: "cancelled" };
    if (error instanceof BridgeError && error.code === "timeout") {
      cancel();
      return { type: "error", message: "The login took too long." };
    }
    return { type: "error", message: error instanceof BridgeError ? error.message.slice(0, 300) : "The login failed." };
  } finally {
    off();
    signal.removeEventListener("abort", cancel);
    flows.delete(flowId);
  }
}

/** Sends the answer to the flow's open question. */
async function reply(flowId: string, flow: Flow, value: string): Promise<void> {
  if (value.length > MAX_ANSWER || /[\r\n]/.test(value.trim())) throw new ServiceError("invalid", "Enter a single line.");
  if (!flow.open) await nextQuestion(flow);
  const open = flow.open;
  if (!open) throw new ServiceError("conflict", "No question is waiting.");
  if (open.kind === "select" && !open.options?.some((option) => option.id === value)) throw new ServiceError("invalid", "Choose one of the options.");
  flow.open = undefined;
  await flow.bridge.request(TO_BRIDGE.authAnswer, { flowId, promptId: open.promptId, value: value.trim() }, z.unknown()).catch(() => {
    throw new ServiceError("conflict", "The question is no longer open.");
  });
}

function nextQuestion(flow: Flow): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(done, QUESTION_WAIT_MS);
    function done() {
      clearTimeout(timer);
      flow.asked = flow.asked.filter((waiter) => waiter !== done);
      resolve();
    }
    flow.asked.push(done);
  });
}

/** What the page sees of a step; undefined for a step it does not show. */
function pageEvent(flowId: string, flow: Flow, step: AuthFlowEvent): LoginPageEvent | undefined {
  switch (step.type) {
    case "auth_url":
      return { type: "auth", url: step.url, instructions: step.instructions ?? null, token: flowId };
    case "device_code":
      return { type: "device_code", userCode: step.userCode, verificationUri: step.verificationUri, intervalSeconds: step.intervalSeconds ?? null, expiresInSeconds: step.expiresInSeconds ?? null };
    case "info":
      return { type: "progress", message: [step.message, ...(step.links ?? []).map((link) => link.url)].filter(Boolean).join(" ") };
    case "progress":
      return { type: "progress", message: step.message };
    case "prompt":
      // After an address to open, the page's field for the pasted code answers it.
      if (step.kind === "manual_code" && flow.sawAuthUrl) return undefined;
      if (step.kind === "select") return { type: "select_request", message: step.message, options: step.options ?? [], token: flowId };
      return { type: "prompt_request", message: step.message, placeholder: step.placeholder ?? null, token: flowId };
    default:
      return undefined;
  }
}

/**
 * An account sign-in, its steps sent to the page as they come; ends with success, error or cancelled. `signal`
 * (the page went away) cancels it.
 */
export function startAccountLogin(bridge: BridgeLink, provider: string, send: (event: LoginPageEvent) => void, signal: AbortSignal): Promise<LoginPageEvent> {
  return run(
    bridge,
    provider,
    "oauth",
    (flowId, flow, step) => {
      const event = pageEvent(flowId, flow, step);
      if (event) send(event);
    },
    signal,
  );
}

/** The page's answer to the open question of the login with this token. */
export async function answerLogin(provider: string, token: string, code: string): Promise<void> {
  const flow = flows.get(token);
  if (!flow) throw new ServiceError("not_found", "No pending login for this token.");
  if (flow.provider !== provider) throw new ServiceError("invalid", "The token does not match the provider.");
  await reply(token, flow, code);
}

/**
 * Saves an API key with the provider's own API-key login: a choice of method takes the API key, the key goes into
 * pi's hidden question, a server address (llama.cpp) into its text question; anything else pi asks fails the save.
 */
export async function saveApiKey(bridge: BridgeLink, provider: string, key: { apiKey: string; serverUrl?: string | undefined }): Promise<{ ok: true } | { ok: false; message: string }> {
  let failure: string | undefined;
  let typedKey = false;
  let typedUrl = false;
  const stop = new AbortController();
  const end = await run(
    bridge,
    provider,
    "api_key",
    (flowId, flow, step) => {
      const fail = (message: string) => {
        failure ??= message;
        stop.abort();
      };
      if (step.type === "auth_url" || step.type === "device_code") return fail(`${provider} needs a sign-in, not an API key.`);
      if (step.type !== "prompt") return;
      let value: string | undefined;
      if (step.kind === "select") value = step.options?.find((option) => /\b(api key|bearer token)\b/i.test(option.label))?.id;
      else if (step.kind === "secret" && !typedKey) {
        typedKey = true;
        value = key.apiKey;
      } else if (step.kind === "text" && key.serverUrl !== undefined && !typedUrl) {
        typedUrl = true;
        value = key.serverUrl;
      }
      if (value === undefined) return fail(`${provider} needs more settings than an API key. Run "pi auth login ${provider} --api-key" in a terminal.`);
      reply(flowId, flow, value).catch(() => fail("The API key could not be saved."));
    },
    stop.signal,
  );
  if (failure) return { ok: false, message: failure };
  if (end.type === "success") return { ok: true };
  return { ok: false, message: end.type === "error" ? end.message : "The API key was not saved." };
}
