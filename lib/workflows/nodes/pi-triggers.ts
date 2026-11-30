// [agentic-fork] Pi Session, File and Git triggers (07-triggers.md §7–§9).

import { execFile } from "child_process";
import { closeSync, openSync, readdirSync, readSync, statSync, watch, type FSWatcher } from "fs";
import { isAbsolute, join, matchesGlob, relative, resolve, sep } from "path";
import { WorkflowError } from "../errors";
import type { NodeType } from "../node-types";
import type { Item } from "../types";
import { subscribeSessionEvents, type SessionEvent } from "../triggers/session-events";
import { WORKFLOW_RUN_META_TYPE } from "../agent/meta";

function listParam(value: unknown): string[] {
  if (Array.isArray(value)) return value.map(String).map((entry) => entry.trim()).filter(Boolean);
  return String(value ?? "").split(/[\n,]+/).map((entry) => entry.trim()).filter(Boolean);
}

// ------------------------------------------------------------------ Pi Session Trigger

/** Header and first entries of a session file: subagent (parentSession) or workflow run. */
export function sessionOrigin(path: string): { subagent: boolean; workflow: boolean } {
  let text = "";
  try {
    const fd = openSync(path, "r");
    try {
      const buffer = Buffer.alloc(16 * 1024);
      const read = readSync(fd, buffer, 0, buffer.length, 0);
      text = buffer.subarray(0, read).toString("utf8");
    } finally {
      closeSync(fd);
    }
  } catch {
    return { subagent: false, workflow: false };
  }
  const lines = text.split("\n").slice(0, 8);
  let subagent = false;
  let workflow = false;
  for (const line of lines) {
    try {
      const entry = JSON.parse(line) as { type?: string; parentSession?: unknown; customType?: string };
      if (entry.type === "session" && typeof entry.parentSession === "string" && entry.parentSession) subagent = true;
      if (entry.type === "custom" && entry.customType === WORKFLOW_RUN_META_TYPE) workflow = true;
    } catch {
      // a partial last line
    }
  }
  return { subagent, workflow };
}

function inProjects(cwd: string, projects: readonly string[]): boolean {
  if (projects.length === 0) return true;
  const target = resolve(cwd);
  return projects.some((project) => {
    const root = resolve(project);
    return target === root || target.startsWith(root.endsWith(sep) ? root : `${root}${sep}`);
  });
}

export const sessionTrigger: NodeType = {
  apiVersion: 1,
  name: "sessionTrigger",
  displayName: "Pi Session Trigger",
  description: "Runs when a Pi session (in Pi Web or the pi CLI) finishes, fails, starts or gets expensive",
  icon: "builtin:chat",
  group: ["trigger"],
  aliases: ["session", "chat", "agent finished", "run finished"],
  versions: [1],
  defaultVersion: 1,
  inputs: [],
  outputs: [{ type: "main" }],
  properties: [
    {
      name: "events",
      displayName: "Events",
      type: "multiOptions",
      default: ["runFinished"],
      required: true,
      options: [
        { name: "Run finished", value: "runFinished" },
        { name: "Run failed", value: "runFailed" },
        { name: "Session created", value: "sessionCreated" },
        { name: "Cost threshold reached", value: "costThreshold" },
      ],
    },
    { name: "projects", displayName: "Projects", type: "string", default: "", placeholder: "Empty: all projects", typeOptions: { loadOptionsMethod: "projects" }, hint: "One folder per line" },
    { name: "costThresholdUsd", displayName: "Cost threshold (USD)", type: "number", default: 1, typeOptions: { minValue: 0, numberPrecision: 2 }, displayOptions: { show: { events: ["costThreshold"] } } },
    { name: "includeWorkflowSessions", displayName: "Include workflow sessions", type: "boolean", default: false },
    { name: "includeSubagents", displayName: "Include subagents", type: "boolean", default: false },
    { name: "includeCliSessions", displayName: "Include sessions of the pi CLI", type: "boolean", default: true },
  ],
  trigger: {
    async manualTrigger() {
      return [{ json: { event: "runFinished", sessionId: "example", sessionPath: "", cwd: "", name: "Example session", model: "", lastAssistantText: "Done.", costUsd: 0, tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } } }];
    },
    async activate(ctx) {
      const events = new Set(listParam(ctx.getNodeParameter("events", ["runFinished"])));
      if (events.size === 0) throw new WorkflowError("invalid_parameter", "Choose at least one event");
      const projects = listParam(ctx.getNodeParameter("projects", ""));
      const threshold = Number(ctx.getNodeParameter("costThresholdUsd", 1));
      const includeWorkflow = ctx.getNodeParameter<boolean>("includeWorkflowSessions", false);
      const includeSubagents = ctx.getNodeParameter<boolean>("includeSubagents", false);
      const fired = new Set<string>(((ctx.getState().cursor as { costFired?: string[] } | undefined)?.costFired ?? []).slice(-1000));

      const accept = (event: SessionEvent): boolean => {
        if (!inProjects(event.cwd, projects)) return false;
        if (!includeWorkflow || !includeSubagents) {
          const origin = sessionOrigin(event.sessionPath);
          if (!includeWorkflow && origin.workflow) return false;
          if (!includeSubagents && origin.subagent) return false;
        }
        return true;
      };
      const item = (event: SessionEvent, kind: string): Item => ({
        json: { ...event, event: kind } as unknown as Record<string, unknown>,
      });
      const includeCli = ctx.getNodeParameter<boolean>("includeCliSessions", true) !== false;
      const releaseCli = includeCli ? await cliWatcher() : undefined;
      const unsubscribe = subscribeSessionEvents((event) => {
        if (event.source === "cli" && !includeCli) return;
        if (!accept(event)) return;
        if (events.has(event.event)) void ctx.emit([item(event, event.event)], { dedupeKey: `${event.event}:${event.sessionId}:${event.at}` });
        if (events.has("costThreshold") && event.event !== "sessionCreated" && event.costUsd >= threshold && !fired.has(event.sessionId)) {
          fired.add(event.sessionId);
          ctx.setState({ cursor: { costFired: [...fired].slice(-1000) } });
          void ctx.emit([item(event, "costThreshold")], { dedupeKey: `cost:${event.sessionId}` });
        }
      });
      return {
        deactivate: () => {
          unsubscribe();
          releaseCli?.();
        },
      };
    },
  },
};

/** The shared watcher of session files the pi CLI writes (triggers/cli-sessions.ts). */
async function cliWatcher(): Promise<() => void> {
  const [{ acquireCliSessionWatcher }, { getAgentDir }] = await Promise.all([import("../triggers/cli-sessions"), import("@earendil-works/pi-coding-agent")]);
  return acquireCliSessionWatcher({
    sessionsDir: join(getAgentDir(), "sessions"),
    isPiWebSession: (sessionId) => {
      const registry = (globalThis as { __piSessions?: Map<string, { isAlive?: () => boolean }> }).__piSessions;
      return registry instanceof Map && registry.get(sessionId)?.isAlive?.() === true;
    },
  });
}

// ------------------------------------------------------------------ File Trigger

const MAX_WATCHED = 10_000;
type FileEvent = "add" | "change" | "unlink" | "addDir" | "unlinkDir";

function matchesAny(path: string, globs: readonly string[]): boolean {
  return globs.some((glob) => matchesGlob(path, glob) || matchesGlob(path, `${glob.replace(/\/\*\*$/, "")}`));
}

/** Files and folders below `root` (relative paths), at most `limit + 1`. */
export function scanTree(root: string, ignore: readonly string[], limit = MAX_WATCHED): Map<string, boolean> {
  const entries = new Map<string, boolean>();
  const walk = (dir: string) => {
    if (entries.size > limit) return;
    let children;
    try {
      children = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const child of children) {
      const absolute = join(dir, child.name);
      const rel = relative(root, absolute).split(sep).join("/");
      if (matchesAny(rel, ignore)) continue;
      entries.set(rel, child.isDirectory());
      if (entries.size > limit) return;
      if (child.isDirectory()) walk(absolute);
    }
  };
  walk(root);
  return entries;
}

export const fileTrigger: NodeType = {
  apiVersion: 1,
  name: "fileTrigger",
  displayName: "File Trigger",
  description: "Runs when files in a folder change",
  icon: "builtin:file",
  group: ["trigger"],
  aliases: ["watch", "folder", "file changed", "local file"],
  versions: [1],
  defaultVersion: 1,
  inputs: [],
  outputs: [{ type: "main" }],
  properties: [
    { name: "path", displayName: "Folder", type: "string", default: "", required: true, noDataExpression: true, typeOptions: { loadOptionsMethod: "projects" } },
    {
      name: "events",
      displayName: "Events",
      type: "multiOptions",
      default: ["add", "change"],
      options: [
        { name: "File added", value: "add" },
        { name: "File changed", value: "change" },
        { name: "File removed", value: "unlink" },
        { name: "Folder added", value: "addDir" },
        { name: "Folder removed", value: "unlinkDir" },
      ],
    },
    { name: "glob", displayName: "Only matching", type: "string", default: "**/*", placeholder: "**/*.md" },
    { name: "ignore", displayName: "Ignore", type: "string", default: ".git/**, node_modules/**" },
    { name: "debounceMs", displayName: "Debounce (ms)", type: "number", default: 1000, typeOptions: { minValue: 50, maxValue: 600_000 } },
    { name: "batch", displayName: "One run per batch", type: "boolean", default: false },
  ],
  trigger: {
    async manualTrigger() {
      return [{ json: { event: "change", path: "/path/to/file.md", relativePath: "file.md", size: 0, mtime: new Date().toISOString() } }];
    },
    async activate(ctx) {
      const root = String(ctx.getNodeParameter("path", "")).trim();
      if (!root || !isAbsolute(root)) throw new WorkflowError("invalid_parameter", "The folder must be an absolute path");
      await ctx.assertPathAllowed(root);
      const events = new Set(listParam(ctx.getNodeParameter("events", ["add", "change"])) as FileEvent[]);
      const glob = String(ctx.getNodeParameter("glob", "**/*")).trim() || "**/*";
      const ignore = listParam(ctx.getNodeParameter("ignore", ".git/**, node_modules/**"));
      const debounceMs = Math.min(Math.max(Number(ctx.getNodeParameter("debounceMs", 1000)) || 1000, 50), 600_000);
      const batch = ctx.getNodeParameter<boolean>("batch", false);
      const known = scanTree(root, ignore);
      if (known.size > MAX_WATCHED) throw new WorkflowError("too_many_watched_files", `More than ${MAX_WATCHED} entries below ${root}`);

      const pending = new Map<string, FileEvent>();
      let timer: ReturnType<typeof setTimeout> | undefined;
      const flush = () => {
        timer = undefined;
        const items: Item[] = [];
        for (const [rel, event] of pending) {
          const absolute = join(root, rel);
          let size: number | undefined;
          let mtime: string | undefined;
          if (event === "add" || event === "change") {
            try {
              const stat = statSync(absolute);
              size = stat.size;
              mtime = stat.mtime.toISOString();
            } catch {
              continue;
            }
          }
          items.push({ json: { event, path: absolute, relativePath: rel, ...(size !== undefined ? { size } : {}), ...(mtime ? { mtime } : {}) } });
        }
        pending.clear();
        if (items.length === 0) return;
        if (batch) void ctx.emit(items);
        else for (const item of items) void ctx.emit([item]);
      };
      const record = (rel: string, event: FileEvent) => {
        if (!events.has(event)) return;
        if (!event.endsWith("Dir") && !matchesGlob(rel, glob)) return;
        const previous = pending.get(rel);
        // add then change inside one window stays add; add then unlink cancels out.
        if (previous === "add" && event === "change") return;
        if ((previous === "add" && event === "unlink") || (previous === "addDir" && event === "unlinkDir")) {
          pending.delete(rel);
          return;
        }
        pending.set(rel, event);
        if (timer) clearTimeout(timer);
        timer = setTimeout(flush, debounceMs);
        timer.unref?.();
      };

      let watcher: FSWatcher;
      try {
        watcher = watch(root, { recursive: true, persistent: false }, (_type, filename) => {
          if (!filename) return;
          const rel = String(filename).split(sep).join("/");
          if (matchesAny(rel, ignore)) return;
          let isDir: boolean | undefined;
          try {
            isDir = statSync(join(root, rel)).isDirectory();
          } catch {
            isDir = undefined;
          }
          const wasKnown = known.has(rel);
          if (isDir === undefined) {
            if (!wasKnown) return;
            const wasDir = known.get(rel)!;
            for (const key of [...known.keys()]) if (key === rel || key.startsWith(`${rel}/`)) known.delete(key);
            record(rel, wasDir ? "unlinkDir" : "unlink");
            return;
          }
          if (!wasKnown) {
            if (known.size >= MAX_WATCHED) {
              ctx.logger.warn(`more than ${MAX_WATCHED} entries; ${rel} is not tracked`);
              return;
            }
            known.set(rel, isDir);
            record(rel, isDir ? "addDir" : "add");
            return;
          }
          if (!isDir) record(rel, "change");
        });
      } catch (error) {
        throw new WorkflowError("invalid_parameter", `Cannot watch ${root}: ${error instanceof Error ? error.message : String(error)}`);
      }
      watcher.on("error", (error) => ctx.setState({ lastError: error.message }));
      return {
        deactivate() {
          if (timer) clearTimeout(timer);
          watcher.close();
        },
      };
    },
  },
};

// ------------------------------------------------------------------ Git Trigger

function git(cwd: string, args: string[], timeoutMs = 60_000): Promise<string> {
  return new Promise((resolvePromise, reject) => {
    execFile("git", ["-C", cwd, ...args], { timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } }, (error, stdout, stderr) => {
      if (error) reject(new WorkflowError("git_failed", `git ${args[0]} failed: ${(stderr || error.message).trim().slice(0, 500)}`));
      else resolvePromise(stdout);
    });
  });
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
    const [head, ...files] = block.split("\n");
    const [sha, author, date, message] = head.split("\x1f");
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
