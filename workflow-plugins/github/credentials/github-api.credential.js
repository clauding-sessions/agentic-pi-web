// A GitHub token (fine-grained or classic); GitHub Enterprise through the API URL.

/** @type {import("../../../packages/workflow-sdk/src/types").CredentialTypeModule} */
const githubApi = {
  apiVersion: 1,
  name: "api",
  displayName: "GitHub (token)",
  description: "A personal access token",
  documentationUrl: "https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens",
  properties: [
    { name: "token", displayName: "Token", type: "string", default: "", required: true, typeOptions: { password: true } },
    { name: "server", displayName: "API URL", type: "string", default: "https://api.github.com" },
  ],
  authenticate(data, request) {
    return { ...request, headers: { ...(request.headers ?? {}), Authorization: `Bearer ${data.token}` } };
  },
  test: async (data, ctx) => {
    const user = await ctx.httpRequest({ url: `${String(data.server || "https://api.github.com").replace(/\/+$/, "")}/user`, headers: { Accept: "application/vnd.github+json", "User-Agent": "pi-web-workflows" } });
    return { ok: true, message: `Signed in as ${user.login}` };
  },
};

export default githubApi;
