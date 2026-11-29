# 08 · API

## 1. Konventionen

- Alle Routen unter `/api/workflows/**` sind hinter dem Web-Passwort (`proxy.ts`) und unterliegen den bestehenden Request-Prüfungen (`lib/request-security.ts`).
- Request und Response sind JSON. Fehler folgen dem Stil der übrigen Pi-Web-Routen: `{ "error": "<lesbare Meldung>", "code": "<maschinenlesbar>", "details"?: … }` mit passendem HTTP-Status.
- Listen sind cursor-basiert: `?limit=` (Default 50, max. 200) und `?cursor=`; Antwort `{ items, nextCursor }`.
- Schreibende Aufrufe auf Workflows verlangen `versionId` (optimistische Sperre, `409 version_conflict`).
- Typen liegen in `lib/workflows/api-types.ts` und werden von Client und Server geteilt.

## 2. Workflows

| Methode und Pfad | Request | Response |
|---|---|---|
| `GET /api/workflows` | `?q=&tag=&active=&scope=&cursor=&limit=&sort=updated\|name\|lastRun` | `{ items: WorkflowListItem[], nextCursor }` |
| `POST /api/workflows` | `{ name?, workflow?: Partial<WorkflowFile>, scope?: "global"\|"project", projectCwd? }` | `201 WorkflowFile` |
| `GET /api/workflows/[id]` | – | `{ workflow: WorkflowFile, issues: Issue[], activation: ActivationState }` |
| `PUT /api/workflows/[id]` | `{ workflow: WorkflowFile, versionId, source?: "editor"\|"autosave"\|"builder" }` | `{ workflow, issues, activation }` · `409 version_conflict` |
| `PATCH /api/workflows/[id]` | `{ name?, tags?, settings?, versionId }` | wie PUT |
| `DELETE /api/workflows/[id]` | `?keepExecutions=1` | `204`; aktive werden vorher deaktiviert; Datei nach `.trash/` |
| `POST /api/workflows/[id]/duplicate` | `{ name? }` | `201 WorkflowFile` (inaktiv) |
| `POST /api/workflows/[id]/activate` | `{ active: boolean, cancelRunning?: boolean }` | `{ activation }` · `422 activation_failed` mit `details.issues` |
| `POST /api/workflows/[id]/run` | `{ workflow?: WorkflowFile, triggerNode?, destinationNode?, runData?, pinData?, startItems? }` | `202 { executionId }` |
| `GET /api/workflows/[id]/versions` | `?cursor=` | `{ items: { versionId, createdAt, source, nodeCount }[] }` |
| `GET /api/workflows/[id]/versions/[versionId]` | – | `{ workflow }` |
| `POST /api/workflows/[id]/versions/[versionId]/restore` | `{ versionId }` (aktuelle, für Sperre) | `{ workflow }` |
| `GET /api/workflows/[id]/export` | `?format=n8n` (Default) | JSON-Datei, `Content-Disposition: attachment`; Credentials nur als `{ id, name }` |
| `POST /api/workflows/import` | `{ json \| url }` | `201 { workflow, warnings[] }` (Mapping-Hinweise bei n8n-Typen, nach MVP) |
| `POST /api/workflows/[id]/test-webhook` | `{ nodeName }` | `{ testUrl, expiresAt }` |
| `DELETE /api/workflows/[id]/test-webhook` | – | `204` |

```ts
interface WorkflowListItem {
  id: string; name: string; active: boolean; tags: string[]; scope: "global" | "project"; projectCwd?: string;
  triggerTypes: string[]; updatedAt: string; issueCount: number;
  lastExecution?: { id: string; status: ExecutionStatus; startedAt: string };
  cost7dUsd: number;
}
interface ActivationState { active: boolean; error?: string; issues?: Issue[]; webhookUrls?: string[]; nextRunAt?: string }
```

`POST /run` mit `workflow` führt den **übergebenen Editor-Stand** aus (ungespeicherte Änderungen); ohne `workflow` den gespeicherten. Manuelle Ausführung, nutzt Pin-Data.

## 3. Executions

| Methode und Pfad | Request | Response |
|---|---|---|
| `GET /api/workflows/executions` | `?workflowId=&status=&mode=&from=&to=&customData[key]=value&cursor=&limit=` | `{ items: ExecutionSummary[], nextCursor, running: number, queued: number }` |
| `DELETE /api/workflows/executions` | `{ ids?: string[], filter?: {…} }` | `{ deleted }`; laufende werden übersprungen |
| `GET /api/workflows/executions/[id]` | `?includeData=1` | `{ execution: ExecutionSummary, workflow?: WorkflowFile, runData?: RunData, agentRuns }` |
| `POST /api/workflows/executions/[id]/stop` | – | `{ status }` |
| `POST /api/workflows/executions/[id]/retry` | `{ useCurrentWorkflow: boolean }` | `202 { executionId }` |
| `POST /api/workflows/executions/[id]/resume` | `{ token? , data? }` | `{ status }` (Wait mit Webhook-Resume aus dem UI; Approval nach MVP) |
| `GET /api/workflows/executions/[id]/binary/[binaryId]` | `?download=1` | Datei-Stream mit `Content-Type` |
| `GET /api/workflows/executions/events` | `?executionId=` oder `?workflowId=` oder ohne (alle) | SSE: `ExecutionEvent` (02 §13), Heartbeat alle 30 s als `{ type: "heartbeat" }` wie die Agent-Streams |

```ts
interface ExecutionSummary {
  id: string; workflowId: string; workflowName: string; mode: ExecutionMode; status: ExecutionStatus;
  createdAt: string; startedAt?: string; stoppedAt?: string; waitTill?: string; durationMs?: number;
  retryOf?: string; retrySuccessId?: string; parentExecutionId?: string;
  costUsd: number; tokens: Usage; errorMessage?: string; errorNode?: string; customData?: CustomData;
}
```

## 4. Katalog und Editor-Helfer

| Methode und Pfad | Request | Response |
|---|---|---|
| `GET /api/workflows/node-types` | – | `{ nodeTypes: NodeTypeDescription[], registryErrors }` (ohne `execute`, nur Beschreibungen; Cache per `ETag`) |
| `POST /api/workflows/node-options` | `{ nodeType, method, parameters, cwd? }` | `{ options: { name, value, description? }[] }` (dynamische Optionen: Modelle, Skills, MCP-Server, Projekte, Profile, Workflows, Sessions) |
| `GET /api/workflows/agents` | `?cwd=` | `{ profiles: AgentCatalogEntry[] }` |
| `POST /api/workflows/agents` | `{ scope, cwd?, profile }` | `201 { profile }` (über `saveSubagentProfile`) |
| `POST /api/workflows/expression/preview` | siehe 03 §5 | `{ ok, value?, type?, error? }` |
| `POST /api/workflows/validate` | `{ workflow }` | `{ issues }` |

```ts
interface AgentCatalogEntry {
  name: string; displayName: string; description: string; color?: string; scope: SubagentScope;
  model?: string; thinking?: string; skills?: string[] | "discover"; mcp: boolean; tools: string[];
}
```

## 5. Credentials und Variablen

| Methode und Pfad | Request | Response |
|---|---|---|
| `GET /api/workflows/credentials` | `?type=` | `{ items: { id, name, type, createdAt, updatedAt, usedBy: { workflowId, name }[] }[] }` (nie Werte) |
| `GET /api/workflows/credential-types` | – | `{ types: CredentialTypeDescription[] }` |
| `POST /api/workflows/credentials` | `{ name, type, data }` | `201 { id, name, type }` |
| `GET /api/workflows/credentials/[id]` | – | `{ id, name, type, data: masked }` (Secrets als `"__secret__"`) |
| `PUT /api/workflows/credentials/[id]` | `{ name?, data? }` (`"__secret__"` = unverändert lassen) | `{ id, name, type }` |
| `DELETE /api/workflows/credentials/[id]` | – | `204` · `409 credential_in_use` mit Liste (`?force=1` erlaubt) |
| `POST /api/workflows/credentials/[id]/test` | – | `{ ok, message }` |
| `GET /api/workflows/variables` | – | `{ items: { key, value, updatedAt }[] }` |
| `PUT /api/workflows/variables` | `{ items: { key, value }[] }` (vollständige Liste) | `{ items }`; Schlüssel `^[A-Za-z_][A-Za-z0-9_]{0,63}$` |

## 6. Settings, Betrieb

| Methode und Pfad | Request | Response |
|---|---|---|
| `GET /api/workflows/settings` | – | `GlobalWorkflowSettings` |
| `PUT /api/workflows/settings` | Teilobjekt | `GlobalWorkflowSettings` |
| `GET /api/workflows/health` | – | `{ status: "ready"\|"passive"\|"starting"\|"migration_failed"\|"error", lockOwnerPid?, running, queued, waiting, nextTriggerAt?, dbSizeBytes, version }`; HTTP 200 bei ready/passive, sonst 503. **Ohne Passwort erreichbar** (Docker-Healthcheck), gibt dann nur `{ status }` zurück |
| `POST /api/workflows/backup` | – | `{ path }` (Snapshot nach `~/.pi/agent/backups/workflows-<zeit>/`) |
| `GET /api/workflows/insights` | `?from=&to=&workflowId=` | Aggregationen (nach MVP) |

```ts
interface GlobalWorkflowSettings {
  timezone: string; publicUrl?: string;
  maxConcurrentExecutions: number; maxQueueLength: number; maxExecutionTimeout: number;
  pruneMaxAgeDays: number; pruneMaxCount: number; versionsMaxPerWorkflow: number; pruneAgentSessions: boolean;
  providerRateLimits: Record<string, { requestsPerMinute: number }>;
  showWorkflowSessionsInSidebar: boolean;
}
```

## 7. Builder (P3b)

| Methode und Pfad | Request | Response |
|---|---|---|
| `POST /api/workflows/[id]/builder` | `{ message, provider?, modelId?, thinkingLevel? }` | `{ sessionId }` (legt die Builder-Session an oder nimmt die bestehende, sendet die Nachricht) |
| `GET /api/workflows/[id]/builder/proposal` | – | `{ proposal?: { id, workflow, diff, issues, createdAt } }` |
| `POST /api/workflows/[id]/builder/proposal/[proposalId]` | `{ action: "accept"\|"reject", versionId, nodeNames?: string[] }` | `{ workflow }` (accept speichert mit `source: "builder"`) |
| `PUT /api/workflows/[id]/builder/draft` | `{ workflow }` | `204` (ungespeicherter Editor-Stand, den `workflow_get` liest) |

Der Chat selbst läuft über die bestehenden Agent-Routen (`/api/agent/[id]`, `/api/agent/[id]/events`).

## 8. Öffentliche Routen (ohne Web-Passwort)

| Pfad | Zweck |
|---|---|
| `ALL /webhook/[...path]` | Produktions-Webhooks (07 §4) |
| `ALL /webhook-test/[...path]` | Test-Webhooks |
| `ALL /webhook-waiting/[executionId]/[token]` | Resume von Wait-Nodes; `token` ist ein 32-Byte-Zufallswert, gespeichert als SHA-256-Hash; einmalig gültig |
| `GET /api/workflows/health` | nur `{ status }` ohne Login |

## 9. Statuscodes (Auswahl)

| Code | HTTP | Bedeutung |
|---|---|---|
| `not_found` | 404 | Workflow, Execution oder Credential fehlt |
| `version_conflict` | 409 | `versionId` veraltet |
| `validation_failed` | 422 | Schemafehler beim Speichern (nur Strukturfehler; semantische Issues blockieren das Speichern nicht) |
| `activation_failed` | 422 | Aktivierung abgelehnt |
| `manager_passive` | 409 | Aktion braucht den aktiven Manager (Aktivieren, Queue) |
| `manager_unavailable` | 503 | Manager nicht bereit (Migration, Start) |
| `queue_full` | 503 | Queue voll |
| `credential_in_use` | 409 | Credential wird verwendet |
| `execution_not_running` | 409 | Stop für beendete Execution |
