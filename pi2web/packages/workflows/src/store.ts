// Workflow files are the source of truth (D7, 01-data-model.md §1–§2.4); the DB
// keeps an index for lists and search plus the version history.

import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import { dirname, join, resolve } from "node:path";
import { writePrivateFileAtomicSync } from "./atomic-file.ts";
import { parseJson, transaction } from "./db/index.ts";
import { isValidId, newId } from "./ids.ts";
import { isTriggerType, type NodeTypeRegistry } from "./registry.ts";
import { buildWorkflowFile, checkWorkflowStructure, isWorkflowFile, normalizeTags } from "./schema.ts";
import type { Issue, WorkflowFile, WorkflowSettings } from "./types.ts";

export type VersionSource = "editor" | "autosave" | "builder" | "import" | "restore" | "external";

export interface WorkflowStoreOptions {
  dir: string;
  trashDir: string;
  registry: () => NodeTypeRegistry;
  validate: (workflow: WorkflowFile) => Issue[];
  /**
   * Whether a project's workflows may run (12 §4 Project Trust): an explicit trust decision,
   * not merely a folder that needs none. Without it every project counts as trusted (tests).
   */
  isProjectTrusted?: (cwd: string) => boolean;
}

export class WorkflowStoreError extends Error {
  readonly code: string;
  readonly status: number;
  readonly details?: unknown;

  constructor(code: string, message: string, status: number, details?: unknown) {
    super(message);
    this.code = code;
    this.status = status;
    this.details = details;
    this.name = "WorkflowStoreError";
  }
}

export interface IndexedWorkflow {
  id: string;
  name: string;
  active: boolean;
  tags: string[];
  triggerTypes: string[];
  filePath: string;
  scope: "global" | "project";
  projectCwd?: string;
  versionId: string;
  updatedAt: string;
  issues: Issue[];
}

/** Where a project keeps its workflows (01 §1). */
export function projectWorkflowsDir(cwd: string): string {
  return join(cwd, ".pi", "workflows");
}

export const PROJECT_NOT_TRUSTED = "project_not_trusted" as const;

const TRASH_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
const AUTOSAVE_VERSION_INTERVAL_MS = 5 * 60 * 1000;
const MAX_FILE_BYTES = 16 * 1024 * 1024;

export class WorkflowStore {
  private readonly db: DatabaseSync;
  private readonly options: WorkflowStoreOptions;

  constructor(db: DatabaseSync, options: WorkflowStoreOptions) {
    this.db = db;
    this.options = options;
    mkdirSync(options.dir, { recursive: true });
  }

  /** The file of an indexed workflow, or where a new global one goes. */
  private filePath(id: string): string {
    if (!isValidId(id)) throw new WorkflowStoreError("not_found", "Workflow not found", 404);
    const row = this.db.prepare(`SELECT file_path FROM workflow_index WHERE id = ?`).get(id) as { file_path: string } | undefined;
    return row?.file_path ?? join(this.options.dir, `${id}.json`);
  }

  // ---- project folders (01 §1) -------------------------------------------------------------

  projects(): { cwd: string; addedAt: string; trusted: boolean }[] {
    return (this.db.prepare(`SELECT cwd, added_at FROM workflow_projects ORDER BY cwd`).all() as { cwd: string; added_at: string }[])
      .map((row) => ({ cwd: row.cwd, addedAt: row.added_at, trusted: this.isTrusted(row.cwd) }));
  }

  addProject(cwd: string): string {
    const path = resolve(cwd);
    this.db.prepare(`INSERT INTO workflow_projects (cwd, added_at) VALUES (?, ?) ON CONFLICT (cwd) DO NOTHING`).run(path, new Date().toISOString());
    return path;
  }

  /** Forgets the folder; its files stay. */
  removeProject(cwd: string): void {
    const path = resolve(cwd);
    transaction(this.db, () => {
      this.db.prepare(`DELETE FROM workflow_projects WHERE cwd = ?`).run(path);
      this.db.prepare(`DELETE FROM workflow_index WHERE scope = 'project' AND project_cwd = ?`).run(path);
    });
  }

  isTrusted(cwd: string): boolean {
    try {
      return this.options.isProjectTrusted ? this.options.isProjectTrusted(cwd) : true;
    } catch {
      return false;
    }
  }

  /** Where the workflow lives; undefined when it is not indexed. */
  scopeOf(id: string): { scope: "global" | "project"; projectCwd?: string } | undefined {
    const row = this.db.prepare(`SELECT scope, project_cwd FROM workflow_index WHERE id = ?`).get(id) as { scope: "global" | "project"; project_cwd: string | null } | undefined;
    if (!row) return undefined;
    return row.scope === "project" && row.project_cwd ? { scope: "project", projectCwd: row.project_cwd } : { scope: "global" };
  }

  /** The issue a project workflow of an untrusted folder has: it never activates or runs. */
  trustIssue(id: string): Issue | undefined {
    const scope = this.scopeOf(id);
    if (scope?.scope !== "project" || !scope.projectCwd || this.isTrusted(scope.projectCwd)) return undefined;
    return { severity: "error", code: PROJECT_NOT_TRUSTED, message: `The project ${scope.projectCwd} is not trusted; trust it before its workflows run` };
  }

  private triggerTypes(workflow: WorkflowFile): string[] {
    const registry = this.options.registry();
    return [...new Set(workflow.nodes.filter((node) => isTriggerType(registry.get(node.type))).map((node) => node.type))];
  }

  private readFile(path: string): { workflow?: WorkflowFile; issues: Issue[] } {
    let parsed: unknown;
    try {
      const stat = statSync(path);
      if (stat.size > MAX_FILE_BYTES) return { issues: [{ severity: "error", code: "schema", message: "Workflow file is too large" }] };
      parsed = JSON.parse(readFileSync(path, "utf8"));
    } catch (error) {
      return { issues: [{ severity: "error", code: "schema", message: `Invalid JSON: ${error instanceof Error ? error.message : String(error)}` }] };
    }
    const structural = checkWorkflowStructure(parsed);
    if (structural.length) return { issues: structural };
    return { workflow: parsed as WorkflowFile, issues: [] };
  }

  /** The project a file belongs to, from its location (undefined: global). */
  private projectOfPath(path: string): string | undefined {
    for (const { cwd } of this.db.prepare(`SELECT cwd FROM workflow_projects`).all() as { cwd: string }[]) {
      if (dirname(resolve(path)) === resolve(projectWorkflowsDir(cwd))) return cwd;
    }
    return undefined;
  }

  private writeIndex(workflow: WorkflowFile, path: string, issues: Issue[]): void {
    const stat = statSync(path);
    const project = this.projectOfPath(path);
    this.db.prepare(`INSERT INTO workflow_index (id, name, active, tags, trigger_types, file_path, scope, project_cwd, version_id,
        updated_at, file_mtime_ms, file_size, issues) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (id) DO UPDATE SET name = excluded.name, active = excluded.active, tags = excluded.tags,
        trigger_types = excluded.trigger_types, file_path = excluded.file_path, scope = excluded.scope, project_cwd = excluded.project_cwd,
        version_id = excluded.version_id, updated_at = excluded.updated_at, file_mtime_ms = excluded.file_mtime_ms,
        file_size = excluded.file_size, issues = excluded.issues`).run(
      workflow.id, workflow.name, workflow.active ? 1 : 0, JSON.stringify(workflow.tags), JSON.stringify(this.triggerTypes(workflow)),
      path, project ? "project" : "global", project ?? workflow.meta.projectCwd ?? null, workflow.versionId, workflow.updatedAt, Math.floor(stat.mtimeMs), stat.size,
      issues.length ? JSON.stringify(issues) : null,
    );
  }

  private writeBrokenIndex(id: string, path: string, issues: Issue[]): void {
    const stat = statSync(path);
    const project = this.projectOfPath(path);
    this.db.prepare(`INSERT INTO workflow_index (id, name, active, tags, trigger_types, file_path, scope, project_cwd, version_id, updated_at,
        file_mtime_ms, file_size, issues) VALUES (?, ?, 0, '[]', '[]', ?, ?, ?, '', ?, ?, ?, ?)
      ON CONFLICT (id) DO UPDATE SET name = excluded.name, active = 0, file_path = excluded.file_path, scope = excluded.scope,
        project_cwd = excluded.project_cwd, version_id = '', file_mtime_ms = excluded.file_mtime_ms, file_size = excluded.file_size,
        issues = excluded.issues`).run(
      id, `${id}.json`, path, project ? "project" : "global", project ?? null, new Date(stat.mtimeMs).toISOString(), Math.floor(stat.mtimeMs), stat.size, JSON.stringify(issues),
    );
  }

  private addVersion(workflow: WorkflowFile, source: VersionSource): void {
    if (source === "autosave") {
      const last = this.db.prepare(`SELECT created_at FROM workflow_versions WHERE workflow_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1`).get(workflow.id) as { created_at: string } | undefined;
      if (last && Date.now() - Date.parse(last.created_at) < AUTOSAVE_VERSION_INTERVAL_MS) return;
    }
    this.db.prepare(`INSERT OR REPLACE INTO workflow_versions (workflow_id, version_id, created_at, source, snapshot) VALUES (?, ?, ?, ?, ?)`)
      .run(workflow.id, workflow.versionId, new Date().toISOString(), source, JSON.stringify(workflow));
  }

  /**
   * Reconciles the index with the files (01 §1): new and externally changed files are indexed
   * (an external change also gets a version), removed files leave the index.
   * Returns the ids whose file changed outside Pi2Web.
   */
  syncIndex(): { changed: string[]; removed: string[] } {
    const indexed = new Map((this.db.prepare(`SELECT id, file_path, file_mtime_ms, file_size, version_id FROM workflow_index`).all() as
      { id: string; file_path: string; file_mtime_ms: number; file_size: number; version_id: string }[]).map((row) => [row.id, row]));
    const changed: string[] = [];
    const seen = new Set<string>();
    // The global folder first: on an id that exists twice, the global file wins.
    const dirs = [this.options.dir, ...(this.db.prepare(`SELECT cwd FROM workflow_projects ORDER BY cwd`).all() as { cwd: string }[]).map((row) => projectWorkflowsDir(row.cwd))];
    for (const dir of dirs) {
      let entries;
      try {
        entries = readdirSync(dir, { withFileTypes: true });
      } catch {
        continue; // a project folder that is gone or has no workflows yet
      }
      for (const entry of entries) {
        if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
        const id = entry.name.slice(0, -5);
        if (!isValidId(id)) continue;
        if (seen.has(id)) {
          console.warn(`[workflow] ${join(dir, entry.name)} has the id of another workflow and is skipped`);
          continue;
        }
        seen.add(id);
        const path = join(dir, entry.name);
        const stat = statSync(path);
        const row = indexed.get(id);
        if (row && row.file_path === path && row.file_mtime_ms === Math.floor(stat.mtimeMs) && row.file_size === stat.size) continue;
        const { workflow, issues } = this.readFile(path);
        if (!workflow || workflow.id !== id) {
          this.writeBrokenIndex(id, path, workflow ? [{ severity: "error", code: "schema", message: "File name and workflow id differ" }] : issues);
          continue;
        }
        const semantic = this.options.validate(workflow);
        transaction(this.db, () => {
          this.writeIndex(workflow, path, semantic);
          if (row && row.version_id !== workflow.versionId) this.addVersion(workflow, "external");
        });
        if (row) changed.push(id);
      }
    }
    const removed = [...indexed.keys()].filter((id) => !seen.has(id));
    for (const id of removed) this.db.prepare(`DELETE FROM workflow_index WHERE id = ?`).run(id);
    this.purgeTrash();
    return { changed, removed };
  }

  /** The folders the trigger manager watches for external changes. */
  watchedDirs(): string[] {
    return [this.options.dir, ...this.projects().map((project) => projectWorkflowsDir(project.cwd))];
  }

  private purgeTrash(): void {
    if (!existsSync(this.options.trashDir)) return;
    for (const entry of readdirSync(this.options.trashDir)) {
      const path = join(this.options.trashDir, entry);
      try {
        if (Date.now() - statSync(path).mtimeMs > TRASH_RETENTION_MS) rmSync(path, { force: true });
      } catch {
        // A file that vanished meanwhile needs nothing.
      }
    }
  }

  list(query: { q?: string; tag?: string; active?: boolean; scope?: "global" | "project"; projectCwd?: string } = {}): IndexedWorkflow[] {
    const rows = this.db.prepare(`SELECT * FROM workflow_index ORDER BY updated_at DESC`).all() as Record<string, unknown>[];
    const q = query.q?.trim().toLowerCase();
    const tag = query.tag?.trim().toLowerCase();
    return rows
      .map((row): IndexedWorkflow => ({
        id: row.id as string,
        name: row.name as string,
        active: row.active === 1,
        tags: parseJson<string[]>(row.tags, []),
        triggerTypes: parseJson<string[]>(row.trigger_types, []),
        filePath: row.file_path as string,
        scope: row.scope as "global" | "project",
        ...(row.project_cwd ? { projectCwd: row.project_cwd as string } : {}),
        versionId: row.version_id as string,
        updatedAt: row.updated_at as string,
        issues: [
          ...(row.scope === "project" && row.project_cwd && !this.isTrusted(row.project_cwd as string)
            ? [{ severity: "error" as const, code: "project_not_trusted" as const, message: `The project ${row.project_cwd as string} is not trusted` }]
            : []),
          ...parseJson<Issue[]>(row.issues, []),
        ],
      }))
      .filter((item) => (q ? item.name.toLowerCase().includes(q) || item.tags.some((value) => value.toLowerCase().includes(q)) : true))
      .filter((item) => (tag ? item.tags.some((value) => value.toLowerCase() === tag) : true))
      .filter((item) => (query.active === undefined ? true : item.active === query.active))
      .filter((item) => (query.scope ? item.scope === query.scope : true))
      .filter((item) => (query.projectCwd ? item.scope === "project" && item.projectCwd === resolve(query.projectCwd) : true));
  }

  get(id: string): WorkflowFile | undefined {
    const path = this.filePath(id);
    if (!existsSync(path)) return undefined;
    const { workflow, issues } = this.readFile(path);
    if (!workflow) throw new WorkflowStoreError("invalid_workflow_file", issues[0]?.message ?? "Invalid workflow file", 422, { issues });
    return workflow;
  }

  require(id: string): WorkflowFile {
    const workflow = this.get(id);
    if (!workflow) throw new WorkflowStoreError("not_found", "Workflow not found", 404);
    return workflow;
  }

  /** Webhook-like nodes get a stable id once; it is their default path (01 §2.1). */
  private assignWebhookIds(workflow: WorkflowFile): void {
    const registry = this.options.registry();
    for (const node of workflow.nodes) {
      if (!node.webhookId && registry.get(node.type)?.definition.webhook) node.webhookId = globalThis.crypto.randomUUID();
    }
  }

  private write(workflow: WorkflowFile, source: VersionSource | null, target?: string): WorkflowFile {
    if (Array.isArray(workflow.nodes)) this.assignWebhookIds(workflow);
    const structural = checkWorkflowStructure(workflow);
    const [problem] = structural;
    if (problem) throw new WorkflowStoreError("validation_failed", problem.message, 422, { issues: structural });
    const path = target ?? this.filePath(workflow.id);
    mkdirSync(join(path, ".."), { recursive: true });
    writePrivateFileAtomicSync(path, `${JSON.stringify(workflow, null, 2)}\n`);
    const issues = this.options.validate(workflow);
    transaction(this.db, () => {
      this.writeIndex(workflow, path, issues);
      if (source) this.addVersion(workflow, source);
    });
    return workflow;
  }

  /**
   * A new workflow, global or in a project's `.pi/workflows/` (`projectCwd`, which joins the
   * project folders the index reads).
   */
  create(partial: Partial<WorkflowFile> & Record<string, unknown>, source: VersionSource = "editor", target: { projectCwd?: string } = {}): WorkflowFile {
    const workflow = buildWorkflowFile({ ...partial, id: undefined as never });
    const dir = target.projectCwd ? projectWorkflowsDir(this.addProject(target.projectCwd)) : this.options.dir;
    while (existsSync(join(dir, `${workflow.id}.json`)) || this.scopeOf(workflow.id)) workflow.id = newId();
    return this.write(workflow, source, join(dir, `${workflow.id}.json`));
  }

  /** Saves a full workflow; `expectedVersionId` guards against lost updates (01 §2.4). */
  save(input: WorkflowFile, expectedVersionId: string, source: VersionSource = "editor"): WorkflowFile {
    const current = this.require(input.id);
    if (current.versionId !== expectedVersionId) {
      throw new WorkflowStoreError("version_conflict", "The workflow was changed in the meantime", 409, { workflow: current });
    }
    if (!isWorkflowFile({ ...input, schemaVersion: 1 })) {
      const structural = checkWorkflowStructure(input);
      throw new WorkflowStoreError("validation_failed", structural[0]?.message ?? "Invalid workflow", 422, { issues: structural });
    }
    const workflow: WorkflowFile = {
      ...input,
      schemaVersion: 1,
      id: current.id,
      active: current.active,
      tags: normalizeTags(input.tags),
      createdAt: current.createdAt,
      updatedAt: new Date().toISOString(),
      versionId: newId(),
    };
    return this.write(workflow, source);
  }

  patch(id: string, changes: { name?: string; tags?: string[]; settings?: WorkflowSettings }, expectedVersionId: string): WorkflowFile {
    const current = this.require(id);
    return this.save({
      ...current,
      ...(typeof changes.name === "string" && changes.name.trim() ? { name: changes.name.trim().slice(0, 128) } : {}),
      ...(changes.tags ? { tags: changes.tags } : {}),
      ...(changes.settings ? { settings: changes.settings } : {}),
    }, expectedVersionId);
  }

  /** Activation state is no edit: no new versionId (07 §1.2). */
  setActive(id: string, active: boolean): WorkflowFile {
    const current = this.require(id);
    if (current.active === active) return current;
    return this.write({ ...current, active }, null);
  }

  /** Writes staticData a trigger or node changed, without a new version. */
  saveStaticData(id: string, staticData: Record<string, unknown>): void {
    const current = this.get(id);
    if (!current) return;
    if (JSON.stringify(current.staticData) === JSON.stringify(staticData)) return;
    this.write({ ...current, staticData }, null);
  }

  delete(id: string): void {
    const path = this.filePath(id);
    if (!existsSync(path)) throw new WorkflowStoreError("not_found", "Workflow not found", 404);
    mkdirSync(this.options.trashDir, { recursive: true });
    renameSync(path, join(this.options.trashDir, `${id}.json`));
    this.db.prepare(`DELETE FROM workflow_index WHERE id = ?`).run(id);
  }

  /** `versionsMaxPerWorkflow` (01 §5): keeps the newest versions of every workflow. */
  pruneVersions(maxPerWorkflow: number): number {
    return Number(this.db.prepare(`DELETE FROM workflow_versions WHERE rowid IN (
      SELECT rowid FROM (SELECT rowid, ROW_NUMBER() OVER (PARTITION BY workflow_id ORDER BY created_at DESC, rowid DESC) AS n FROM workflow_versions) WHERE n > ?)`).run(maxPerWorkflow).changes);
  }

  versions(id: string, limit = 50): { versionId: string; createdAt: string; source: VersionSource; nodeCount: number }[] {
    const rows = this.db.prepare(`SELECT version_id, created_at, source, snapshot FROM workflow_versions WHERE workflow_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?`)
      .all(id, Math.min(Math.max(limit, 1), 200)) as { version_id: string; created_at: string; source: VersionSource; snapshot: string }[];
    return rows.map((row) => ({
      versionId: row.version_id,
      createdAt: row.created_at,
      source: row.source,
      nodeCount: parseJson<WorkflowFile | null>(row.snapshot, null)?.nodes.length ?? 0,
    }));
  }

  version(id: string, versionId: string): WorkflowFile | undefined {
    const row = this.db.prepare(`SELECT snapshot FROM workflow_versions WHERE workflow_id = ? AND version_id = ?`).get(id, versionId) as { snapshot: string } | undefined;
    return row ? parseJson<WorkflowFile | undefined>(row.snapshot, undefined) : undefined;
  }
}
