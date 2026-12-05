// Where the add pane can save a server, why Add waits, and the request it sends.

import type { McpServerConfig } from "@pi2web/shared/mcp-types";
import type { FreshFolderTrustBreadth, McpConfigFileProblemReason, McpScope } from "@pi2web/shared/mcp-api-types";
import type { McpResponse } from "@pi2web/shared/mcp-api-responses";
import { parseMcpImport } from "@pi2web/shared/mcp-import";
import { configValueEnvVarNames, isCommandConfigValue } from "@pi2web/shared/mcp-import-values";
import { fillMcpImportFields, type McpImportFieldValue, type McpImportFillResult, referenceableLiteralSecrets } from "@pi2web/shared/mcp-import-fill";
import { isValidServerName, suggestFreeName } from "@pi2web/shared/mcp-import-names";
import type { McpImportNote, McpImportResult, McpImportServer } from "@pi2web/shared/mcp-import-types";
import { validationProblem } from "@pi2web/shared/mcp-import-validate";
import { findWebPasswordField } from "@pi2web/shared/mcp-config-values";
import { mcpWritesOff } from "./switches";
import { isBlockingFileProblem, mcpProjectTrustable } from "./groups";
import type { Translate } from "@/lib/i18n/types";
import { mcpAddFieldValues, mcpAddSecretPaths, mcpSecretPathTakesVariable } from "./add-fields";
import { type McpAddPreview, mcpAddPreview } from "./add-preview";
import type { McpAddDraft } from "./add-draft";
import type { McpActionRequest } from "@/lib/api/mcp";

/** How a project server would be saved, or why it cannot be. */
export type McpAddProjectMode =
  /** A decision, exact or inherited, trusts the folder. */
  | { kind: "write" }
  /** A fresh folder: the route trusts it in the same step (`trustFolder`). */
  | { kind: "trust-and-write"; folder: string }
  | { kind: "blocked"; block: McpAddProjectBlock };

export type McpAddProjectBlock =
  | { kind: "no-project" }
  | { kind: "project-not-listed" }
  | { kind: "trust-unreadable" }
  /** Needs a trust decision first (Trust… where the trust dialog would offer it). */
  | { kind: "project-untrusted"; trustable: boolean }
  /** A decision marks the folder untrusted. */
  | { kind: "untrusted-decision" }
  | { kind: "trust-too-broad"; breadth: FreshFolderTrustBreadth }
  /** A fresh folder the step refuses: a link to nothing where the SDK looks would need trust once its target appears. */
  | { kind: "folder-not-fresh" }
  /** Literal secrets (`fields`); `fixed` when one sits where pi reads no variable (the URL, the command, its arguments). */
  | { kind: "secret"; fields: string[]; fixed: boolean }
  | { kind: "file-problem"; path: string; reason: McpConfigFileProblemReason };

/**
 * How a project server would be saved in the panel's project: written where a
 * decision trusts the folder (the rule of every project write), trusted and
 * written in one step for a fresh folder, or not at all, and why.
 */
export function mcpAddProjectMode(data: Pick<McpResponse, "project">, cwd: string | null): McpAddProjectMode {
  const blocked = (block: McpAddProjectBlock): McpAddProjectMode => ({ kind: "blocked", block });
  if (!cwd) return blocked({ kind: "no-project" });
  const project = data.project;
  if (!project) return blocked({ kind: "project-not-listed" });
  const trust = project.trust;
  if (!trust || trust.decisionError !== undefined) return blocked({ kind: "trust-unreadable" });
  if (trust.decision === true) return { kind: "write" };
  if (trust.decision === false) return blocked({ kind: "untrusted-decision" });
  if (trust.requiresTrust) return blocked({ kind: "project-untrusted", trustable: mcpProjectTrustable(project) });
  const trustFolder = project.trustFolder;
  if (!trustFolder) return blocked({ kind: "project-untrusted", trustable: false });
  if (!trustFolder.allowed) {
    return blocked(trustFolder.reason === "trust-too-broad" ? { kind: "trust-too-broad", breadth: trustFolder.breadth } : { kind: "folder-not-fresh" });
  }
  return { kind: "trust-and-write", folder: project.cwd };
}

/** A file whose problem keeps the writer from changing it. */
function fileBlock(scope: McpScope, data: Pick<McpResponse, "files">): McpAddProjectBlock | undefined {
  const file = data.files.find((item) => item.scope === scope);
  const problem = file?.problems.find(isBlockingFileProblem);
  return file && problem ? { kind: "file-problem", path: file.path, reason: problem.reason } : undefined;
}

/** Why Add cannot be used right now, most decisive first; `scope` means the scope's own block. */
export type McpAddSubmitBlock =
  | { kind: "mcp-off" }
  | { kind: "nothing" }
  | { kind: "name-invalid" }
  | { kind: "name-taken"; name: string; suggestedName: string; path?: string }
  /** Values still to fill in, by label. */
  | { kind: "fields"; fields: string[] }
  /** Values filled in that cannot be used (a variable name pi does not accept, an option not offered), by label. */
  | { kind: "field-invalid"; fields: string[] }
  /**
   * The config as filled in is one pi's validator refuses (a host typed into
   * the URL with a space): an `invalid-config` note, worded as the importer's.
   */
  | { kind: "config-invalid"; note: McpImportNote }
  | { kind: "web-password" }
  | { kind: "scope"; block: McpAddProjectBlock };

export interface McpAddAnalysis {
  parsed: McpImportResult;
  server?: McpImportServer;
  /** The name Add would save it under. */
  name: string;
  scope: McpScope;
  projectMode: McpAddProjectMode;
  /** Why the Project option is unavailable, shown under the scope switch. */
  projectBlock?: McpAddProjectBlock;
  values: Record<string, McpImportFieldValue>;
  /** The paste's own literal secrets that may be read from a variable instead, by label. */
  pasteSecrets: string[];
  /** Those the draft reads from a variable: the name typed, by label. */
  secretReferences: Record<string, string>;
  fill?: McpImportFillResult;
  /** Why a value filled in cannot be used, by field id or secret label: shown under it. */
  fieldProblems: Record<string, McpImportNote>;
  secretPaths: string[];
  preview?: McpAddPreview;
  submitBlock?: McpAddSubmitBlock;
  /** Add trusts the fresh folder in the same step. */
  trustFolder: boolean;
}

function namesIn(data: Pick<McpResponse, "servers">, scope: McpScope): string[] {
  return data.servers.filter((server) => server.scope === scope).map((server) => server.name);
}

/** Whether a value references P2W_PASSWORD, which the route refuses as the transport would: the transport's own rule. */
function referencesWebPassword(config: McpServerConfig): boolean {
  return findWebPasswordField(config, { isCommandConfigValue, getConfigValueEnvVarNames: configValueEnvVarNames }) !== undefined;
}

/**
 * Everything the add pane shows for the draft: the paste parsed as the route
 * will parse it (derived names avoiding the names already in the file it goes
 * to), the server picked, the values sent, the preview, where it may go and
 * why Add waits. The route checks all of it again, and more.
 */
export function mcpAddAnalysis(draft: McpAddDraft, data: McpResponse, cwd: string | null): McpAddAnalysis {
  const projectMode = mcpAddProjectMode(data, cwd);
  const parseFor = (scope: McpScope) => parseMcpImport(draft.text, { rawPi: draft.rawPi, takenNames: namesIn(data, scope) });
  let parsed = parseFor(draft.scope ?? "global");
  let server = parsed.ok ? parsed.servers[Math.min(draft.server, parsed.servers.length - 1)] : undefined;
  // The paste's own hint (`pi mcp add -l`, `--scope project`) picks a project only where a decision
  // already trusts it: pasted text never preselects trusting a folder, which every folder inside inherits.
  const scope: McpScope = draft.scope ?? (server?.scopeHint === "project" && projectMode.kind === "write" ? "project" : "global");
  if (scope !== (draft.scope ?? "global")) {
    parsed = parseFor(scope);
    server = parsed.ok ? parsed.servers[Math.min(draft.server, parsed.servers.length - 1)] : undefined;
  }
  const empty: McpAddAnalysis = {
    parsed,
    name: draft.name ?? "",
    scope,
    projectMode,
    ...(projectMode.kind === "blocked" ? { projectBlock: projectMode.block } : {}),
    values: {},
    pasteSecrets: [],
    secretReferences: {},
    fieldProblems: {},
    secretPaths: [],
    trustFolder: false,
  };
  // MCP off keeps the preview: the user can still read what the paste holds.
  const writesOff = mcpWritesOff(data.mcp);
  if (!server) return { ...empty, submitBlock: { kind: writesOff ? "mcp-off" : "nothing" } };

  const name = draft.name ?? server.name;
  const values = mcpAddFieldValues(server, draft);
  const pasteSecrets = referenceableLiteralSecrets(server);
  const secretReferences = Object.fromEntries(pasteSecrets.flatMap((label) => {
    const reference = draft.secretReferences[label];
    return reference === undefined ? [] : [[label, reference]];
  }));
  const fill = fillMcpImportFields(server, values, secretReferences);
  const fieldProblems: Record<string, McpImportNote> = {};
  if (!fill.ok) {
    for (const note of fill.notes) {
      const id = note.params?.field;
      if (note.code !== "field-required" && typeof id === "string" && !(id in fieldProblems)) fieldProblems[id] = note;
    }
  }
  const secretPaths = mcpAddSecretPaths(server, values, secretReferences);
  const preview = mcpAddPreview(server, values, fill);
  // The parse checked the paste with its placeholders filled by samples; only now are the values the
  // user typed in place, and the route refuses what the SDK's validator refuses (`server-invalid`).
  const filledProblem = fill.ok ? validationProblem(name, fill.config) : undefined;
  const projectBlock: McpAddProjectBlock | undefined = projectMode.kind === "blocked"
    ? projectMode.block
    : secretPaths.length > 0
      ? { kind: "secret", fields: secretPaths, fixed: !secretPaths.every(mcpSecretPathTakesVariable) }
      : fileBlock("project", data);
  const taken = namesIn(data, scope);
  const file = data.files.find((item) => item.scope === scope);
  let submitBlock: McpAddSubmitBlock | undefined;
  if (writesOff) submitBlock = { kind: "mcp-off" };
  else if (!isValidServerName(name)) submitBlock = { kind: "name-invalid" };
  else if (taken.includes(name)) {
    submitBlock = { kind: "name-taken", name, suggestedName: suggestFreeName(name, taken), ...(file ? { path: file.path } : {}) };
  } else if (!fill.ok) {
    // A field by its label; one of the paste's secrets by where it sits.
    const labelOf = (note: McpImportNote) => {
      const id = String(note.params?.field ?? "");
      return server.fields.find((field) => field.id === id)?.label ?? id;
    };
    // A variable box still empty is asked for like any value not typed yet.
    const required = fill.notes.filter((note) => note.code === "field-required"
      || (note.code === "field-reference-invalid" && note.params?.problem === "missing"));
    submitBlock = required.length > 0
      ? { kind: "fields", fields: [...new Set(required.map(labelOf))] }
      : { kind: "field-invalid", fields: [...new Set(fill.notes.map(labelOf))] };
  } else if (filledProblem) {
    // A URL is shown as the preview shows it, so a password typed into it stays hidden.
    const params = filledProblem.problem === "url" ? { ...filledProblem, url: preview.target } : filledProblem;
    submitBlock = { kind: "config-invalid", note: { code: "invalid-config", params } };
  } else if (referencesWebPassword(fill.config)) submitBlock = { kind: "web-password" };
  else if (scope === "project" && projectBlock) submitBlock = { kind: "scope", block: projectBlock };
  else {
    const block = fileBlock(scope, data);
    if (block) submitBlock = { kind: "scope", block };
  }
  // The paste's own hint gives way to a project the server cannot go to (a literal secret in it).
  if (draft.scope === undefined && scope === "project" && projectBlock) return mcpAddAnalysis({ ...draft, scope: "global" }, data, cwd);
  return {
    parsed,
    server,
    name,
    scope,
    projectMode,
    ...(projectBlock ? { projectBlock } : {}),
    values,
    pasteSecrets,
    secretReferences,
    fill,
    fieldProblems,
    secretPaths,
    preview,
    ...(submitBlock ? { submitBlock } : {}),
    trustFolder: scope === "project" && projectMode.kind === "trust-and-write",
  };
}

/** The body of `POST /api/mcp { action: "add" }` for an analysis Add may send; the route parses the text again. */
export function mcpAddRequest(draft: McpAddDraft, analysis: McpAddAnalysis, confirmHostEnv?: readonly string[]) {
  return {
    action: "add" as const,
    text: draft.text,
    values: analysis.values,
    ...(Object.keys(analysis.secretReferences).length > 0 ? { secretReferences: { ...analysis.secretReferences } } : {}),
    server: analysis.server && analysis.parsed.ok ? analysis.parsed.servers.indexOf(analysis.server) : 0,
    name: analysis.name,
    scope: analysis.scope,
    rawPi: draft.rawPi,
    ...(analysis.trustFolder ? { trustFolder: true } : {}),
    ...(confirmHostEnv && confirmHostEnv.length > 0 ? { confirmHostEnv: [...confirmHostEnv] } : {}),
  };
}

/** The visible reason under the scope switch while Project is unavailable. */
export function mcpAddProjectBlockText(block: McpAddProjectBlock, t: Translate, displayPath: (path: string) => string): string {
  switch (block.kind) {
    case "trust-too-broad":
      return t(MCP_ADD_BREADTH_KEYS[block.breadth.kind], { path: displayPath(block.breadth.path) });
    case "secret":
      return t(block.fixed ? "mcp.add.projectBlocked.secretFixed" : "mcp.add.projectBlocked.secret", { fields: block.fields.join(", ") });
    case "file-problem":
      return t("mcp.add.projectBlocked.file-problem", { path: displayPath(block.path), reason: t(`mcp.fileProblem.${block.reason}`) });
    default:
      return t(MCP_ADD_PROJECT_BLOCK_KEYS[block.kind]);
  }
}

export const MCP_ADD_PROJECT_BLOCK_KEYS: Record<Exclude<McpAddProjectBlock["kind"], "trust-too-broad" | "secret" | "file-problem">, string> = {
  "no-project": "mcp.add.projectBlocked.no-project",
  "project-not-listed": "mcp.add.projectBlocked.project-not-listed",
  "trust-unreadable": "mcp.add.projectBlocked.trust-unreadable",
  "project-untrusted": "mcp.add.projectBlocked.project-untrusted",
  "untrusted-decision": "mcp.add.projectBlocked.untrusted-decision",
  "folder-not-fresh": "mcp.add.projectBlocked.folder-not-fresh",
};

export const MCP_ADD_BREADTH_KEYS: Record<FreshFolderTrustBreadth["kind"], string> = {
  home: "mcp.add.projectBlocked.trust-too-broad.home",
  root: "mcp.add.projectBlocked.trust-too-broad.root",
  "contains-home": "mcp.add.projectBlocked.trust-too-broad.contains-home",
  "contains-agent-dir": "mcp.add.projectBlocked.trust-too-broad.contains-agent-dir",
  "contains-folder": "mcp.add.projectBlocked.trust-too-broad.contains-folder",
  "contains-project": "mcp.add.projectBlocked.trust-too-broad.contains-project",
  "too-many-folders": "mcp.add.projectBlocked.trust-too-broad.too-many-folders",
};

export type McpAddActionRequest = Extract<McpActionRequest, { action: "add" }>;
