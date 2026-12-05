// File Trigger (07-triggers.md §8): watches a folder tree and starts a workflow for added,
// changed and removed files that match its globs.
import { type FSWatcher, readdirSync, statSync, watch } from "node:fs";
import { isAbsolute, join, matchesGlob, relative, sep } from "node:path";
import { WorkflowError } from "../errors.ts";
import type { NodeType } from "../node-types.ts";
import type { Item } from "../types.ts";
import { listParam } from "../parameters.ts";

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
            const wasDir = known.get(rel) === true;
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
