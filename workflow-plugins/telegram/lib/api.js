// The Bot API: nodes call `https://telegram.invalid/<method>`; the credential's authenticate()
// turns it into <server>/bot<token>/<method>, so the token never passes through a node.

export const CREDENTIAL = "telegram.api";

export function methodUrl(method) {
  return `https://telegram.invalid/${method}`;
}

/**
 * Calls a Bot API method with `{ body }` (JSON) or `{ formData }` (files); an `ok: false` answer
 * becomes an error with Telegram's description.
 */
export async function callBot(http, method, payload = {}, extra = {}) {
  const response = await http({ method: "POST", url: methodUrl(method), credential: CREDENTIAL, returnFullResponse: true, ignoreHttpStatusErrors: true, ...payload, ...extra });
  const answer = response.body;
  if (!answer || answer.ok !== true) {
    const description = answer && typeof answer.description === "string" ? answer.description : `HTTP ${response.statusCode}`;
    const error = new Error(`Telegram ${method}: ${description}`);
    error.code = response.statusCode === 409 ? "telegram_conflict" : "telegram_error";
    throw error;
  }
  return answer.result;
}
