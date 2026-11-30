// A bot token from @BotFather.

/** @type {import("../../../packages/workflow-sdk/src/types").CredentialTypeModule} */
const telegramApi = {
  apiVersion: 1,
  name: "api",
  displayName: "Telegram bot",
  description: "The token @BotFather gave the bot",
  documentationUrl: "https://core.telegram.org/bots/tutorial#obtain-your-bot-token",
  properties: [
    { name: "token", displayName: "Bot token", type: "string", default: "", required: true, typeOptions: { password: true }, placeholder: "123456:ABC-DEF…" },
    { name: "server", displayName: "Bot API server", type: "string", default: "https://api.telegram.org" },
  ],
  authenticate(data, request) {
    const server = String(data.server || "https://api.telegram.org").replace(/\/+$/, "");
    const method = request.url.replace(/^https:\/\/telegram\.invalid\//, "");
    if (method === request.url) return request;
    // getFile paths download from <server>/file/bot<token>/<path>.
    if (method.startsWith("file/")) return { ...request, url: `${server}/file/bot${data.token}/${method.slice(5)}` };
    return { ...request, url: `${server}/bot${data.token}/${method}` };
  },
  test: async (_data, ctx) => {
    const answer = await ctx.httpRequest({ method: "POST", url: "https://telegram.invalid/getMe", ignoreHttpStatusErrors: true });
    return answer && answer.ok ? { ok: true, message: `Bot @${answer.result.username}` } : { ok: false, message: answer?.description ?? "Telegram refused the token" };
  },
};

export default telegramApi;
