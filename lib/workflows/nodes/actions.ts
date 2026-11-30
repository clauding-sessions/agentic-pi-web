// [agentic-fork] Action nodes of P4 (05-core-nodes.md): Execute Command, Read/Write Files, Git,
// Pi Session. Every folder and file goes through Pi Web's allow-list (`ctx.assertCwdAllowed`,
// lib/file-access.ts); commands and git run with the project environment of the shell tool.
// All of them are side effects: a builder dry run only simulates them (10 §2).

import { execFile, spawn } from "child_process";
import { existsSync, lstatSync, realpathSync, statSync } from "fs";
import { appendFile, glob, mkdir, readFile, writeFile } from "fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve } from "path";
import { promisify } from "util";
import { WorkflowError } from "../errors";
import type { ExecuteContext, NodeType } from "../node-types";
import type { Item } from "../types";

const execFileAsync = promisify(execFile);
const MAX_STREAM_BYTES = 1024 * 1024;
const MAX_FILES = 1000;

function withItem<T>(itemIndex: number, run: () => Promise<T>): Promise<T> {
  return run().catch((error: unknown) => {
    if (error && typeof error === "object") (error as { itemIndex?: number }).itemIndex ??= itemIndex;
    throw error;
  });
}

async function folder(ctx: ExecuteContext, value: unknown, label: string): Promise<string> {
  const path = String(value ?? "").trim();
  if (!path) throw new WorkflowError("invalid_parameter", `${label} is required`);
  if (!isAbsolute(path)) throw new WorkflowError("invalid_parameter", `${label} must be an absolute path`);
  await ctx.assertCwdAllowed(path);
  return realpathSync(path);
}

/** A file inside an allowed folder, never through a symlink out of it. */
async function allowedFile(ctx: ExecuteContext, path: string, forWrite: boolean): Promise<string> {
  if (!isAbsolute(path)) throw new WorkflowError("invalid_parameter", `"${path}" must be an absolute path`);
  const target = resolve(path);
  const parent = dirname(target);
  if (forWrite) await mkdir(parent, { recursive: true }).catch(() => undefined);
  const realParent = await folder(ctx, parent, "The folder");
  const real = existsSync(target) ? realpathSync(target) : join(realParent, basename(target));
  if (relative(realParent, real).startsWith("..")) throw new WorkflowError("cwd_not_allowed", `"${path}" points outside its folder`);
  if (existsSync(target) && lstatSync(target).isSymbolicLink()) await ctx.assertCwdAllowed(dirname(real));
  return real;
}

function limitText(text: string): string {
  return Buffer.byteLength(text, "utf8") <= MAX_STREAM_BYTES ? text : `${Buffer.from(text, "utf8").subarray(0, MAX_STREAM_BYTES).toString("utf8")}\n… (cut at 1 MB)`;
}

async function projectEnvironment(extra: Record<string, string> = {}): Promise<NodeJS.ProcessEnv> {
  const { sanitizeProjectCommandEnvironment } = await import("../../project-command-env");
  return { ...sanitizeProjectCommandEnvironment(process.env), ...extra };
}

// ---- Execute Command -----------------------------------------------------------------------

function runCommand(command: string, cwd: string, env: NodeJS.ProcessEnv, timeoutMs: number, signal: AbortSignal): Promise<{ exitCode: number | null; stdout: string; stderr: string; timedOut: boolean }> {
  return new Promise((resolvePromise) => {
    const child = spawn(process.platform === "win32" ? "cmd.exe" : "bash", process.platform === "win32" ? ["/d", "/s", "/c", command] : ["-lc", command], { cwd, env, stdio: ["ignore", "pipe", "pipe"], detached: process.platform !== "win32" });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    const kill = () => {
      try {
        if (child.pid && process.platform !== "win32") process.kill(-child.pid, "SIGKILL");
        else child.kill("SIGKILL");
      } catch {
        // already gone
      }
    };
    const timer = setTimeout(() => {
      timedOut = true;
      kill();
    }, timeoutMs);
    const onAbort = () => kill();
    signal.addEventListener("abort", onAbort, { once: true });
    child.stdout.on("data", (chunk: Buffer) => {
      if (stdout.length <= MAX_STREAM_BYTES) stdout += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk: Buffer) => {
      if (stderr.length <= MAX_STREAM_BYTES) stderr += chunk.toString("utf8");
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
      resolvePromise({ exitCode: code, stdout: limitText(stdout), stderr: limitText(stderr), timedOut });
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
      resolvePromise({ exitCode: null, stdout: "", stderr: error.message, timedOut: false });
    });
  });
}

export const executeCommandNode: NodeType = {
  apiVersion: 1,
  name: "executeCommand",
  displayName: "Execute Command",
  description: "Runs a shell command in a project folder",
  icon: "builtin:power",
  group: ["action"],
  aliases: ["shell", "bash", "command", "script", "cli"],
  versions: [1],
  defaultVersion: 1,
  inputs: [{ type: "main" }],
  outputs: [{ type: "main" }],
  sideEffects: true,
  properties: [
    { name: "cwd", displayName: "Project folder", type: "string", default: "", required: true, typeOptions: { loadOptionsMethod: "projects" } },
    { name: "command", displayName: "Command", type: "string", default: "", required: true, typeOptions: { rows: 4 }, placeholder: "npm test" },
    { name: "executeOnce", displayName: "Run once (not per item)", type: "boolean", default: true },
    { name: "timeoutMs", displayName: "Timeout (ms)", type: "number", default: 60_000, typeOptions: { minValue: 100, maxValue: 3_600_000 } },
    { name: "env", displayName: "Environment variables", type: "fixedCollection", typeOptions: { multipleValues: true }, default: {}, options: [
      { name: "values", displayName: "Variable", type: "collection", default: {}, options: [
        { name: "name", displayName: "Name", type: "string", default: "" },
        { name: "value", displayName: "Value", type: "string", default: "" },
      ] },
    ] },
  ],
  async execute(ctx) {
    const input = ctx.getInputData();
    const once = ctx.getNodeParameter<boolean>("executeOnce", 0, true) !== false;
    const indexes = once ? [0] : input.map((_, index) => index);
    const output: Item[] = [];
    for (const itemIndex of indexes) {
      output.push(await withItem(itemIndex, async () => {
        const cwd = await folder(ctx, ctx.getNodeParameter("cwd", itemIndex, ""), "The project folder");
        const command = String(ctx.getNodeParameter("command", itemIndex, "") ?? "");
        if (!command.trim()) throw new WorkflowError("invalid_parameter", "The command is empty");
        const variables: Record<string, string> = {};
        for (const entry of ctx.getNodeParameter<{ values?: { name?: string; value?: string }[] }>("env", itemIndex, {})?.values ?? []) {
          if (entry.name && /^[A-Za-z_][A-Za-z0-9_]*$/.test(entry.name)) variables[entry.name] = String(entry.value ?? "");
        }
        const timeoutMs = Math.min(3_600_000, Math.max(100, Math.floor(Number(ctx.getNodeParameter<number>("timeoutMs", itemIndex, 60_000))) || 60_000));
        const result = await runCommand(command, cwd, await projectEnvironment(variables), timeoutMs, ctx.signal);
        if (ctx.signal.aborted) throw new WorkflowError("canceled", "The execution was canceled");
        if (result.timedOut) throw new WorkflowError("command_failed", `The command ran longer than ${timeoutMs} ms`, { description: result.stderr.slice(-2000) });
        if (result.exitCode !== 0) {
          throw new WorkflowError("command_failed", `The command exited with ${result.exitCode ?? "an error"}`, { description: (result.stderr || result.stdout).slice(-2000) });
        }
        return { json: { exitCode: result.exitCode, stdout: result.stdout, stderr: result.stderr }, pairedItem: { item: itemIndex } };
      }));
    }
    return [output];
  },
};

// ---- Read/Write Files ----------------------------------------------------------------------

export const readWriteFilesNode: NodeType = {
  apiVersion: 1,
  name: "readWriteFiles",
  displayName: "Read/Write Files",
  description: "Reads files of a project into items, or writes an item's file to disk",
  icon: "builtin:file",
  group: ["action"],
  aliases: ["file", "disk", "save file", "read file", "write file"],
  versions: [1],
  defaultVersion: 1,
  inputs: [{ type: "main" }],
  outputs: [{ type: "main" }],
  sideEffects: true,
  properties: [
    { name: "operation", displayName: "Operation", type: "options", default: "read", noDataExpression: true, options: [
      { name: "Read files", value: "read" },
      { name: "Write a file", value: "write" },
    ] },
    { name: "fileSelector", displayName: "Files (absolute path or glob)", type: "string", default: "", placeholder: "/home/me/project/reports/*.csv", displayOptions: { show: { operation: ["read"] } } },
    { name: "fileName", displayName: "File path", type: "string", default: "", placeholder: "/home/me/project/out/report.csv", displayOptions: { show: { operation: ["write"] } } },
    { name: "dataPropertyName", displayName: "Binary property", type: "string", default: "data" },
    { name: "options", displayName: "Options", type: "collection", default: {}, displayOptions: { show: { operation: ["write"] } }, options: [
      { name: "append", displayName: "Append", type: "boolean", default: false },
    ] },
  ],
  async execute(ctx) {
    const input = ctx.getInputData();
    const operation = ctx.getNodeParameter<string>("operation", 0, "read");
    const items = input.length ? input : [{ json: {} }];
    const output: Item[] = [];
    for (const [itemIndex, item] of items.entries()) {
      await withItem(itemIndex, async () => {
        const property = ctx.getNodeParameter<string>("dataPropertyName", itemIndex, "data") || "data";
        if (operation === "write") {
          const path = await allowedFile(ctx, String(ctx.getNodeParameter("fileName", itemIndex, "") ?? "").trim(), true);
          const data = await ctx.helpers.getBinaryDataBuffer(itemIndex, property);
          if (ctx.getNodeParameter<{ append?: boolean }>("options", itemIndex, {})?.append) await appendFile(path, data);
          else await writeFile(path, data);
          output.push({ json: { ...item.json, fileName: path, size: data.length }, ...(item.binary ? { binary: item.binary } : {}), pairedItem: { item: itemIndex } });
          return;
        }
        const selector = String(ctx.getNodeParameter("fileSelector", itemIndex, "") ?? "").trim();
        if (!isAbsolute(selector)) throw new WorkflowError("invalid_parameter", "The file path must be absolute (a glob is allowed in the file name and below)");
        const base = selector.split(/[*?[{]/)[0];
        const root = base.endsWith("/") ? base : dirname(base);
        const realRoot = await folder(ctx, root, "The folder");
        let count = 0;
        for await (const entry of glob(selector)) {
          const path = String(entry);
          const real = realpathSync(path);
          // A match through a symlink out of the allowed folder is skipped.
          if (relative(realRoot, real).startsWith("..")) continue;
          const stat = statSync(real);
          if (!stat.isFile()) continue;
          if (++count > MAX_FILES) {
            ctx.addHint(`Only the first ${MAX_FILES} files were read`, "warning");
            break;
          }
          const ref = await ctx.helpers.prepareBinaryData(await readFile(real), basename(path));
          output.push({ json: { fileName: basename(path), path, size: stat.size, modifiedAt: stat.mtime.toISOString() }, binary: { [property]: ref }, pairedItem: { item: itemIndex } });
        }
      });
    }
    return [output];
  },
};

// ---- Git -----------------------------------------------------------------------------------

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

async function git(ctx: ExecuteContext, cwd: string, args: string[], auth?: { user?: unknown; token?: unknown }): Promise<string> {
  const { projectGitEnvironment } = await import("../../git-environment");
  try {
    const base = projectGitEnvironment();
    const { stdout } = await execFileAsync("git", args, { cwd, env: { ...base, ...gitAuthEnvironment(auth, base), GIT_TERMINAL_PROMPT: "0" }, timeout: 120_000, maxBuffer: 16 * 1024 * 1024, signal: ctx.signal });
    return stdout;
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
            const { parseGitPorcelainV1, classifyGitStatus } = await import("../../git-status");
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

// ---- Pi Session ----------------------------------------------------------------------------

export const piSessionNode: NodeType = {
  apiVersion: 1,
  name: "session",
  displayName: "Pi Session",
  description: "Renames, pins, archives a Pi session, or reads its stats and transcript, or exports it",
  icon: "builtin:chat",
  group: ["action"],
  aliases: ["session", "transcript", "archive"],
  versions: [1],
  defaultVersion: 1,
  inputs: [{ type: "main" }],
  outputs: [{ type: "main" }],
  sideEffects: true,
  properties: [
    { name: "operation", displayName: "Operation", type: "options", default: "getStats", noDataExpression: true, options: [
      { name: "Get stats", value: "getStats" }, { name: "Get transcript (Markdown)", value: "getTranscript" }, { name: "Export Markdown file", value: "exportMarkdown" },
      { name: "Export HTML file", value: "exportHtml" },
      { name: "Rename", value: "rename" }, { name: "Pin", value: "pin" }, { name: "Unpin", value: "unpin" }, { name: "Archive", value: "archive" }, { name: "Unarchive", value: "unarchive" },
    ] },
    { name: "sessionId", displayName: "Session", type: "string", default: "={{ $agent.sessionId }}", typeOptions: { loadOptionsMethod: "sessions" } },
    { name: "name", displayName: "New name", type: "string", default: "", displayOptions: { show: { operation: ["rename"] } } },
  ],
  async execute(ctx) {
    const input = ctx.getInputData();
    const items = input.length ? input : [{ json: {} }];
    const output: Item[] = [];
    for (const [itemIndex, item] of items.entries()) {
      output.push(await withItem(itemIndex, async () => {
        const sessionId = String(ctx.getNodeParameter("sessionId", itemIndex, "") ?? "").trim();
        if (!sessionId) throw new WorkflowError("invalid_parameter", "The session is required");
        const reader = await import("../../session-reader");
        const path = await reader.resolveSessionPath(sessionId);
        if (!path || !existsSync(path)) throw new WorkflowError("not_found", `Session "${sessionId}" was not found`);
        const operation = ctx.getNodeParameter<string>("operation", itemIndex, "getStats");
        const entries = () => reader.openSessionManager(path).getEntries() as never[];
        switch (operation) {
          case "getStats": {
            const { computeSessionStats } = await import("../../session-stats");
            return { json: { sessionId, ...computeSessionStats(entries()) as unknown as Record<string, unknown> }, pairedItem: { item: itemIndex } };
          }
          case "getTranscript":
          case "exportMarkdown": {
            const { sessionToMarkdown } = await import("../../session-markdown");
            const { markdown, messageCount, omittedMessages } = sessionToMarkdown(entries(), null, operation === "exportMarkdown" ? { maxMessages: 10_000, maxChars: 10_000_000 } : {});
            if (operation === "getTranscript") return { json: { sessionId, markdown, messageCount, omittedMessages }, pairedItem: { item: itemIndex } };
            return { json: { sessionId, messageCount }, binary: { data: await ctx.helpers.prepareBinaryData(Buffer.from(markdown, "utf8"), `session-${sessionId}.md`, "text/markdown") }, pairedItem: { item: itemIndex } };
          }
          case "exportHtml": {
            const { exportSessionHtml } = await import("../../session-html-export");
            let html: string;
            try {
              html = await exportSessionHtml(path);
            } catch (error) {
              throw new WorkflowError("export_failed", `The session could not be exported: ${error instanceof Error ? error.message : String(error)}`);
            }
            return { json: { sessionId }, binary: { data: await ctx.helpers.prepareBinaryData(Buffer.from(html, "utf8"), `pi-session-${basename(path, ".jsonl")}.html`, "text/html") }, pairedItem: { item: itemIndex } };
          }
          case "rename": {
            const name = String(ctx.getNodeParameter("name", itemIndex, "") ?? "").trim();
            if (!name) throw new WorkflowError("invalid_parameter", "The new name is required");
            const rpc = await import("../../rpc-manager");
            await rpc.renameRpcSession(sessionId, name, () => {
              const manager = reader.openSessionManager(path, { mutable: true });
              manager.appendSessionInfo(name);
              reader.invalidateSessionListCache();
              return true;
            });
            return { json: { ...item.json, sessionId, name }, pairedItem: { item: itemIndex } };
          }
          default: {
            const { updateSessionUiState } = await import("../../session-ui-state");
            const flag = operation === "pin" || operation === "unpin" ? { pinned: operation === "pin" } : { archived: operation === "archive" };
            await updateSessionUiState({ action: "set", ids: [sessionId], ...flag } as never);
            return { json: { ...item.json, sessionId, ...flag }, pairedItem: { item: itemIndex } };
          }
        }
      }));
    }
    return [output];
  },
};

export const ACTION_NODES: readonly NodeType[] = [executeCommandNode, readWriteFilesNode];
export const PI_ACTION_NODES: readonly NodeType[] = [gitNode, piSessionNode];
