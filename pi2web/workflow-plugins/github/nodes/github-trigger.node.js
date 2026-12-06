// GitHub Trigger (P7, D11): polls a repository's events (with ETag, so an unchanged feed costs no
// rate limit) and starts one execution per new event of the chosen kinds. Needs no public URL.
// Only events after the activation fire; the cursor is the newest event id.

const HEADERS = { Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "pi-web-workflows" };

const EVENT_TYPES = [
  { name: "Push", value: "PushEvent" },
  { name: "Issue opened, closed …", value: "IssuesEvent" },
  { name: "Issue or PR comment", value: "IssueCommentEvent" },
  { name: "Pull request", value: "PullRequestEvent" },
  { name: "Pull request review", value: "PullRequestReviewEvent" },
  { name: "Release", value: "ReleaseEvent" },
  { name: "Branch or tag created", value: "CreateEvent" },
  { name: "Star", value: "WatchEvent" },
  { name: "Fork", value: "ForkEvent" },
];

/** New events in the feed (newest first from GitHub) after `lastId`, oldest first. */
export function newEvents(feed, lastId, types) {
  const wanted = new Set(types);
  const fresh = [];
  for (const event of feed) {
    if (lastId && BigInt(event.id) <= BigInt(lastId)) continue;
    if (wanted.size && !wanted.has(event.type)) continue;
    fresh.push(event);
  }
  return fresh.sort((left, right) => (BigInt(left.id) < BigInt(right.id) ? -1 : 1));
}

/** @type {import("../../../packages/workflow-sdk/src/types").NodeType} */
const githubTrigger = {
  apiVersion: 1,
  name: "trigger",
  displayName: "GitHub Trigger",
  description: "Starts the workflow on pushes, issues, pull requests, releases … of a repository",
  icon: "builtin:git",
  group: ["trigger"],
  // Issues and comments come from anyone who can open them: agents behind it work read-only unless their node says otherwise.
  publicInput: true,
  aliases: ["github", "push", "issue opened", "pull request", "release"],
  versions: [1],
  defaultVersion: 1,
  inputs: [],
  outputs: [{ type: "main" }],
  credentials: [
    { name: "github.api", required: true, displayOptions: { show: { authentication: ["token"] } } },
    { name: "github.oauth2", required: true, displayOptions: { show: { authentication: ["oauth2"] } } },
  ],
  properties: [
    { name: "authentication", displayName: "Authentication", type: "options", default: "token", noDataExpression: true, options: [{ name: "Token", value: "token" }, { name: "OAuth2", value: "oauth2" }] },
    { name: "owner", displayName: "Owner", type: "string", default: "", required: true, noDataExpression: true },
    { name: "repository", displayName: "Repository", type: "string", default: "", required: true, noDataExpression: true },
    { name: "events", displayName: "Events", type: "multiOptions", default: ["PushEvent", "IssuesEvent", "PullRequestEvent"], options: EVENT_TYPES },
    { name: "intervalMinutes", displayName: "Check every (minutes)", type: "number", default: 1, typeOptions: { minValue: 1 } },
  ],
  trigger: {
    async manualTrigger() {
      return [{ json: { id: "1", type: "IssuesEvent", actor: { login: "octocat" }, repo: { name: "octocat/hello-world" }, payload: { action: "opened", issue: { number: 1, title: "Example" } }, created_at: new Date().toISOString() } }];
    },
    async activate(ctx) {
      const authentication = ctx.getNodeParameter("authentication", "token");
      const credential = authentication === "oauth2" ? "github.oauth2" : "github.api";
      const { server } = await ctx.getCredentials(credential);
      const api = String(server || "https://api.github.com").replace(/\/+$/, "");
      const owner = String(ctx.getNodeParameter("owner", "")).trim();
      const repository = String(ctx.getNodeParameter("repository", "")).trim();
      if (!owner || !repository) throw Object.assign(new Error("Owner and repository are required"), { code: "invalid_parameter" });
      const types = [].concat(ctx.getNodeParameter("events", []) ?? []);
      const intervalMs = Math.max(1, Number(ctx.getNodeParameter("intervalMinutes", 1)) || 1) * 60_000;
      const url = `${api}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repository)}/events`;
      let stopped = false;

      const poll = async () => {
        const cursor = ctx.getState().cursor ?? {};
        const response = await ctx.helpers.httpRequest({
          url,
          qs: { per_page: 100 },
          headers: { ...HEADERS, ...(cursor.etag ? { "If-None-Match": cursor.etag } : {}) },
          credential,
          returnFullResponse: true,
          ignoreHttpStatusErrors: true,
        });
        if (response.statusCode === 304) return;
        if (response.statusCode >= 400) throw new Error(`GitHub answered ${response.statusCode}: ${JSON.stringify(response.body).slice(0, 300)}`);
        const feed = Array.isArray(response.body) ? response.body : [];
        const newest = feed.reduce((max, event) => (!max || BigInt(event.id) > BigInt(max) ? event.id : max), cursor.lastId);
        // The first poll only sets the cursor: history does not fire.
        if (cursor.lastId === undefined) {
          ctx.setState({ cursor: { lastId: newest ?? "0", etag: response.headers.etag } });
          return;
        }
        for (const event of newEvents(feed, cursor.lastId, types)) {
          await ctx.emit([{ json: event }], { dedupeKey: `github:${event.id}` });
        }
        ctx.setState({ cursor: { lastId: newest ?? cursor.lastId, etag: response.headers.etag } });
      };

      const loop = () => {
        if (stopped || ctx.signal.aborted) return;
        void poll()
          .catch((error) => ctx.logger.warn(`GitHub poll failed: ${error instanceof Error ? error.message : String(error)}`))
          .finally(() => {
            if (!stopped && !ctx.signal.aborted) ctx.schedule(new Date(Date.now() + intervalMs), loop);
          });
      };
      await poll();
      ctx.schedule(new Date(Date.now() + intervalMs), loop);
      return {
        deactivate() {
          stopped = true;
        },
      };
    },
  },
};

export default githubTrigger;
