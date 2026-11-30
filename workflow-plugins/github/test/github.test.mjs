// The GitHub plugin against a fake API (the harness answers ctx.helpers.httpRequest).
import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { interopDefault: true });
const { runNode, runTrigger } = await jiti.import("../../../packages/workflow-sdk/src/index.ts");
const github = (await import("../nodes/github.node.js")).default;
const githubTrigger = (await import("../nodes/github-trigger.node.js")).default;
const credentials = { "github.api": { token: "ghp_secret", server: "https://api.github.com" } };

test("issues: create, list without pull requests, paging; files: update with the old sha", async () => {
  const calls = [];
  const httpRequest = async (options) => {
    calls.push(options);
    assert.equal(options.credential, "github.api");
    const url = new URL(options.url);
    if (options.method === "POST" && url.pathname === "/repos/octo/hello/issues") return { number: 7, ...options.body };
    if (options.method === "GET" && url.pathname === "/repos/octo/hello/issues") {
      const page = Number(options.qs.page);
      if (page === 1) return [{ number: 1 }, { number: 2, pull_request: {} }];
      return [];
    }
    if (url.pathname === "/repos/octo/hello/contents/docs/a%20b.md" && options.method === "GET") return { statusCode: 200, body: { sha: "old-sha" }, headers: {} };
    if (url.pathname === "/repos/octo/hello/contents/docs/a%20b.md" && options.method === "PUT") return { content: { sha: "new-sha" }, commit: { sha: "c1" } };
    throw new Error(`unexpected ${options.method} ${options.url}`);
  };
  let out = await runNode(github, { credentials, httpRequest, parameters: { resource: "issue", operation: "create", owner: "octo", repository: "hello", title: "={{ $json.t }}", body: "Body", labels: "bug, triage" }, items: [{ json: { t: "Crash" } }] });
  assert.deepEqual(out.output[0][0].json, { number: 7, title: "Crash", body: "Body", labels: ["bug", "triage"] });
  out = await runNode(github, { credentials, httpRequest, parameters: { resource: "issue", operation: "list", owner: "octo", repository: "hello", limit: 2 } });
  assert.deepEqual(out.output[0].map((item) => item.json.number), [1]);
  out = await runNode(github, { credentials, httpRequest, parameters: { resource: "file", operation: "put", owner: "octo", repository: "hello", path: "docs/a b.md", content: "hi", ref: "main" } });
  assert.deepEqual(out.output[0][0].json, { path: "docs/a b.md", sha: "new-sha", commit: "c1", created: false });
  const put = calls.find((call) => call.method === "PUT");
  assert.equal(put.body.sha, "old-sha");
  assert.equal(put.body.branch, "main");
  assert.equal(Buffer.from(put.body.content, "base64").toString(), "hi");
  assert.equal(put.headers["X-GitHub-Api-Version"], "2022-11-28");
});

test("GitHub Trigger: the first poll sets the cursor, then new events of the chosen kinds fire; 304 costs nothing", async () => {
  let feed = [{ id: "100", type: "PushEvent" }];
  let etagSeen;
  const httpRequest = async (options) => {
    etagSeen = options.headers["If-None-Match"];
    if (etagSeen === "\"e2\"") return { statusCode: 304, headers: {}, body: "" };
    return { statusCode: 200, headers: { etag: feed.length > 1 ? "\"e2\"" : "\"e1\"" }, body: feed };
  };
  const run = await runTrigger(githubTrigger, { credentials, httpRequest, parameters: { owner: "octo", repository: "hello", events: ["IssuesEvent", "PushEvent"] } });
  assert.equal(run.emitted.length, 0);
  feed = [{ id: "103", type: "WatchEvent" }, { id: "102", type: "IssuesEvent" }, { id: "101", type: "PushEvent" }, { id: "100", type: "PushEvent" }];
  run.fireScheduled();
  for (let attempt = 0; attempt < 50 && run.emitted.length < 2; attempt++) await new Promise((resolve) => setTimeout(resolve, 10));
  assert.deepEqual(run.emitted.map((entry) => entry.items[0].json.id), ["101", "102"]);
  assert.equal(etagSeen, "\"e1\"");
  run.fireScheduled();
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(etagSeen, "\"e2\"");
  assert.equal(run.emitted.length, 2);
  await run.deactivate();
});
