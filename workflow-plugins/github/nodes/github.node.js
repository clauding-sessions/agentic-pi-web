// GitHub (P7, D11): issues, pull requests, comments, files, releases, Actions and issue search
// through the REST API, authenticated by Pi Web with the token or OAuth2 credential.

const HEADERS = { Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "pi-web-workflows" };

const show = (resource, operations) => ({ show: { resource: [resource], ...(operations ? { operation: operations } : {}) } });

const OPERATIONS = {
  issue: [
    { name: "Create", value: "create" }, { name: "Get", value: "get" }, { name: "Update", value: "update" },
    { name: "List", value: "list" }, { name: "Add comment", value: "comment" }, { name: "Search", value: "search" },
  ],
  pullRequest: [
    { name: "Create", value: "create" }, { name: "Get", value: "get" }, { name: "List", value: "list" },
    { name: "Add comment", value: "comment" }, { name: "Merge", value: "merge" },
  ],
  file: [{ name: "Get", value: "get" }, { name: "Create or update", value: "put" }],
  release: [{ name: "Create", value: "create" }, { name: "List", value: "list" }],
  workflow: [{ name: "Run (workflow_dispatch)", value: "dispatch" }, { name: "List runs", value: "runs" }],
};

function operationProperty(resource) {
  return { name: "operation", displayName: "Operation", type: "options", default: OPERATIONS[resource][0].value, noDataExpression: true, displayOptions: show(resource), options: OPERATIONS[resource] };
}

const list = (value) => String(value ?? "").split(",").map((entry) => entry.trim()).filter(Boolean);

function fail(message, itemIndex, code = "invalid_parameter") {
  return Object.assign(new Error(message), { code, itemIndex });
}

/** @type {import("../../../packages/workflow-sdk/src/types").NodeType} */
const github = {
  apiVersion: 1,
  name: "github",
  displayName: "GitHub",
  description: "Issues, pull requests, comments, files, releases and Actions on GitHub",
  icon: "builtin:git",
  group: ["action"],
  aliases: ["github", "issue", "pull request", "pr", "release", "actions", "repository"],
  versions: [1],
  defaultVersion: 1,
  inputs: [{ type: "main" }],
  outputs: [{ type: "main" }],
  sideEffects: true,
  credentials: [
    { name: "github.api", required: true, displayOptions: { show: { authentication: ["token"] } } },
    { name: "github.oauth2", required: true, displayOptions: { show: { authentication: ["oauth2"] } } },
  ],
  properties: [
    { name: "authentication", displayName: "Authentication", type: "options", default: "token", noDataExpression: true, options: [{ name: "Token", value: "token" }, { name: "OAuth2", value: "oauth2" }] },
    { name: "resource", displayName: "Resource", type: "options", default: "issue", noDataExpression: true, options: [
      { name: "Issue", value: "issue" }, { name: "Pull request", value: "pullRequest" }, { name: "File", value: "file" },
      { name: "Release", value: "release" }, { name: "Actions workflow", value: "workflow" },
    ] },
    ...Object.keys(OPERATIONS).map(operationProperty),
    { name: "owner", displayName: "Owner", type: "string", default: "", required: true, placeholder: "octocat", displayOptions: { hide: { operation: ["search"] } } },
    { name: "repository", displayName: "Repository", type: "string", default: "", required: true, placeholder: "hello-world", displayOptions: { hide: { operation: ["search"] } } },
    { name: "number", displayName: "Number", type: "number", default: 1, displayOptions: { show: { resource: ["issue", "pullRequest"], operation: ["get", "update", "comment", "merge"] } } },
    { name: "title", displayName: "Title", type: "string", default: "", displayOptions: { show: { resource: ["issue", "pullRequest", "release"], operation: ["create", "update"] } } },
    { name: "body", displayName: "Body", type: "string", default: "", typeOptions: { rows: 6 }, displayOptions: { show: { operation: ["create", "update", "comment"] }, hide: { resource: ["file", "workflow"] } } },
    { name: "labels", displayName: "Labels", type: "string", default: "", placeholder: "bug, triage", displayOptions: { show: { resource: ["issue"], operation: ["create", "update", "list"] } } },
    { name: "assignees", displayName: "Assignees", type: "string", default: "", displayOptions: { show: { resource: ["issue"], operation: ["create", "update"] } } },
    { name: "state", displayName: "State", type: "options", default: "open", displayOptions: { show: { resource: ["issue", "pullRequest"], operation: ["list", "update"] } }, options: [
      { name: "Open", value: "open" }, { name: "Closed", value: "closed" }, { name: "All (list)", value: "all" },
    ] },
    { name: "head", displayName: "Head branch", type: "string", default: "", displayOptions: show("pullRequest", ["create"]) },
    { name: "base", displayName: "Base branch", type: "string", default: "main", displayOptions: show("pullRequest", ["create"]) },
    { name: "mergeMethod", displayName: "Merge method", type: "options", default: "merge", displayOptions: show("pullRequest", ["merge"]), options: [
      { name: "Merge commit", value: "merge" }, { name: "Squash", value: "squash" }, { name: "Rebase", value: "rebase" },
    ] },
    { name: "path", displayName: "File path", type: "string", default: "", placeholder: "docs/README.md", displayOptions: show("file") },
    { name: "ref", displayName: "Branch, tag or commit", type: "string", default: "", displayOptions: { show: { resource: ["file", "workflow"], operation: ["get", "put", "dispatch"] } } },
    { name: "content", displayName: "Content", type: "string", default: "", typeOptions: { rows: 8 }, displayOptions: show("file", ["put"]) },
    { name: "commitMessage", displayName: "Commit message", type: "string", default: "", displayOptions: show("file", ["put"]) },
    { name: "tagName", displayName: "Tag", type: "string", default: "", displayOptions: show("release", ["create"]) },
    { name: "draft", displayName: "Draft", type: "boolean", default: false, displayOptions: show("release", ["create"]) },
    { name: "prerelease", displayName: "Pre-release", type: "boolean", default: false, displayOptions: show("release", ["create"]) },
    { name: "generateNotes", displayName: "Generate release notes", type: "boolean", default: false, displayOptions: show("release", ["create"]) },
    { name: "workflowId", displayName: "Workflow file or id", type: "string", default: "", placeholder: "deploy.yml", displayOptions: show("workflow") },
    { name: "inputs", displayName: "Inputs (JSON)", type: "json", default: "{}", displayOptions: show("workflow", ["dispatch"]) },
    { name: "query", displayName: "Search query", type: "string", default: "", placeholder: "repo:octocat/hello-world is:open label:bug", displayOptions: show("issue", ["search"]) },
    { name: "limit", displayName: "Max results", type: "number", default: 50, typeOptions: { minValue: 1, maxValue: 1000 }, displayOptions: { show: { operation: ["list", "search", "runs"] } } },
  ],
  async execute(ctx) {
    const authentication = ctx.getNodeParameter("authentication", 0, "token");
    const credential = authentication === "oauth2" ? "github.oauth2" : "github.api";
    const { server } = await ctx.getCredentials(credential);
    const api = String(server || "https://api.github.com").replace(/\/+$/, "");
    const call = (method, path, extra = {}) => ctx.helpers.httpRequest({ method, url: `${api}${path}`, headers: { ...HEADERS }, credential, ...extra });
    const paged = async (path, qs, limit, pick = (body) => body) => {
      const out = [];
      for (let page = 1; out.length < limit; page += 1) {
        const body = await call("GET", path, { qs: { ...qs, per_page: Math.min(100, limit), page } });
        const rows = pick(body) ?? [];
        out.push(...rows);
        if (rows.length < Math.min(100, limit)) break;
      }
      return out.slice(0, limit);
    };
    const input = ctx.getInputData();
    const items = input.length ? input : [{ json: {} }];
    const output = [];
    for (let itemIndex = 0; itemIndex < items.length; itemIndex += 1) {
      const param = (name, fallback) => ctx.getNodeParameter(name, itemIndex, fallback);
      const resource = param("resource", "issue");
      const operation = param("operation", OPERATIONS[resource]?.[0]?.value);
      const repo = () => {
        const owner = String(param("owner", "")).trim();
        const name = String(param("repository", "")).trim();
        if (!owner || !name) throw fail("Owner and repository are required", itemIndex);
        return `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`;
      };
      const limit = Math.max(1, Math.min(1000, Number(param("limit", 50)) || 50));
      let result;
      try {
        if (resource === "issue" && operation === "search") {
          const query = String(param("query", "")).trim();
          if (!query) throw fail("The search query is required", itemIndex);
          result = await paged("/search/issues", { q: query }, limit, (body) => body.items);
        } else if (resource === "issue" || resource === "pullRequest") {
          const kind = resource === "issue" ? "issues" : "pulls";
          const number = Number(param("number", 1));
          if (operation === "create") {
            result = await call("POST", `${repo()}/${kind}`, { body: resource === "issue"
              ? { title: param("title", ""), body: param("body", ""), ...(list(param("labels", "")).length ? { labels: list(param("labels", "")) } : {}), ...(list(param("assignees", "")).length ? { assignees: list(param("assignees", "")) } : {}) }
              : { title: param("title", ""), body: param("body", ""), head: param("head", ""), base: param("base", "main") } });
          } else if (operation === "get") {
            result = await call("GET", `${repo()}/${kind}/${number}`);
          } else if (operation === "update") {
            const body = {};
            if (param("title", "")) body.title = param("title", "");
            if (param("body", "")) body.body = param("body", "");
            if (param("state", "open") !== "all") body.state = param("state", "open");
            if (list(param("labels", "")).length) body.labels = list(param("labels", ""));
            if (list(param("assignees", "")).length) body.assignees = list(param("assignees", ""));
            result = await call("PATCH", `${repo()}/issues/${number}`, { body });
          } else if (operation === "list") {
            const rows = await paged(`${repo()}/${kind}`, { state: param("state", "open"), ...(resource === "issue" && list(param("labels", "")).length ? { labels: list(param("labels", "")).join(",") } : {}) }, limit);
            // The issues list contains pull requests too; GitHub marks them.
            result = resource === "issue" ? rows.filter((row) => !row.pull_request) : rows;
          } else if (operation === "comment") {
            result = await call("POST", `${repo()}/issues/${number}/comments`, { body: { body: param("body", "") } });
          } else if (operation === "merge") {
            result = await call("PUT", `${repo()}/pulls/${number}/merge`, { body: { merge_method: param("mergeMethod", "merge") } });
          }
        } else if (resource === "file") {
          const path = String(param("path", "")).replace(/^\/+/, "");
          if (!path) throw fail("The file path is required", itemIndex);
          const encoded = path.split("/").map(encodeURIComponent).join("/");
          const ref = String(param("ref", "")).trim();
          if (operation === "get") {
            const file = await call("GET", `${repo()}/contents/${encoded}`, ref ? { qs: { ref } } : {});
            if (Array.isArray(file)) throw fail(`"${path}" is a folder`, itemIndex);
            const content = Buffer.from(String(file.content ?? ""), "base64");
            result = { path: file.path, sha: file.sha, size: file.size, content: content.toString("utf8"), url: file.html_url };
          } else {
            let sha;
            const existing = await call("GET", `${repo()}/contents/${encoded}`, { ...(ref ? { qs: { ref } } : {}), ignoreHttpStatusErrors: true, returnFullResponse: true });
            if (existing.statusCode === 200 && existing.body && !Array.isArray(existing.body)) sha = existing.body.sha;
            const response = await call("PUT", `${repo()}/contents/${encoded}`, { body: {
              message: String(param("commitMessage", "") || `Update ${path}`),
              content: Buffer.from(String(param("content", "")), "utf8").toString("base64"),
              ...(sha ? { sha } : {}),
              ...(ref ? { branch: ref } : {}),
            } });
            result = { path, sha: response.content?.sha, commit: response.commit?.sha, created: !sha };
          }
        } else if (resource === "release") {
          if (operation === "create") {
            if (!param("tagName", "")) throw fail("The tag is required", itemIndex);
            result = await call("POST", `${repo()}/releases`, { body: { tag_name: param("tagName", ""), name: param("title", "") || param("tagName", ""), body: param("body", ""), draft: param("draft", false), prerelease: param("prerelease", false), generate_release_notes: param("generateNotes", false) } });
          } else {
            result = await paged(`${repo()}/releases`, {}, limit);
          }
        } else if (resource === "workflow") {
          const workflowId = String(param("workflowId", "")).trim();
          if (!workflowId) throw fail("The workflow is required", itemIndex);
          if (operation === "dispatch") {
            let inputs = param("inputs", "{}");
            if (typeof inputs === "string") {
              try {
                inputs = JSON.parse(inputs || "{}");
              } catch {
                throw fail("Inputs are not valid JSON", itemIndex);
              }
            }
            await call("POST", `${repo()}/actions/workflows/${encodeURIComponent(workflowId)}/dispatches`, { body: { ref: String(param("ref", "") || "main"), inputs } });
            result = { dispatched: true, workflow: workflowId };
          } else {
            result = await paged(`${repo()}/actions/workflows/${encodeURIComponent(workflowId)}/runs`, {}, limit, (body) => body.workflow_runs);
          }
        }
      } catch (error) {
        if (error && typeof error === "object") error.itemIndex ??= itemIndex;
        throw error;
      }
      if (Array.isArray(result)) for (const row of result) output.push({ json: row, pairedItem: { item: itemIndex } });
      else output.push({ json: result ?? {}, pairedItem: { item: itemIndex } });
    }
    return [output];
  },
};

export default github;
