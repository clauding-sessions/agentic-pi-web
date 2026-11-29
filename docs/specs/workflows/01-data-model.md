# 01 · Datenmodell

## 1. Ablage (D7)

```
~/.pi/agent/
  workflows/
    <workflowId>.json          Workflow-Definition (Quelle der Wahrheit)
    .trash/<workflowId>.json   gelöschte Workflows, 30 Tage
  workflows.db                 SQLite (WAL): Executions, Versionen, Credentials, Trigger-State, Queue, Audit
  workflows.db-wal / -shm
  workflows.key                Schlüssel für Credentials (0600), falls PI_WEB_ENCRYPTION_KEY fehlt
  workflows.lock               Single-Instance-Lock (proper-lockfile)
  workflow-data/
    <executionId>/<binaryId>   Binärdaten von Items
<projekt>/.pi/workflows/<workflowId>.json   Projekt-Workflows (nur nach Project Trust geladen)
```

- Der Pfad folgt `getAgentDir()` des SDK, damit `PI_CODING_AGENT_DIR` wie bei Pi wirkt.
- Workflow-Dateien MÜSSEN atomar geschrieben werden (`lib/atomic-file.ts`).
- Die Dateien sind die Quelle der Wahrheit für Workflows. Die DB hält einen **Index** (`workflow_index`) für Liste und Suche, der beim Start und bei jeder Dateiänderung (Watcher auf `workflows/`) abgeglichen wird. Eine Datei, die von außen geändert wurde (Git-Checkout, Handbearbeitung), wird erkannt: Der Index wird aktualisiert, ein aktiver Workflow wird mit der neuen Version neu aktiviert, und das UI eines offenen Editors zeigt „Workflow wurde extern geändert: neu laden / überschreiben“.
- Ungültige Dateien (JSON-Fehler, Schemafehler) erscheinen in der Liste mit Fehlerstatus und werden nie aktiviert.

## 2. Workflow-Datei

### 2.1 Typen

```ts
interface WorkflowFile {
  schemaVersion: 1;
  id: string;
  name: string;                       // 1..128 Zeichen
  active: boolean;
  nodes: WorkflowNode[];
  connections: Connections;
  settings: WorkflowSettings;
  staticData: Record<string, unknown>;  // Workflow-global und je Node: { global: {}, "node:<name>": {} }
  pinData: Record<string, Item[]>;      // Node-Name → Items (nur JSON-Teil, Binärdaten nicht pinbar)
  tags: string[];                       // frei, case-insensitive eindeutig
  versionId: string;                    // nanoid, neu bei jedem Speichern
  createdAt: string;
  updatedAt: string;
  meta: { builtWith?: "pi"; templateId?: string; builderSessionId?: string };
}

interface WorkflowNode {
  id: string;
  name: string;                         // eindeutig im Workflow, 1..128, kein "." am Anfang
  type: string;                         // "pi.agent", "core.if", "<plugin>.<node>"
  typeVersion: number;
  position: [number, number];           // Canvas-Koordinaten, Raster 20
  parameters: Record<string, ParameterValue>;
  credentials?: Record<string, { id: string; name: string }>;
  disabled?: boolean;
  notes?: string;
  notesInFlow?: boolean;
  retryOnFail?: boolean;
  maxTries?: number;                    // 2..10, Default 3
  waitBetweenTries?: number;            // ms, 0..300000, Default 1000
  onError?: "stopWorkflow" | "continueRegularOutput" | "continueErrorOutput";
  executeOnce?: boolean;
  alwaysOutputData?: boolean;
  webhookId?: string;                   // nur Webhook-artige Nodes, stabil über Umbenennungen
}

type ParameterValue =
  | string | number | boolean | null
  | ParameterValue[]
  | { [key: string]: ParameterValue }
  | ResourceLocatorValue;               // { __rl: true, mode: "list" | "id" | "url", value: string }

// Ein String, der mit "=" beginnt, ist eine Expression (siehe 03).

type ConnectionType = "main" | "ai_model" | "ai_subagent" | "ai_skills" | "ai_mcp" | "ai_tools"
                    | "ai_tool" | "ai_memory" | "ai_outputParser";

interface Connection { node: string; type: ConnectionType; index: number }
type Connections = {
  [sourceNodeName: string]: { [type in ConnectionType]?: (Connection[] | null)[] };
  // äußeres Array: Ausgangs-Index der Quelle; inneres Array: Ziele
};
```

Sub-Nodes verbinden sich wie bei n8n **vom Sub-Node zum Root-Node**: `connections["Pi Model"].ai_model[0] = [{ node: "Pi Agent", type: "ai_model", index: 0 }]`.

### 2.2 Settings

```ts
interface WorkflowSettings {
  timezone?: string;                    // IANA; fehlt → globale Workflow-Einstellung → "UTC"
  errorWorkflow?: string;               // Workflow-ID
  executionTimeout?: number;            // Sekunden, -1 = aus (Default), max 86400
  saveDataSuccessExecution?: "all" | "none";   // Default "all"
  saveDataErrorExecution?: "all" | "none";     // Default "all"
  saveManualExecutions?: boolean;              // Default true
  saveExecutionProgress?: boolean;             // Default true (D1: Resume nach Neustart)
  autoResumeCrashed?: boolean;                 // Default false: abgestürzte Läufe nicht automatisch fortsetzen (02 §8)
  concurrency?: number;                        // 1..32, fehlt → nur globales Limit
  callerPolicy?: "any" | "none";               // Default "any"
  missedRuns?: "skip" | "runOnce" | "runAll";  // Default "runOnce" (D1)
  missedRunsMax?: number;                      // nur runAll, Default 10
  budget?: { maxCostUsd?: number; maxTokens?: number };   // Summe aller Agent-Nodes einer Execution (D9)
  notify?: "never" | "onError" | "always";     // Web-Push, Default "onError"
}
```

### 2.3 Validierung
Beim Speichern und Laden MUSS die Datei gegen ein typebox-Schema geprüft werden (`lib/workflows/schema.ts`). Zusätzlich gibt es **semantische Prüfungen**, deren Ergebnis als Liste von `Issue { nodeName?, severity: "error" | "warning", code, message }` zurückkommt:

| Code | Schwere | Regel |
|---|---|---|
| `duplicate_node_name` | error | Node-Namen eindeutig |
| `unknown_node_type` | error | Typ in der Registry vorhanden (sonst Platzhalter-Node, siehe 11) |
| `dangling_connection` | error | Ziel- und Quell-Node existieren, Index innerhalb der deklarierten Ein-/Ausgänge |
| `invalid_parameter` | error | Parameter passt zum `properties`-Schema des Typs (Expressions werden nur auf Syntax geprüft) |
| `missing_required` | error | Pflichtparameter gesetzt (sichtbar laut `displayOptions`) |
| `missing_credential` | error | Pflicht-Credential zugewiesen und vorhanden |
| `missing_agent_profile` | error | referenziertes Agent-Profil existiert |
| `subnode_unconnected` | warning | Sub-Node ohne Root-Node |
| `subnode_cardinality` | error | z. B. mehr als ein `ai_model` an einem Agent |
| `no_trigger` | warning (error beim Aktivieren) | mindestens ein Trigger |
| `webhook_path_conflict` | error beim Aktivieren | Pfad und Methode eindeutig über alle aktiven Workflows |
| `unreachable_node` | warning | Node von keinem Trigger erreichbar |

Speichern ist mit Fehlern erlaubt (Arbeitsstand); **Aktivieren nicht**.

### 2.4 Speichern und Konflikte
- `PUT` sendet die erwartete `versionId`. Weicht sie von der gespeicherten ab, antwortet der Server `409 version_conflict` mit der aktuellen Version (kein stilles Überschreiben, Lost-Update-Schutz).
- Jedes erfolgreiche Speichern schreibt eine Zeile in `workflow_versions` (siehe unten). Autosave (Default aus) speichert 2 s nach der letzten Änderung, legt aber nur alle 5 Minuten eine Version an.

## 3. Items

```ts
interface Item {
  json: Record<string, unknown>;        // MUSS ein Objekt sein; Primitive werden als { value } verpackt
  binary?: Record<string, BinaryRef>;
  pairedItem?: PairedItem | PairedItem[];
  error?: { message: string; description?: string; node: string };   // bei continueRegularOutput
}
interface PairedItem { item: number; input?: number }
interface BinaryRef {
  id: string;                           // Datei unter workflow-data/<executionId>/<id>
  fileName?: string; mimeType: string; fileSize: number;
  fileExtension?: string; directory?: string;
}
```

- Binärdaten unter 64 KB KÖNNEN zusätzlich inline (`data`, Base64) mitgeführt werden, damit kleine Dateien ohne Plattenzugriff fließen; die Persistenz speichert sie trotzdem als Datei.
- Grenzen (Settings, Defaults): max. 10 000 Items pro Node-Ausgabe, max. 16 MB JSON pro Node-Run, max. 100 MB Binärdaten pro Execution. Überschreitung → Node-Fehler `item_limit_exceeded`.

## 4. SQLite-Schema

`node:sqlite` (`DatabaseSync`), `PRAGMA journal_mode=WAL`, `foreign_keys=ON`, `busy_timeout=5000`. Alle Zugriffe laufen über `lib/workflows/db/index.ts`. Kein ORM, vorbereitete Statements.

```sql
CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL);

CREATE TABLE workflow_index (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, active INTEGER NOT NULL,
  tags TEXT NOT NULL,                       -- JSON-Array
  trigger_types TEXT NOT NULL,              -- JSON-Array, für Listen-Icons
  file_path TEXT NOT NULL, scope TEXT NOT NULL CHECK (scope IN ('global','project')),
  project_cwd TEXT, version_id TEXT NOT NULL, updated_at TEXT NOT NULL,
  file_mtime_ms INTEGER NOT NULL, file_size INTEGER NOT NULL,
  issues TEXT                               -- JSON, Validierungsfehler
);

CREATE TABLE workflow_versions (
  workflow_id TEXT NOT NULL, version_id TEXT NOT NULL, created_at TEXT NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('editor','autosave','builder','import','restore','external')),
  snapshot TEXT NOT NULL,                   -- komplette WorkflowFile als JSON
  PRIMARY KEY (workflow_id, version_id)
);
CREATE INDEX workflow_versions_by_time ON workflow_versions (workflow_id, created_at DESC);

CREATE TABLE executions (
  id TEXT PRIMARY KEY,
  workflow_id TEXT NOT NULL, workflow_version_id TEXT NOT NULL, workflow_name TEXT NOT NULL,
  mode TEXT NOT NULL CHECK (mode IN ('manual','trigger','webhook','retry','integrated','error','builder_test')),
  status TEXT NOT NULL CHECK (status IN ('new','running','waiting','success','error','canceled','crashed')),
  trigger_node TEXT, created_at TEXT NOT NULL, started_at TEXT, stopped_at TEXT, wait_till TEXT,
  retry_of TEXT REFERENCES executions(id) ON DELETE SET NULL, retry_success_id TEXT,
  parent_execution_id TEXT,                 -- Sub-Workflow-Aufrufe
  cost_usd REAL NOT NULL DEFAULT 0, tokens_input INTEGER NOT NULL DEFAULT 0,
  tokens_output INTEGER NOT NULL DEFAULT 0, tokens_cache_read INTEGER NOT NULL DEFAULT 0,
  error_message TEXT, error_node TEXT,
  custom_data TEXT,                         -- JSON, $execution.customData, max 10 Keys
  owner_pid INTEGER,                        -- Prozess, der die Execution führt (Crash-Erkennung)
  heartbeat_at TEXT                         -- alle 10 s aktualisiert, solange running
);
CREATE INDEX executions_by_workflow ON executions (workflow_id, created_at DESC);
CREATE INDEX executions_by_status ON executions (status, created_at);
CREATE INDEX executions_waiting ON executions (wait_till) WHERE status = 'waiting';

CREATE TABLE execution_data (
  execution_id TEXT PRIMARY KEY REFERENCES executions(id) ON DELETE CASCADE,
  workflow_snapshot TEXT NOT NULL,          -- WorkflowFile, eingefroren
  resolved_profiles TEXT,                   -- JSON: aufgelöste Agent-Profile je Agent-Node
  run_data TEXT NOT NULL,                   -- JSON: RunData
  execution_stack TEXT,                     -- JSON, nur bei running/waiting
  waiting_state TEXT,                       -- JSON: Wait-/Approval-Details, Resume-Token-Hash
  trigger_payload TEXT                      -- JSON, ggf. gekürzt
);

CREATE TABLE execution_agent_runs (
  execution_id TEXT NOT NULL REFERENCES executions(id) ON DELETE CASCADE,
  node_name TEXT NOT NULL, run_index INTEGER NOT NULL, item_index INTEGER NOT NULL,
  session_id TEXT NOT NULL, session_path TEXT, agent_profile TEXT,
  provider TEXT, model_id TEXT, status TEXT NOT NULL,
  cost_usd REAL NOT NULL DEFAULT 0, tokens_input INTEGER NOT NULL DEFAULT 0,
  tokens_output INTEGER NOT NULL DEFAULT 0, started_at TEXT NOT NULL, stopped_at TEXT,
  PRIMARY KEY (execution_id, node_name, run_index, item_index)
);
CREATE INDEX agent_runs_by_session ON execution_agent_runs (session_id);

CREATE TABLE execution_queue (
  execution_id TEXT PRIMARY KEY REFERENCES executions(id) ON DELETE CASCADE,
  workflow_id TEXT NOT NULL, enqueued_at TEXT NOT NULL, priority INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE trigger_state (
  workflow_id TEXT NOT NULL, node_id TEXT NOT NULL,
  last_fired_at TEXT, next_due_at TEXT, cursor TEXT,   -- cursor: Polling-Trigger (JSON)
  last_error TEXT, PRIMARY KEY (workflow_id, node_id)
);

CREATE TABLE webhooks (
  method TEXT NOT NULL, path TEXT NOT NULL,            -- normalisiert, ohne führenden Slash
  workflow_id TEXT NOT NULL, node_id TEXT NOT NULL,
  is_dynamic INTEGER NOT NULL,                         -- Pfad mit :params
  path_segments INTEGER NOT NULL,
  PRIMARY KEY (method, path)
);

CREATE TABLE credentials (
  id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE, type TEXT NOT NULL,
  data_encrypted BLOB NOT NULL,                        -- AES-256-GCM: iv(12) | tag(16) | ciphertext
  key_id TEXT NOT NULL,                                -- für Schlüsselrotation
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);

CREATE TABLE variables (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL);

CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);   -- globale Workflow-Settings (JSON)

CREATE TABLE persistent_agent_sessions (
  workflow_id TEXT NOT NULL, node_id TEXT NOT NULL, memory_key TEXT NOT NULL,
  session_id TEXT NOT NULL, session_path TEXT NOT NULL, updated_at TEXT NOT NULL,
  PRIMARY KEY (workflow_id, node_id, memory_key)
);

CREATE TABLE audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, action TEXT NOT NULL,
  workflow_id TEXT, execution_id TEXT, credential_id TEXT, details TEXT
);
```

### 4.1 RunData

```ts
type RunData = Record<string /* nodeName */, NodeRun[]>;
interface NodeRun {
  startTime: number;                    // epoch ms
  executionTime: number;                // ms
  executionStatus: "success" | "error" | "canceled" | "waiting" | "running";
  source: ({ previousNode: string; previousNodeOutput?: number; previousNodeRun?: number } | null)[];
  data?: { main: (Item[] | null)[] };   // je Ausgang
  error?: NodeError;
  hints?: { message: string; type: "info" | "warning" }[];
  metadata?: { agentRuns?: { itemIndex: number; sessionId: string }[]; subExecutionId?: string; tries?: number };
}
interface NodeError {
  name: string; message: string; description?: string; code?: string;
  itemIndex?: number; httpCode?: number; stack?: string;   // stack nur im Log, nicht im UI-Default
}
```

- `saveDataSuccessExecution: "none"` speichert für erfolgreiche Executions nur die Zeile in `executions` (Status, Zeiten, Kosten), kein `execution_data`.
- Secrets (Credential-Werte und Strings, die als Secret markiert sind) MÜSSEN vor dem Persistieren aus `run_data` und `trigger_payload` maskiert werden (siehe 12).

## 5. Migrationen

- Jede Migration ist `lib/workflows/db/migrations/NNN-name.ts` mit `up(db)`. Es gibt kein `down`; Rollback läuft über Backup (siehe 12).
- Beim Start: Lock nehmen → Migrationen in einer Transaktion je Migration → `schema_migrations` → erst dann Trigger aktivieren. Ein Fehler stoppt den Workflow-Manager, der Healthcheck meldet `migration_failed`, der Chat bleibt nutzbar.
- **Workflow-Dateien** haben `schemaVersion`; Upgrades laufen beim Laden im Speicher und werden beim nächsten Speichern geschrieben.
- **Node-Typversionen**: Ein Node behält seine `typeVersion`. Neue Versionen eines Node-Typs sind neue Einträge in `NodeType.versions`, optional mit `migrate()`; das UI bietet „Auf neueste Version aktualisieren“ an.

## 6. Pruning und Speicherverbrauch

Globale Settings (Defaults):

| Setting | Default | Wirkung |
|---|---|---|
| `pruneMaxAgeDays` | 14 | Executions älter als N Tage löschen (außer `waiting`) |
| `pruneMaxCount` | 10 000 | höchstens N Executions behalten (älteste zuerst löschen) |
| `pruneIntervalMinutes` | 60 | Lauf des Pruning-Jobs |
| `versionsMaxPerWorkflow` | 200 | ältere Versionen löschen (Versionen mit Executions der letzten 14 Tage bleiben) |

Pruning löscht in Batches zu 500 Zeilen, entfernt die Binärverzeichnisse, führt danach `PRAGMA incremental_vacuum` aus und schreibt einen Audit-Eintrag. **Pi-Sessions der Agent-Runs werden nicht gelöscht**; sie gehören Pi. Es gibt aber eine Option `pruneAgentSessions` (Default aus), die Sessions von gelöschten Executions mitlöscht, über `deleteSessions()` (`lib/session-delete.ts`, hält laufende Sessions zurück und löscht Subagents mit).
