// GitHub through an OAuth app: enter its client id and secret, then Connect.

/** @type {import("../../../packages/workflow-sdk/src/types").CredentialTypeModule} */
const githubOAuth2 = {
  apiVersion: 1,
  name: "oauth2",
  displayName: "GitHub (OAuth2)",
  description: "An OAuth app of your GitHub account or organization",
  documentationUrl: "https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/creating-an-oauth-app",
  extends: ["oauth2"],
  oauth2: {
    authUrl: "https://github.com/login/oauth/authorize",
    accessTokenUrl: "https://github.com/login/oauth/access_token",
    scope: "repo",
    grantType: "authorizationCode",
  },
  properties: [
    { name: "clientId", displayName: "Client ID", type: "string", default: "", required: true },
    { name: "clientSecret", displayName: "Client secret", type: "string", default: "", required: true, typeOptions: { password: true } },
    { name: "server", displayName: "API URL", type: "string", default: "https://api.github.com" },
  ],
  test: async (_data, ctx) => {
    const user = await ctx.httpRequest({ url: "https://api.github.com/user", headers: { Accept: "application/vnd.github+json", "User-Agent": "pi-web-workflows" } });
    return { ok: true, message: `Signed in as ${user.login}` };
  },
};

export default githubOAuth2;
