// The Git node (05 §4): status, diff, log and the common writes of a repository in an allowed folder.

import { classifyGitStatus, parseGitPorcelainV1, runGit } from "@pi2web/git";
import { WorkflowError } from "../errors.ts";
import type { ExecuteContext, NodeType } from "../node-types.ts";
import type { Item } from "../types.ts";
import { folder, limitText, withItem } from "./action-helpers.ts";

/**
 * Git configuration for an HTTPS token: an `Authorization` header through `GIT_CONFIG_*`, so the
 * token is neither in the command line (visible in `ps`) nor written to the repository's config.
 */
export function gitAuthEnvironment(auth: { user?: unknown; token?: unknown } | undefined, base: NodeJS.ProcessEnv): Record<string, string> {
  const token = typeof auth?.token === "string" ? auth.token : "";
  if (!token) return {};
  const user = typeof auth?.user === "string" && auth.user ? auth.user : "x-access-token";
  const index = Math.max(0, Number(base.GIT_CONFIG_COUNT) || 0);
  return {
    GIT_CONFIG_COUNT: String(index + 1),
    [`GIT_CONFIG_KEY_${index}`]: "http.extraHeader",
    [`GIT_CONFIG_VALUE_${index}`]: `Authorization: Basic ${Buffer.from(`${user}:${token}`).toString("base64")}`,
  };
}

/** Hardened like every git call of Pi2Web (S5): the repository's hooks, fsmonitor and filters do not run. */
async function git(ctx: ExecuteContext, cwd: string, args: string[], auth?: { user?: unknown; token?: unknown }): Promise<string> {
  try {
    return await runGit(cwd, args, { env: gitAuthEnvironment(auth, {}), filters: true, timeoutMs: 120_000, maxBuffer: 16 * 1024 * 1024, signal: ctx.signal });
  } catch (error) {
    const failure = error as { stderr?: string; message?: string };
    throw new WorkflowError("git_failed", `git ${args[0]} failed: ${(failure.stderr || failure.message || "").trim().split("\n").slice(-3).join(" ")}`);
  }
}

export const gitNode: NodeType = {
  apiVersion: 1,
  name: "git",
  displayName: "Git",
  description: "Status, diff, log, add, commit, push, pull, branches and tags of a repository",
  icon: "builtin:git",
  group: ["action"],
  aliases: ["commit", "push", "branch", "repository"],
  versions: [1],
  defaultVersion: 1,
  inputs: [{ type: "main" }],
  outputs: [{ type: "main" }],
  sideEffects: true,
  properties: [
    { name: "repository", displayName: "Repository", type: "string", default: "", required: true, typeOptions: { loadOptionsMethod: "projects" } },
    { name: "operation", displayName: "Operation", type: "options", default: "status", noDataExpression: true, options: [
      { name: "Status", value: "status" }, { name: "Diff", value: "diff" }, { name: "Log", value: "log" }, { name: "Add", value: "add" },
      { name: "Commit", value: "commit" }, { name: "Push", value: "push" }, { name: "Pull", value: "pull" },
      { name: "Create branch", value: "createBranch" }, { name: "Checkout", value: "checkout" }, { name: "Tag", value: "tag" },
    ] },
    { name: "paths", displayName: "Paths", type: "string", default: ".", displayOptions: { show: { operation: ["add", "diff"] } } },
    { name: "staged", displayName: "Staged changes", type: "boolean", default: false, displayOptions: { show: { operation: ["diff"] } } },
    { name: "limit", displayName: "Entries", type: "number", default: 20, typeOptions: { minValue: 1, maxValue: 1000 }, displayOptions: { show: { operation: ["log"] } } },
    { name: "message", displayName: "Message", type: "string", default: "", displayOptions: { show: { operation: ["commit", "tag"] } } },
    { name: "all", displayName: "Commit all tracked changes", type: "boolean", default: false, displayOptions: { show: { operation: ["commit"] } } },
    { name: "branch", displayName: "Branch", type: "string", default: "", displayOptions: { show: { operation: ["push", "pull", "createBranch", "checkout"] } } },
    { name: "remote", displayName: "Remote", type: "string", default: "origin", displayOptions: { show: { operation: ["push", "pull"] } } },
    { name: "tagName", displayName: "Tag", type: "string", default: "", displayOptions: { show: { operation: ["tag"] } } },
    { name: "authentication", displayName: "Authentication", type: "options", default: "none", noDataExpression: true, displayOptions: { show: { operation: ["push", "pull"] } }, options: [
      { name: "The environment's Git login", value: "none" },
      { name: "Token (HTTPS)", value: "gitToken" },
    ] },
  ],
  credentials: [{ name: "gitToken", required: true, displayOptions: { show: { authentication: ["gitToken"], operation: ["push", "pull"] } } }],
  async execute(ctx) {
    const input = ctx.getInputData();
    const items = input.length ? input : [{ json: {} }];
    const output: Item[] = [];
    for (const itemIndex of items.keys()) {
      output.push(await withItem(itemIndex, async () => {
        const cwd = await folder(ctx, ctx.getNodeParameter("repository", itemIndex, ""), "The repository");
        const operation = ctx.getNodeParameter<string>("operation", itemIndex, "status");
        const text = (name: string) => String(ctx.getNodeParameter(name, itemIndex, "") ?? "").trim();
        const ref = (name: string, label: string) => {
          const value = text(name);
          if (!value) throw new WorkflowError("invalid_parameter", `${label} is required`);
          if (value.startsWith("-")) throw new WorkflowError("invalid_parameter", `${label} may not start with "-"`);
          return value;
        };
        let json: Record<string, unknown>;
        switch (operation) {
          case "status": {
            const branch = (await git(ctx, cwd, ["branch", "--show-current"])).trim();
            const files = parseGitPorcelainV1(await git(ctx, cwd, ["status", "--porcelain=v1", "-z", "--untracked-files=all"])).map((entry) => ({ path: entry.path, ...classifyGitStatus(entry) }));
            json = { branch, clean: files.length === 0, files };
            break;
          }
          case "diff": {
            const paths = text("paths") || ".";
            json = { diff: limitText(await git(ctx, cwd, ["diff", ...(ctx.getNodeParameter<boolean>("staged", itemIndex, false) ? ["--cached"] : []), "--", ...paths.split(/\s+/).filter(Boolean)])) };
            break;
          }
          case "log": {
            const limit = Math.min(1000, Math.max(1, Math.floor(Number(ctx.getNodeParameter<number>("limit", itemIndex, 20))) || 20));
            const raw = await git(ctx, cwd, ["log", `-n${limit}`, "--format=%H%x1f%an%x1f%ae%x1f%aI%x1f%s%x1e"]);
            json = { commits: raw.split("\u001e").map((entry) => entry.trim()).filter(Boolean).map((entry) => {
              const [sha, author, email, date, subject] = entry.split("\u001f");
              return { sha, author, email, date, subject };
            }) };
            break;
          }
          case "add":
            await git(ctx, cwd, ["add", "--", ...(text("paths") || ".").split(/\s+/).filter(Boolean)]);
            json = { added: true };
            break;
          case "commit": {
            const message = text("message");
            if (!message) throw new WorkflowError("invalid_parameter", "The commit message is required");
            await git(ctx, cwd, ["commit", ...(ctx.getNodeParameter<boolean>("all", itemIndex, false) ? ["-a"] : []), "-m", message]);
            json = { sha: (await git(ctx, cwd, ["rev-parse", "HEAD"])).trim(), message };
            break;
          }
          case "push":
          case "pull": {
            const remote = text("remote") || "origin";
            if (remote.startsWith("-")) throw new WorkflowError("invalid_parameter", "The remote may not start with \"-\"");
            const branch = text("branch");
            if (branch.startsWith("-")) throw new WorkflowError("invalid_parameter", "The branch may not start with \"-\"");
            const auth = ctx.getNodeParameter<string>("authentication", itemIndex, "none") === "gitToken" ? await ctx.getCredentials<{ user?: string; token?: string }>("gitToken") : undefined;
            const result = await git(ctx, cwd, [operation, remote, ...(branch ? [branch] : [])], auth);
            json = { [operation === "push" ? "pushed" : "pulled"]: true, output: result.trim() };
            break;
          }
          case "createBranch":
            await git(ctx, cwd, ["checkout", "-b", ref("branch", "The branch")]);
            json = { branch: text("branch") };
            break;
          case "checkout":
            await git(ctx, cwd, ["checkout", ref("branch", "The branch")]);
            json = { branch: text("branch") };
            break;
          case "tag": {
            const tag = ref("tagName", "The tag");
            const message = text("message");
            await git(ctx, cwd, message ? ["tag", "-a", tag, "-m", message] : ["tag", tag]);
            json = { tag };
            break;
          }
          default:
            throw new WorkflowError("invalid_parameter", `Unknown operation "${operation}"`);
        }
        return { json, pairedItem: { item: itemIndex } };
      }));
    }
    return [output];
  },
};
