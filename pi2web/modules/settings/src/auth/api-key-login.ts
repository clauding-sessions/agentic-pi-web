// Settings › Models' API key form: `pi auth login <provider> --api-key`, with
// pi's questions answered from the form, as Pi Web answered the provider's
// login: the key-type selection takes the API key (or bearer token) option,
// a URL question takes the server URL (llama.cpp), the first other question
// takes the key (blank for llama.cpp's optional one). Anything else needs
// the account sign-in and fails.
import { answerLogin, LoginFlow, type LoginStart } from "./login-flow.ts";

export interface ApiKeyLogin extends Pick<LoginStart, "provider" | "spawn" | "path" | "timeoutMs" | "onExit"> {
  apiKey: string;
  serverUrl?: string;
}

export type ApiKeyLoginResult = { ok: true } | { ok: false; message: string };

const NEEDS_MORE = "This provider asks for more than an API key; sign in with its account instead.";

export function loginWithApiKey(login: ApiKeyLogin): Promise<ApiKeyLoginResult> {
  return new Promise((resolve) => {
    let flow: LoginFlow | undefined;
    let keySent = false;
    let settled = false;
    const settle = (result: ApiKeyLoginResult): void => {
      if (settled) return;
      settled = true;
      resolve(result);
    };
    const fail = (message: string): void => {
      settle({ ok: false, message });
      flow?.cancel({ type: "error", message });
    };
    const answer = (token: string, value: string): void => {
      if (answerLogin(login.provider, token, value) !== "ok") fail("pi did not take the answer.");
    };
    void LoginFlow.begin({
      ...login,
      apiKey: true,
      onEvent(event) {
        switch (event.type) {
          case "select_request": {
            const option = event.options.find((o) => /\bapi key\b|\bbearer token\b/i.test(o.label));
            if (option) answer(event.token, option.id);
            else fail(NEEDS_MORE);
            return;
          }
          case "prompt_request":
            if (login.serverUrl !== undefined && /\burl\b/i.test(event.message)) {
              answer(event.token, login.serverUrl);
            } else if (!keySent) {
              keySent = true;
              answer(event.token, login.apiKey);
            } else {
              fail(NEEDS_MORE);
            }
            return;
          case "auth":
          case "device_code":
            fail(NEEDS_MORE);
            return;
          case "success":
            settle({ ok: true });
            return;
          case "error":
            settle({ ok: false, message: event.message });
            return;
          case "cancelled":
            settle({ ok: false, message: "The sign-in was cancelled." });
            return;
          case "progress":
            return;
        }
      },
    }).then((started) => {
      flow = started;
      if (settled) started.cancel();
    });
  });
}
