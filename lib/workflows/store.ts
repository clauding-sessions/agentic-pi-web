// [agentic-fork] Workflow files are the source of truth (D7, 01-data-model.md §1–§2.4); the DB
// keeps an index for lists and search plus the version history.

import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync } from "fs";
import type { DatabaseSync } from "node:sqlite";
import { join } from "path";
import { writePrivateFileAtomicSync } from "../atomic-file";
import { parseJson, transaction } from "./db/index";
import { isValidId, newId } from "./ids";
import { isTriggerType, type NodeTypeRegistry } from "./registry";
import { buildWorkflowFile, checkWorkflowStructure, isWorkflowFile, normalizeTags } from "./schema";
import type { Issue, WorkflowFile, WorkflowSettings } from "./types";

export type VersionSource = "editor" | "autosave" | "builder" | "import" | "restore" | "external";

export class WorkflowStoreError extends Error {
  constructor(readonly code: string, message: string, readonly status: number, readonly details?: unknown) {
    super(message);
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

const TRASH_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
const AUTOSAVE_VERSION_INTERVAL_MS = 5 * 60 * 1000;
const MAX_FILE_BYTES = 16 * 1024 * 1024;

export class WorkflowStore {
  constructor(
    private readonly db: DatabaseSync,
    private readonly options: {
      dir: string;
      trashDir: string;
      registry: () => NodeTypeRegistry;
      validate: (workflow: WorkflowFile) => Issue[];
    },
  ) {
    mkdirSync(options.dir, { recursive: true });
  }

  private filePath(id: string): string {
    if (!isValidId(id)) throw new WorkflowStoreError("not_found", "Workflow not found", 404);
    return join(this.options.dir, `${id}.json`);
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

  private writeIndex(workflow: WorkflowFile, path: string, issues: Issue[]): void {
    const stat = statSync(path);
    this.db.prepare(`INSERT INTO workflow_index (id, name, active, tags, trigger_types, file_path, scope, project_cwd, version_id,
        updated_at, file_mtime_ms, file_size, issues) VALUES (?, ?, ?, ?, ?, ?, 'global', ?, ?, ?, ?, ?, ?)
      ON CONFLICT (id) DO UPDATE SET name = excluded.name, active = excluded.active, tags = excluded.tags,
        trigger_types = excluded.trigger_types, file_path = excluded.file_path, project_cwd = excluded.project_cwd,
        version_id = excluded.version_id, updated_at = excluded.updated_at, file_mtime_ms = excluded.file_mtime_ms,
        file_size = excluded.file_size, issues = excluded.issues`).run(
      workflow.id, workflow.name, workflow.active ? 1 : 0, JSON.stringify(workflow.tags), JSON.stringify(this.triggerTypes(workflow)),
      path, workflow.meta.projectCwd ?? null, workflow.versionId, workflow.updatedAt, Math.floor(stat.mtimeMs), stat.size,
      issues.length ? JSON.stringify(issues) : null,
    );
  }

  private writeBrokenIndex(id: string, path: string, issues: Issue[]): void {
    const stat = statSync(path);
    this.db.prepare(`INSERT INTO workflow_index (id, name, active, tags, trigger_types, file_path, scope, version_id, updated_at,
        file_mtime_ms, file_size, issues) VALUES (?, ?, 0, '[]', '[]', ?, 'global', '', ?, ?, ?, ?)
      ON CONFLICT (id) DO UPDATE SET name = excluded.name, active = 0, file_path = excluded.file_path, version_id = '',
        file_mtime_ms = excluded.file_mtime_ms, file_size = excluded.file_size, issues = excluded.issues`).run(
      id, `${id}.json`, path, new Date(stat.mtimeMs).toISOString(), Math.floor(stat.mtimeMs), stat.size, JSON.stringify(issues),
    );
  }

  private addVersion(workflow: WorkflowFile, source: VersionSource): void {
    if (source === "autosave") {
      const last = this.db.prepare(`SELECT created_at FROM workflow_versions WHERE workflow_id = ? ORDER BY created_at DESC LIMIT 1`).get(workflow.id) as { created_at: string } | undefined;
      if (last && Date.now() - Date.parse(last.created_at) < AUTOSAVE_VERSION_INTERVAL_MS) return;
    }
    this.db.prepare(`INSERT OR REPLACE INTO workflow_versions (workflow_id, version_id, created_at, source, snapshot) VALUES (?, ?, ?, ?, ?)`)
      .run(workflow.id, workflow.versionId, new Date().toISOString(), source, JSON.stringify(workflow));
  }

  /**
   * Reconciles the index with the files (01 §1): new and externally changed files are indexed
   * (an external change also gets a version), removed files leave the index.
   * Returns the ids whose file changed outside Pi Web.
   */
  syncIndex(): { changed: string[]; removed: string[] } {
    const indexed = new Map((this.db.prepare(`SELECT id, file_mtime_ms, file_size, version_id FROM workflow_index`).all() as
      { id: string; file_mtime_ms: number; file_size: number; version_id: string }[]).map((row) => [row.id, row]));
    const changed: string[] = [];
    const seen = new Set<string>();
    for (const entry of readdirSync(this.options.dir, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
      const id = entry.name.slice(0, -5);
      if (!isValidId(id)) continue;
      seen.add(id);
      const path = join(this.options.dir, entry.name);
      const stat = statSync(path);
      const row = indexed.get(id);
      if (row && row.file_mtime_ms === Math.floor(stat.mtimeMs) && row.file_size === stat.size) continue;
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
    const removed = [...indexed.keys()].filter((id) => !seen.has(id));
    for (const id of removed) this.db.prepare(`DELETE FROM workflow_index WHERE id = ?`).run(id);
    this.purgeTrash();
    return { changed, removed };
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

  list(query: { q?: string; tag?: string; active?: boolean } = {}): IndexedWorkflow[] {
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
        issues: parseJson<Issue[]>(row.issues, []),
      }))
      .filter((item) => (q ? item.name.toLowerCase().includes(q) || item.tags.some((value) => value.toLowerCase().includes(q)) : true))
      .filter((item) => (tag ? item.tags.some((value) => value.toLowerCase() === tag) : true))
      .filter((item) => (query.active === undefined ? true : item.active === query.active));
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

  private write(workflow: WorkflowFile, source: VersionSource | null): WorkflowFile {
    if (Array.isArray(workflow.nodes)) this.assignWebhookIds(workflow);
    const structural = checkWorkflowStructure(workflow);
    if (structural.length) throw new WorkflowStoreError("validation_failed", structural[0].message, 422, { issues: structural });
    const path = this.filePath(workflow.id);
    writePrivateFileAtomicSync(path, `${JSON.stringify(workflow, null, 2)}\n`);
    const issues = this.options.validate(workflow);
    transaction(this.db, () => {
      this.writeIndex(workflow, path, issues);
      if (source) this.addVersion(workflow, source);
    });
    return workflow;
  }

  create(partial: Partial<WorkflowFile> & Record<string, unknown>, source: VersionSource = "editor"): WorkflowFile {
    const workflow = buildWorkflowFile({ ...partial, id: undefined as never });
    if (existsSync(this.filePath(workflow.id))) workflow.id = newId();
    return this.write(workflow, source);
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
      SELECT rowid FROM (SELECT rowid, ROW_NUMBER() OVER (PARTITION BY workflow_id ORDER BY created_at DESC) AS n FROM workflow_versions) WHERE n > ?)`).run(maxPerWorkflow).changes);
  }

  versions(id: string, limit = 50): { versionId: string; createdAt: string; source: VersionSource; nodeCount: number }[] {
    const rows = this.db.prepare(`SELECT version_id, created_at, source, snapshot FROM workflow_versions WHERE workflow_id = ? ORDER BY created_at DESC LIMIT ?`)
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
