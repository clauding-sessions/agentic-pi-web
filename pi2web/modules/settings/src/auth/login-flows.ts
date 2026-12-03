// Logins through `pi auth login` in a pseudo-terminal (T6.2, PLAN §8 E30):
// pi runs the provider's own flow and stores the credential in auth.json
// itself, under its own lock. An account sign-in is shown to the page as it
// happens (login-output.ts) and answered through a per-question token; an API
// key is typed into pi's hidden prompt and never put on a command line.
import type { ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { LoginOutput, terminalAnswer, type LoginEvent } from "./login-output.ts";

export const LOGIN_TIMEOUT_MS = 10 * 60_000;
const MAX_FLOWS = 4;

/** Starts pi with these arguments in a terminal (ProcessManager.spawnCli with `terminal`). */
export type SpawnTerminal = (args: readonly string[]) => ChildProcess;

/** What the page gets, in Pi Web's event shapes (ModelsConfig's login panel). */
export type PageEvent =
  | { type: "auth"; url: string; instructions: string | null; token: string }
  | { type: "device_code"; userCode: string; verificationUri: string; intervalSeconds: null; expiresInSeconds: null }
  | { type: "prompt_request"; message: string; placeholder: string | null; token: string }
  | { type: "select_request"; message: string; options: { id: string; label: string }[]; token: string }
  | { type: "progress"; message: string }
  | { type: "success" }
  | { type: "error"; message: string }
  | { type: "cancelled" };

export class LoginError extends Error {
  readonly status: 400 | 404 | 409 | 429;
  constructor(message: string, status: 400 | 404 | 409 | 429) {
    super(message);
    this.status = status;
  }
}

class Flow {
  readonly provider: string;
  readonly token: string;
  private readonly child: ChildProcess;
  private readonly output: LoginOutput;
  private readonly secrets: string[] = [];
  private waiting: "prompt" | "select" | undefined;
  private options: string[] = [];
  private saved = false;
  private cancelled = false;
  private exited = false;
  private lastLine = "";
  private readonly timer: NodeJS.Timeout;
  readonly done: Promise<PageEvent>;

  constructor(provider: string, child: ChildProcess, onEvent: (flow: Flow, event: LoginEvent) => void) {
    this.provider = provider;
    this.token = `${provider}-${randomUUID()}`;
    this.child = child;
    this.output = new LoginOutput((event) => {
      if (event.type === "prompt" || event.type === "select") this.waiting = event.type;
      if (event.type === "select") this.options = event.options.map((o) => o.id);
      if (event.type === "saved") this.saved = true;
      // pi follows some errors with a list ("Providers: …"): the error is the line before it.
      if (event.type === "progress" && !/^(Providers|Stored credentials): /.test(event.message)) this.lastLine = event.message;
      onEvent(this, event);
    });
    const read = (chunk: Buffer) => this.output.push(chunk.toString("utf8"));
    child.stdout?.on("data", read);
    child.stderr?.on("data", read);
    child.stdin?.on("error", () => undefined);
    this.timer = setTimeout(() => this.cancel(), LOGIN_TIMEOUT_MS);
    this.done = new Promise((resolve) => {
      child.on("error", () => resolve({ type: "error", message: "pi could not be started." }));
      child.on("close", (code) => {
        this.exited = true;
        clearTimeout(this.timer);
        this.output.end();
        if (this.cancelled || /^Login cancelled\.?$/.test(this.lastLine)) resolve({ type: "cancelled" });
        else if (code === 0 && this.saved) resolve({ type: "success" });
        else resolve({ type: "error", message: this.mask(this.lastLine).slice(0, 300) || "The login failed." });
      });
    });
  }

  /** Still running and not cancelled: answers can reach it. */
  get active(): boolean {
    return !this.cancelled && !this.exited;
  }

  /** Types an answer into pi's question; refused when pi is not asking. */
  answer(text: string, secret = false): void {
    const value = terminalAnswer(text);
    if (value === undefined) throw new LoginError("Enter a single line.", 400);
    if (!this.waiting) throw new LoginError("No question is waiting.", 409);
    if (this.waiting === "select" && !this.options.includes(value)) throw new LoginError("Choose one of the options.", 400);
    this.waiting = undefined;
    if (secret) this.secrets.push(value);
    else this.output.answered(value);
    this.child.stdin?.write(`${value}\r`);
  }

  cancel(): void {
    if (this.cancelled) return;
    this.cancelled = true;
    killGroup(this.child);
  }

  /** pi's words with every key typed into it taken out. */
  mask(text: string): string {
    return this.secrets.reduce((out, secret) => out.split(secret).join("****"), text);
  }
}

function killGroup(child: ChildProcess): void {
  try {
    if (child.pid) process.kill(-child.pid, "SIGTERM");
  } catch {
    child.kill("SIGTERM");
  }
}

const flows = new Map<string, Flow>();

function begin(provider: string, args: readonly string[], spawnTerminal: SpawnTerminal, onEvent: (flow: Flow, event: LoginEvent) => void): Flow {
  // A new login for the provider replaces one still open (a second tab, a page that came back).
  for (const flow of flows.values()) if (flow.provider === provider) flow.cancel();
  if (flows.size >= MAX_FLOWS) throw new LoginError("Too many logins are open. Finish or cancel one.", 429);
  const flow = new Flow(provider, spawnTerminal(args), onEvent);
  flows.set(flow.token, flow);
  void flow.done.then(() => flows.delete(flow.token));
  return flow;
}

/**
 * An account sign-in (`pi auth login <provider>`), its events sent to the page as they come; ends with success,
 * error or cancelled. `signal` (the page went away) cancels it.
 */
export function startAccountLogin(provider: string, spawnTerminal: SpawnTerminal, send: (event: PageEvent) => void, signal: AbortSignal): Promise<PageEvent> {
  const flow = begin(provider, ["auth", "login", provider], spawnTerminal, (current, event) => {
    if (event.type === "auth") send({ ...event, token: current.token });
    else if (event.type === "device_code") send({ ...event, intervalSeconds: null, expiresInSeconds: null });
    else if (event.type === "prompt" && !event.afterAuth) send({ type: "prompt_request", message: event.message, placeholder: event.placeholder, token: current.token });
    else if (event.type === "select") send({ type: "select_request", message: event.message, options: event.options, token: current.token });
    else if (event.type === "progress") send({ type: "progress", message: current.mask(event.message) });
  });
  if (signal.aborted) flow.cancel();
  signal.addEventListener("abort", () => flow.cancel(), { once: true });
  return flow.done;
}

/** The page's answer to the open question of the login with this token. */
export function answerLogin(provider: string, token: string, code: string): void {
  const flow = flows.get(token);
  if (!flow?.active) throw new LoginError("No pending login for this token.", 404);
  if (flow.provider !== provider) throw new LoginError("The token does not match the provider.", 400);
  flow.answer(code);
}

/** Saves an API key with `pi auth login <provider> --api-key`: the key goes into pi's hidden prompt; a choice of method takes the API key; anything else pi asks fails the save. */
export async function saveApiKey(provider: string, apiKey: string, spawnTerminal: SpawnTerminal): Promise<{ ok: true } | { ok: false; message: string }> {
  let typed = false;
  let failure: string | undefined;
  const flow = begin(provider, ["auth", "login", provider, "--api-key"], spawnTerminal, (current, event) => {
    try {
      if (event.type === "select") {
        const option = event.options.find((o) => /\b(api key|bearer token)\b/i.test(o.label));
        if (!option) throw new LoginError(`${provider} needs a setup step this page cannot answer. Run "pi auth login ${provider} --api-key" in a terminal.`, 400);
        current.answer(option.id);
      } else if (event.type === "prompt" && !typed) {
        typed = true;
        current.answer(apiKey, true);
      } else if (event.type === "prompt" || event.type === "auth" || event.type === "device_code") {
        throw new LoginError(`${provider} needs more settings than an API key. Run "pi auth login ${provider} --api-key" in a terminal.`, 400);
      }
    } catch (error) {
      failure = error instanceof LoginError ? error.message : "The API key could not be saved.";
      current.cancel();
    }
  });
  const end = await flow.done;
  if (failure) return { ok: false, message: failure };
  if (end.type === "success") return { ok: true };
  return { ok: false, message: end.type === "error" ? end.message : "The API key was not saved." };
}

/** Stops every login (server shutdown, tests). */
export function cancelAllLogins(): void {
  for (const flow of flows.values()) flow.cancel();
}
