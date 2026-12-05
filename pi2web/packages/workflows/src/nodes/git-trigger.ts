// Git Trigger (07-triggers.md §9): polls a repository's refs and starts a workflow for new
// commits, branches and tags.
import { isAbsolute, matchesGlob } from "node:path";
import { runGit } from "@pi2web/git";
import { WorkflowError } from "../errors.ts";
import type { NodeType } from "../node-types.ts";
import type { Item } from "../types.ts";
import { listParam } from "../parameters.ts";

/** Hardened (S5): a watched repository's hooks, fsmonitor and filters never run. */
async function git(cwd: string, args: string[], timeoutMs = 60_000): Promise<string> {
  try {
    return await runGit(cwd, args, { timeoutMs, maxBuffer: 16 * 1024 * 1024 });
  } catch (error) {
    const stderr = (error as { stderr?: string }).stderr || (error instanceof Error ? error.message : "");
    throw new WorkflowError("git_failed", `git ${args[0]} failed: ${stderr.trim().slice(0, 500)}`);
  }
}

type RefMap = Record<string, string>;

async function readRefs(repository: string, source: "local" | "remote", remote: string): Promise<RefMap> {
  const patterns = source === "local" ? ["refs/heads", "refs/tags"] : [`refs/remotes/${remote}`, "refs/tags"];
  const output = await git(repository, ["for-each-ref", "--format=%(refname) %(objectname)", ...patterns]);
  const refs: RefMap = {};
  for (const line of output.split("\n")) {
    const [ref, sha] = line.trim().split(" ");
    if (ref && sha && !ref.endsWith("/HEAD")) refs[ref] = sha;
  }
  return refs;
}

function branchName(ref: string, source: "local" | "remote", remote: string): string | undefined {
  const prefix = source === "local" ? "refs/heads/" : `refs/remotes/${remote}/`;
  return ref.startsWith(prefix) ? ref.slice(prefix.length) : undefined;
}

export interface GitCommit {
  sha: string;
  author: string;
  date: string;
  message: string;
  files: string[];
}

export async function commitsBetween(repository: string, from: string | undefined, to: string, limit = 100): Promise<GitCommit[]> {
  const range = from ? `${from}..${to}` : to;
  const output = await git(repository, ["log", `--max-count=${limit}`, "--name-only", "--format=%x1e%H%x1f%an <%ae>%x1f%aI%x1f%s", range]);
  return output.split("\x1e").map((block) => block.trim()).filter(Boolean).map((block) => {
    const [head = "", ...files] = block.split("\n");
    const [sha = "", author = "", date = "", message = ""] = head.split("\x1f");
    return { sha, author, date, message, files: files.map((file) => file.trim()).filter(Boolean) };
  });
}

export async function diffRefs(
  repository: string,
  previous: RefMap,
  current: RefMap,
  options: { source: "local" | "remote"; remote: string; branches: string; events: Set<string> },
): Promise<{ items: Item[]; truncated: boolean }> {
  const items: Item[] = [];
  let truncated = false;
  for (const [ref, sha] of Object.entries(current)) {
    const before = previous[ref];
    if (before === sha) continue;
    if (ref.startsWith("refs/tags/")) {
      if (!before && options.events.has("newTag")) items.push({ json: { event: "newTag", ref, sha, tag: ref.slice("refs/tags/".length) } });
      continue;
    }
    const branch = branchName(ref, options.source, options.remote);
    if (!branch || !matchesGlob(branch, options.branches || "**")) continue;
    if (!before && options.events.has("newBranch")) items.push({ json: { event: "newBranch", ref, sha, branch } });
    if (before && options.events.has("newCommit")) {
      const commits = await commitsBetween(repository, before, sha).catch(() => [] as GitCommit[]);
      if (commits.length >= 100) truncated = true;
      for (const commit of commits.reverse()) {
        items.push({ json: { event: "newCommit", ref, branch, sha: commit.sha, author: commit.author, message: commit.message, date: commit.date, files: commit.files } });
      }
    }
  }
  return { items, truncated };
}

export const gitTrigger: NodeType = {
  apiVersion: 1,
  name: "gitTrigger",
  displayName: "Git Trigger",
  description: "Runs on new commits, branches or tags",
  icon: "builtin:git",
  group: ["trigger"],
  aliases: ["commit", "push", "branch", "tag", "repository"],
  versions: [1],
  defaultVersion: 1,
  inputs: [],
  outputs: [{ type: "main" }],
  properties: [
    { name: "repository", displayName: "Repository", type: "string", default: "", required: true, noDataExpression: true, typeOptions: { loadOptionsMethod: "projects" } },
    {
      name: "source",
      displayName: "Watch",
      type: "options",
      default: "local",
      options: [
        { name: "Local commits", value: "local" },
        { name: "A remote (git fetch)", value: "remote" },
      ],
    },
    { name: "remote", displayName: "Remote", type: "string", default: "origin", displayOptions: { show: { source: ["remote"] } } },
    { name: "branches", displayName: "Branches", type: "string", default: "**", placeholder: "main, release/*" },
    {
      name: "events",
      displayName: "Events",
      type: "multiOptions",
      default: ["newCommit"],
      options: [
        { name: "New commit", value: "newCommit" },
        { name: "New branch", value: "newBranch" },
        { name: "New tag", value: "newTag" },
      ],
    },
    { name: "pollIntervalMinutes", displayName: "Check every (minutes)", type: "number", default: 5, typeOptions: { minValue: 1, maxValue: 1440 } },
  ],
  trigger: {
    async manualTrigger() {
      return [{ json: { event: "newCommit", ref: "refs/heads/main", branch: "main", sha: "0000000", author: "Example <example@example.com>", message: "Example commit", date: new Date().toISOString(), files: [] } }];
    },
    async activate(ctx) {
      const repository = String(ctx.getNodeParameter("repository", "")).trim();
      if (!repository || !isAbsolute(repository)) throw new WorkflowError("invalid_parameter", "The repository must be an absolute path");
      await ctx.assertPathAllowed(repository);
      await git(repository, ["rev-parse", "--git-dir"]);
      const source = ctx.getNodeParameter<string>("source", "local") === "remote" ? "remote" : "local";
      const remote = String(ctx.getNodeParameter("remote", "origin")).trim() || "origin";
      const branchGlobs = listParam(ctx.getNodeParameter("branches", "**"));
      const branches = branchGlobs.length > 1 ? `{${branchGlobs.join(",")}}` : branchGlobs[0] ?? "**";
      const events = new Set(listParam(ctx.getNodeParameter("events", ["newCommit"])));
      const intervalMs = Math.min(Math.max(Number(ctx.getNodeParameter("pollIntervalMinutes", 5)) || 5, 1), 1440) * 60_000;
      let active = true;
      let next = new Date(Date.now() + intervalMs);

      const poll = async (): Promise<void> => {
        if (source === "remote") await git(repository, ["fetch", "--prune", "--tags", "--quiet", remote], 120_000);
        const current = await readRefs(repository, source, remote);
        const stored = (ctx.getState().cursor as { refs?: RefMap } | undefined)?.refs;
        // The first poll after activation only records the cursor (07 §9).
        if (!stored) {
          ctx.setState({ cursor: { refs: current } });
          return;
        }
        const { items, truncated } = await diffRefs(repository, stored, current, { source, remote, branches, events });
        ctx.setState({ cursor: { refs: current }, lastError: undefined });
        if (truncated) ctx.logger.warn("more than 100 new commits on a ref; only the latest 100 are reported");
        if (items.length) await ctx.emit(items);
      };
      const arm = () => {
        if (!active) return;
        ctx.schedule(next, () => {
          next = new Date(Date.now() + intervalMs);
          void poll().catch((error: unknown) => ctx.setState({ lastError: error instanceof Error ? error.message : String(error) })).finally(arm);
        });
      };
      // Record the cursor at once when none exists, so commits after activation count.
      if (!(ctx.getState().cursor as { refs?: RefMap } | undefined)?.refs) {
        await poll().catch((error: unknown) => {
          throw new WorkflowError("git_failed", error instanceof Error ? error.message : String(error));
        });
      }
      arm();
      return {
        deactivate() {
          active = false;
        },
        nextRunAt: () => next.toISOString(),
      };
    },
  },
};
