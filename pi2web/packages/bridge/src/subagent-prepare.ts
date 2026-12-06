// What a new child takes from its parent, read in the parent's pi, where its
// files are (T7.3/8, T7.3/11): the `input_files` of the Agent call, the
// parent's context for a profile with `inherit_context`, and whether the parent
// runs Code mode (`codemode: inherit`). The file rules are Pi Web's
// lib/subagent-input.ts (MIT, Copyright (c) 2026 agegr): at most eight UTF-8
// files inside the session folder, together at most 512 KB or about a tenth of
// the child model's context window. The project folder is always readable in
// a sandbox, so the sandbox's rules let these reads through as they let `read`.
import { readFileSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { BridgeError } from "./channel.ts";
import type { ExtensionApi, ExtensionContext, ModelView } from "./pi-api.ts";
import type { SubagentInputFile, SubagentPrepareAnswer } from "./subagent-protocol.ts";

export const MAX_INPUT_FILES = 8;
export const MAX_INPUT_BYTES = 512 * 1024;
/** pi's own estimate (`estimateTokens()`): about four characters a token. */
const CHARS_PER_TOKEN = 4;
/** The inlined copy may take about a tenth of the child's context window. */
const CONTEXT_WINDOW_SHARE = 10;
/** Pi Web's SUBAGENT_CONTEXT_LIMIT: the parent's context, as JSON, is cut here. */
const CONTEXT_LIMIT = 50_000;

const refuse = (message: string): never => {
  throw new BridgeError("bad_request", message);
};

/** The model a `provider/id[:level]` names, else the parent's; undefined when the registry does not know it. */
function expectedModel(ctx: ExtensionContext, named: string | undefined): ModelView | undefined {
  if (!named) return ctx.model;
  const bare = named.replace(/:(off|minimal|low|medium|high|xhigh|max)$/, "");
  const slash = bare.indexOf("/");
  return slash > 0 ? ctx.modelRegistry.find(bare.slice(0, slash), bare.slice(slash + 1)) : undefined;
}

/** The total the files may hold; a model whose window is unknown keeps the flat limit. */
function inputLimit(model: ModelView | undefined): { maxBytes: number; model?: string } {
  const window = model?.contextWindow;
  if (!model || !window || window < 0) return { maxBytes: MAX_INPUT_BYTES };
  const maxBytes = Math.floor((window * CHARS_PER_TOKEN) / CONTEXT_WINDOW_SHARE);
  return maxBytes < MAX_INPUT_BYTES ? { maxBytes, model: `${model.provider}/${model.id}` } : { maxBytes: MAX_INPUT_BYTES };
}

const formatLimit = (bytes: number) => (bytes < 1024 ? `${bytes}-byte` : `${Math.floor(bytes / 1024)} KB`);

export function loadInputFiles(cwd: string, paths: readonly string[], limit: { maxBytes: number; model?: string }): SubagentInputFile[] {
  if (paths.length > MAX_INPUT_FILES) refuse(`Agent input_files accepts at most ${MAX_INPUT_FILES} files`);
  const root = realpathSync(cwd);
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const seen = new Set<string>();
  const files: SubagentInputFile[] = [];
  let total = 0;
  for (const requested of paths) {
    if (!requested.trim()) refuse("Agent input_files paths must not be empty");
    let file = "";
    try {
      file = realpathSync(resolve(cwd, requested));
    } catch {
      refuse(`Agent input file does not exist: ${requested}`);
    }
    const inside = relative(root, file);
    if (inside.startsWith(`..${sep}`) || inside === ".." || isAbsolute(inside)) refuse(`Agent input file is outside the session cwd: ${requested}`);
    const info = statSync(file);
    if (!info.isFile()) refuse(`Agent input path is not a file: ${requested}`);
    if (seen.has(file)) continue;
    seen.add(file);
    const check = (bytes: number) => {
      if (total + bytes <= limit.maxBytes) return;
      const scope = limit.model ? ` for ${limit.model}, about a tenth of its context window` : "";
      refuse(`Agent input_files exceeds the ${formatLimit(limit.maxBytes)} total limit${scope}. Pass fewer or smaller files, or name the paths in prompt if the subagent can read them.`);
    };
    check(info.size);
    const buffer = readFileSync(file);
    check(buffer.byteLength);
    total += buffer.byteLength;
    let content = "";
    try {
      content = decoder.decode(buffer);
    } catch {
      refuse(`Agent input file is not valid UTF-8 text: ${requested}`);
    }
    files.push({ path: inside.split(sep).join("/"), content });
  }
  return files;
}

function parentContext(ctx: ExtensionContext): string {
  const serialized = JSON.stringify(ctx.sessionManager.buildSessionContext().messages);
  return serialized.length <= CONTEXT_LIMIT ? serialized : `${serialized.slice(0, CONTEXT_LIMIT)}\n[Parent context truncated]`;
}

const isStringList = (value: unknown): value is string[] => Array.isArray(value) && value.every((item) => typeof item === "string" && item.length <= 4096);

/** `{ inputFiles?, model?, inheritContext? }` from the server, for one new child of this session. */
export function prepareSubagent(pi: ExtensionApi, ctx: ExtensionContext, params: unknown): SubagentPrepareAnswer {
  const p = (typeof params === "object" && params !== null ? params : {}) as Record<string, unknown>;
  const inputFiles = p.inputFiles ?? [];
  if (!isStringList(inputFiles) || (p.model !== undefined && typeof p.model !== "string") || (p.inheritContext !== undefined && typeof p.inheritContext !== "boolean")) {
    throw new BridgeError("bad_request", "Invalid subagent preparation.");
  }
  const files = inputFiles.length > 0 ? loadInputFiles(ctx.cwd, inputFiles, inputLimit(expectedModel(ctx, p.model))) : [];
  return {
    files,
    ...(p.inheritContext === true ? { context: parentContext(ctx) } : {}),
    codemode: pi.getActiveTools().includes("codemode"),
  };
}
