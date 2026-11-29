# Agentic Workflows für Pi Web: Implementierungsplan

Status: Entwurf v1 (2026-11-29) · Branch `ccr-19f59d2d-j6pb93`

Ziel: Pi Web um einen **Workflow-Modus nach dem Vorbild von n8n** erweitern. Damit kann man visuell Workflows bauen, Trigger festlegen (Zeitplan, Webhook, Ereignisse) und Pi-Agenten mit eigenem Prompt, Modell, Subagent-Modellen, Skills, MCP-Servern und Tools automatisch ausführen. Die Ausführungen werden protokolliert, man kann sie nachvollziehen, debuggen und wiederholen.

---

## 0. Rahmenbedingungen und Grundsatzentscheidungen

### 0.1 Konflikt mit dem Upstream-Scope
`CONTRIBUTING.md` des Upstream-Projekts schließt **Scheduler, langlaufende Background-Agents und neue Betriebsmodi ausdrücklich aus**. Für unseren Fork heißt das:

- Der Workflow-Modus wird nie upstream gemergt. Wir pflegen ihn **dauerhaft als Fork-Feature**.
- Damit Upstream-Releases (aktuell v0.20.0, pi 1.7.0) weiter einfach gemergt werden können, wird alles **in eigenen Verzeichnissen isoliert**: `lib/workflows/**`, `app/api/workflows/**`, `app/workflows/**`, `components/workflows/**`, `docs/agents/workflows.md`.
- Bestehende Dateien werden nur an **wenigen, klar definierten Stellen** angefasst (siehe §9). Jede dieser Stellen bekommt einen Kommentar `// [agentic-fork]`, damit Merge-Konflikte schnell zu finden sind.
- Pi selbst (`@earendil-works/*`) wird **nicht gepatcht**. Wir nutzen nur die öffentlichen SDK-APIs und die bestehenden Pi-Web-Abstraktionen (`startRpcSession`, `session.send`, `session.onEvent`).

### 0.2 Lizenz: n8n nachbauen, nicht kopieren
n8n steht unter der *Sustainable Use License* (fair-code), nicht unter MIT. Daraus folgt:

- **UX, Interaktionsmuster, Layout und das Workflow-JSON-Format übernehmen wir** (Formate und Bedienkonzepte sind nicht geschützt). Das ist ausdrücklich gewollt.
- **Keinen n8n-Quellcode, keine Icons, keine Logos und keine Assets übernehmen.** Wir implementieren alles selbst in React. Icons kommen aus einem MIT-Set (z. B. Lucide) oder werden selbst gezeichnet.
- Der Name „n8n“ erscheint nur in Doku und Import-Dialog („n8n-Workflow importieren“), nicht im Branding.

### 0.3 Prinzipien
1. **Ein Workflow-Lauf ist eine normale Pi-Session.** Jeder Agent-Node erzeugt eine echte `.jsonl`-Session unter `~/.pi/agent/sessions/`. Man kann sie in der Sidebar öffnen, live mitlesen, eingreifen (Steer, Stop) und forken, wie einen Subagent. So bleibt die Extension-Kompatibilität erhalten (AGENTS.md: „extensions … must behave the same here“).
2. **Battle-tested heißt:** resumierbare Ausführungen, Crash-Recovery, Concurrency-Limits, Idempotenz, Budgets, lückenlose Protokolle und eine Testpyramide mit Soak- und Chaos-Tests (§10).
3. **n8n-Parität vor Eigenerfindung:** Wo n8n ein bewährtes Konzept hat (Items, Expressions, Pin-Data, Error-Workflow, Execute Step), übernehmen wir es 1:1.

---

## 1. Funktionsumfang (Feature-Matrix n8n → Pi Web)

| n8n-Feature | Pi Web Agentic | Phase |
|---|---|---|
| Workflow-Liste mit Tags, Suche, Aktiv-Schalter | ✔ 1:1 | P1 |
| Canvas-Editor (Nodes, Kanten, Zoom, Minimap, Sticky Notes) | ✔ 1:1 | P1 |
| Node Creator (Tab, Suche, Kategorien) | ✔ 1:1 | P1 |
| NDV (Input / Parameter / Output) mit Table/JSON/Schema | ✔ 1:1 | P1 |
| Drag-and-Drop-Mapping Input → Parameter | ✔ | P2 |
| Expressions `{{ $json.x }}` mit Autocomplete und Live-Vorschau | ✔ | P1/P2 |
| Execute Workflow / Execute Step / partielle Ausführung | ✔ | P1/P4 |
| Pin Data | ✔ | P4 |
| Executions-Liste, Filter, Detailansicht auf dem Canvas | ✔ | P1 |
| Retry (mit Original- oder aktuellem Workflow), „Debug in editor“ | ✔ | P4 |
| Schedule-, Webhook-, Manual-, Error-, Sub-Workflow-Trigger | ✔ | P2 |
| Chat Trigger (gehostete Chat-Seite) | ✔ | P6 |
| Form Trigger / Form-Node | ✔ | P6 |
| AI Agent (Cluster-Node mit Model/Memory/Tools/Parser) | ✔ als **Pi Agent** mit Subnodes | P0/P3 |
| Credentials (verschlüsselt) | ✔ | P2 |
| Retry on fail, Continue on fail / Error-Output | ✔ | P4 |
| Wait-Node, Human-in-the-loop („Send and wait for approval“) | ✔ | P4 |
| Workflow-Settings (Zeitzone, Error-Workflow, Timeout, Daten speichern) | ✔ | P2 |
| Versionshistorie | ✔ | P5 |
| Import/Export, Copy-Paste von Nodes als JSON (n8n-kompatibel) | ✔ | P5 |
| Concurrency Control, Execution-Pruning | ✔ | P5 |
| Insights (Läufe, Fehler, Laufzeit, Kosten) | ✔ inkl. Token- und Kosten-Tracking | P6 |
| Evaluations (Testdatensätze für Agent-Workflows) | ✔ | P6 |
| AI Workflow Builder (Workflow per Prompt erzeugen) | ✔ **„Build with pi“** | P5 (offene Frage) |
| Templates-Galerie | ✔ lokal, mitgeliefert | P6 |
| 400+ App-Integrationen | über **MCP** und HTTP Request; nur wenige native Nodes | – |
| User-Management / RBAC / Projekte | offene Frage (§12) | – |
| Queue Mode mit Redis und Workern | ✖ (Single-Process; siehe §5.6) | – |

---

## 2. Datenmodell

### 2.1 Workflow (n8n-kompatibel)
Das Format folgt n8ns Workflow-JSON, damit Import, Export und Copy-Paste zwischen beiden Tools möglich sind:

```ts
interface Workflow {
  id: string;                    // nanoid
  name: string;
  active: boolean;
  nodes: WorkflowNode[];
  connections: Connections;      // n8n-Format: { [sourceName]: { main: [[{ node, type, index }]], ai_model: … } }
  settings: WorkflowSettings;
  staticData?: Record<string, unknown>; // z. B. Polling-Cursor eines Triggers
  pinData?: Record<string, Item[]>;
  tags: string[];
  versionId: string;             // ändert sich bei jedem Speichern
  createdAt: string; updatedAt: string;
  meta?: { templateId?: string; builtWith?: "pi" };
}

interface WorkflowNode {
  id: string; name: string;      // name ist eindeutig, Expressions referenzieren ihn
  type: string;                  // "pi.agent", "pi.scheduleTrigger", "core.if", …
  typeVersion: number;           // für Migrationen
  position: [number, number];
  parameters: Record<string, unknown>; // Werte oder "={{ expression }}"
  credentials?: Record<string, { id: string; name: string }>;
  disabled?: boolean; notes?: string; notesInFlow?: boolean;
  retryOnFail?: boolean; maxTries?: number; waitBetweenTries?: number;
  onError?: "stopWorkflow" | "continueRegularOutput" | "continueErrorOutput";
  executeOnce?: boolean; alwaysOutputData?: boolean;
}

interface WorkflowSettings {
  timezone: string;              // Default: Systemzeitzone
  errorWorkflow?: string;
  executionTimeout?: number;     // Sekunden, -1 = aus
  saveDataSuccessExecution: "all" | "none";
  saveDataErrorExecution: "all" | "none";
  saveManualExecutions: boolean;
  saveExecutionProgress: boolean; // nach jedem Node persistieren (für Resume)
  concurrency?: number;          // max. parallele Läufe dieses Workflows
  callerPolicy: "workflowsFromSameOwner" | "any" | "none";
  budget?: { maxCostUsd?: number; maxTokens?: number }; // Pi-spezifisch, über alle Agent-Nodes summiert
}
```

### 2.2 Items
Wie in n8n fließt zwischen Nodes ein Array von Items: `{ json: object, binary?: { [key]: BinaryRef }, pairedItem?: { item: number, input?: number } }`. Über `pairedItem` funktionieren `$('Node').item` und die Item-Verknüpfung im NDV.

### 2.3 Execution
```ts
interface Execution {
  id: string; workflowId: string; workflowVersionId: string;
  workflowSnapshot: Workflow;    // eingefroren, für Retry "mit Original"
  mode: "manual" | "trigger" | "webhook" | "retry" | "integrated" | "error" | "evaluation";
  status: "new" | "running" | "waiting" | "success" | "error" | "canceled" | "crashed";
  startedAt: string; stoppedAt?: string; waitTill?: string;
  retryOf?: string; retrySuccessId?: string;
  triggerInfo: { node: string; payloadRef?: string };
  data: RunData;                 // pro Node: [{ startTime, executionTime, data: { main: Item[][] }, error?, source }]
  executionStack?: StackEntry[]; // nur bei waiting/running, für Resume
  agentRuns: { node: string; sessionId: string; model: string; tokens: Usage; costUsd: number }[];
  costUsd: number; tokens: Usage;
}
```

### 2.4 Persistenz (Vorschlag: Hybrid)
- **Workflows als JSON-Dateien** in `~/.pi/agent/workflows/<id>.json`, passend zu Pis dateibasiertem Ansatz. Sie lassen sich per Git versionieren und von Hand diffen. Optional gibt es Projekt-Workflows unter `<projekt>/.pi/workflows/`; die greifen erst nach Project Trust (`lib/project-trust.ts`).
- **Executions, Versionen, Credentials, Trigger-State und Webhook-Registrierungen in SQLite** über das in Node ≥ 22.13 eingebaute `node:sqlite` (Datei `~/.pi/agent/workflows.db`, WAL-Modus). Es gibt keine neue native Abhängigkeit, und Executions lassen sich filtern und paginieren.
- **Binärdaten** (Dateien, Screenshots, Uploads) liegen in `~/.pi/agent/workflow-data/<executionId>/`. Die Items enthalten nur eine Referenz.
- Schema-Migrationen sind versioniert (`lib/workflows/db/migrations/NNN-*.ts`), mit Tests für Up-Migrationen aus jeder älteren Version.
- Pruning wie n8n: `maxAge` (Default 14 Tage) und `maxCount` (Default 10 000). Ein Job räumt stündlich auf, Binärdaten inklusive.

---

## 3. Node-Katalog

### 3.1 Trigger
| Node | Beschreibung |
|---|---|
| **Manual Trigger** | „Execute workflow“ im Editor |
| **Schedule Trigger** | Intervall (Sekunden bis Monate) oder Cron, mehrere Regeln pro Node, Zeitzone aus den Workflow-Settings. Policy für verpasste Läufe: *überspringen* / *einmal nachholen* / *alle nachholen (max. N)* |
| **Webhook** | `GET/POST/PUT/PATCH/DELETE/HEAD` unter `/webhook/<path>` (Produktion) und `/webhook-test/<path>` (Editor lauscht einmalig). Auth: keine / Header-Token / Basic / HMAC-Signatur (GitHub-, Stripe-kompatibel). Response-Modi: *sofort*, *wenn letzter Node fertig*, *via „Respond to Webhook“*. Pfadparameter `/:id`, Binary-Upload, Rate-Limit |
| **Chat Trigger** | Gehostete Chat-Seite `/chat/<workflowId>` (öffentlich oder mit Passwort) bzw. Einbettung; Gesprächsverlauf wird per Session-Memory fortgesetzt |
| **Form Trigger** | Gehostetes Formular `/form/<path>`, Felder definierbar, mehrseitig über den Form-Node |
| **Execute Workflow Trigger** | Workflow lässt sich als Sub-Workflow aufrufen, mit definiertem Input-Schema |
| **Error Trigger** | Startet, wenn ein Workflow fehlschlägt, der diesen als Error-Workflow eingetragen hat |
| **Pi Session Trigger** *(Pi-spezifisch)* | Reagiert auf Session-Ereignisse: Run beendet, Fehler, Kostenschwelle, Session in Projekt X erstellt |
| **File Trigger** *(Pi-spezifisch)* | Datei/Ordner in einem erlaubten Root wurde erstellt, geändert oder gelöscht (Debounce, Glob) |
| **Git Trigger** *(Pi-spezifisch)* | Polling eines lokalen Repos oder Remotes: neuer Commit, neuer Branch oder Tag |
| **RSS / IMAP / Polling HTTP** | P6, über einen generischen „Polling Trigger“ mit `staticData`-Cursor |

### 3.2 Pi-Agent-Cluster (Herzstück)
Wie n8ns *AI Agent* ist **Pi Agent** ein Root-Node. Seine Konfiguration hängt als **Sub-Nodes mit gestrichelten Verbindungen unterhalb** des Nodes, wie bei n8n (`ai_languageModel`, `ai_tool`, `ai_memory`, `ai_outputParser`):

```
                ┌──────────────┐
   main ───────▶│   Pi Agent   │───────▶ main (Ergebnis-Items)
                └──┬──┬──┬──┬──┘
       Model ◇─────┘  │  │  └─────◇ Output Parser
       Subagents ◇────┘  └────◇ Skills / MCP / Tools / Memory
```

**Pi Agent: Parameter (Haupt-Node)**
- **Projekt / cwd**: Picker über bestehende Projekte (`lib/project-groups.ts`) oder als Expression. Optional **Git-Worktree pro Ausführung** (`lib/worktree.ts`) mit Cleanup-Policy *immer* / *nur bei Erfolg* / *nie*.
- **Prompt**: Expression-fähig, mit Templates. **Anhänge**: Binärdaten bzw. Bilder aus vorherigen Nodes (`lib/image-attachments.ts`).
- **Systemprompt**: Pi-Default / anhängen / ersetzen (`lib/exact-system-prompt.ts`).
- **Ausführung pro Item** *(Default)* oder **einmal für alle Items** (`executeOnce`).
- **Session-Modus**: *neue Session je Lauf* / *persistente Session fortsetzen* (Key per Expression, z. B. `{{ $json.ticketId }}` für dauerhaftes Gedächtnis je Ticket) / *von Vorlage-Session forken* (`lib/session-fork.ts`).
- **Limits**: Max. Turns, Timeout, **Max. Kosten (USD)**, Max. Tokens. Bei Überschreitung bricht der Lauf ab (`abort`) und der Node schlägt mit `BudgetExceeded` fehl.
- **Umgang mit Extension-Dialogen** (headless: niemand kann antworten): *abbrechen (cancel-Antwort)* / *Default-Wert* / *an einen Menschen eskalieren* (Push-Benachrichtigung, die Execution geht auf `waiting`, Antwort im Pi Web UI; siehe §5.5).
- **Ausgabe-Item**: `{ text, structured?, sessionId, sessionUrl, model, tokens, costUsd, durationMs, writtenFiles[], toolCalls, stopReason }`.

**Sub-Nodes**
| Sub-Node | Inhalt | Umsetzung |
|---|---|---|
| **Pi Model** | Provider/Modell (`lib/model-runtime.ts`), Reasoning-Level, **Fallback-Modelle** (bei Provider-Fehler oder Rate-Limit) | `initialModel`, `thinkingLevel` aus `RpcSessionStartOptions` |
| **Pi Subagent** (0..n) | Subagent-Profil wählen (`lib/subagents.ts`) oder inline definieren: Name, Beschreibung, **eigenes Modell**, Thinking, Tools, Skills, MCP, maxTurns, Worktree-Isolation, Hintergrund ja/nein | Workflow-scoped Profile werden der Session als zusätzliche Profilquelle übergeben (neuer Scope `workflow`, §9) |
| **Pi Skills** | Auswahl aus geladenen Skills (`/api/skills`); *alle* / *keine* / *Liste* | Ressourcen-Snapshot wie bei Subagents (`SubagentResourceSnapshot`) |
| **Pi MCP Servers** | Auswahl aus `mcp.json` (global/Projekt), Exposure: direkt / Tool Search / Code mode | `lib/mcp-host.ts`, Exposure-Logik aus `lib/builtin-extensions.ts` |
| **Pi Tools** | Preset (Coding / Read-only / Chat only / eigene Liste), Extensions-Auswahl, PowerShell | `toolNames`, `lib/tool-presets.ts` |
| **Workflow as Tool** | Ein anderer Workflow wird dem Agenten als Tool angeboten (n8n: *Call n8n Workflow Tool*) | Per-Session-Extension-Tool, die eine Sub-Execution startet |
| **HTTP Request Tool** | Eine definierte HTTP-Anfrage als Tool, mit Credential | wie oben |
| **Memory** | *Session* (Pi-Session = Gedächtnis) / *Window* (letzte N Workflow-Läufe als Kontext) | Session-Modus bzw. Kontext-Injektion |
| **Structured Output Parser** | JSON Schema (oder aus Beispiel generiert); der Agent muss passendes JSON liefern. Bei Fehlern gibt es automatisch einen Korrektur-Turn (max. N) | Validierung mit `typebox` (bereits Dependency) |

### 3.3 Flow-Nodes (n8n-Core)
IF · Switch (Regeln/Expression, n Ausgänge) · Merge (Append, Combine by field/position/all, SQL-ähnlich, Choose branch) · Loop Over Items (SplitInBatches) · Wait (Zeit / bis Datum / Webhook-Resume / Formular-Resume) · Filter · No-Op · Stop and Error · Execute Workflow (Sub-Workflow, sync/async) · Respond to Webhook · Sticky Note.

### 3.4 Daten-Nodes
Edit Fields (Set) · Code (JavaScript, „Run once for all items“ / „for each item“) · Aggregate · Split Out · Sort · Limit · Remove Duplicates (auch über Läufe hinweg, mit `staticData`) · Summarize · Rename Keys · Date & Time · Crypto · Compare Datasets · HTML extrahieren · Markdown ↔ HTML · XML/JSON · Convert to/Extract from File (CSV, JSON, XLSX via vorhandenes Tooling) · Compression.

### 3.5 Aktions-Nodes
HTTP Request (alle Auth-Typen, Pagination, Retry, cURL-Import wie n8n) · Execute Command (Bash im Projekt-cwd, `lib/project-command-env.ts`) · Read/Write Files (nur innerhalb der Allow-List `lib/file-access.ts`) · Git (status, diff, commit, push, branch) · **Pi Notify** (Web-Push über `lib/web-push.ts`) · **Pi Session** (Session umbenennen, archivieren, pinnen, Export als HTML/Markdown) · Send Email (SMTP) · **Send and Wait for Approval** (Human-in-the-loop über Push und UI-Karte; Antwort: genehmigen/ablehnen/Freitext) · **MCP Client** (beliebiges MCP-Tool direkt ohne Agent aufrufen; damit sind alle MCP-Integrationen ohne eigene Nodes erreichbar).

Native App-Nodes (Slack, Telegram, GitHub, Notion …) sind **nicht** geplant. Integrationen laufen über MCP-Server und HTTP Request, siehe offene Frage §12.

### 3.6 Node-Framework (Erweiterbarkeit)
Jeder Node-Typ ist eine Datei in `lib/workflows/nodes/<name>.ts`:
```ts
export const node: NodeType = {
  type: "core.if", version: 2, displayName, icon, group: ["flow"], description,
  inputs: ["main"], outputs: ["main", "main"], outputNames: ["true", "false"],
  properties: [ /* deklaratives Parameter-Schema: string, number, boolean, options,
                   collection, fixedCollection, json, code, model, cwd, credential …
                   inkl. displayOptions (show/hide abhängig von anderen Parametern) */ ],
  credentials?: [...],
  async execute(ctx) { /* ctx.getInputData(), ctx.getNodeParameter(name, itemIndex),
                          ctx.helpers.httpRequest, ctx.signal, ctx.logger … */ },
  trigger?: { activate(ctx), deactivate() }, // für Trigger-Nodes
  webhook?: { methods, handle(req) },
};
```
Die **UI baut das NDV-Formular automatisch aus `properties`**, wie n8n. Ein neuer Node braucht also kein eigenes UI. Spätere Option: Nodes aus Pi-Paketen laden (`pi.workflowNodes` in `package.json` eines Pi-Plugins).

---

## 4. Expression-Engine

- Syntax wie n8n: Parameterwerte mit Präfix `=` werden ausgewertet, `{{ … }}` enthält JavaScript.
- Kontextvariablen (n8n-kompatibel): `$json`, `$binary`, `$input.item/all()/first()/last()`, `$('Node Name').item/all()/first()/itemMatching(i)`, `$node["Name"]` (Legacy), `$prevNode`, `$workflow.{id,name,active}`, `$execution.{id,mode,resumeUrl,customData}`, `$vars` (globale Variablen), `$env` (opt-in, Allow-List), `$now`/`$today` (Luxon-DateTime in der Workflow-Zeitzone), `$runIndex`, `$itemIndex`, `$jmespath()`, `$if()`, `$ifEmpty()`, plus n8ns Extension-Methoden (`.toDateTime()`, `.isEmpty()`, `.extractDomain()` …, schrittweise).
- Pi-spezifisch: `$agent.sessionId`, `$agent.text`, `$agent.costUsd` als Kurzform für das letzte Pi-Agent-Ergebnis.
- **Sandbox**: Auswertung in `node:vm` mit eingefrorenem Kontext, ohne `require`, `process` und `globalThis`-Leaks, mit hartem Timeout (Default 1 s pro Expression).
- **Code-Node**: läuft in einem **Worker-Thread** (`worker_threads`) mit `resourceLimits` (Heap) und Timeout. So können Endlosschleifen den Server nicht blockieren. Ein Worker-Pool wird wiederverwendet. Optional per Setting erlaubte npm-Module (wie n8ns `NODE_FUNCTION_ALLOW_EXTERNAL`).
- **Editor-Unterstützung**: Autocomplete aus Kontext und Schema der Input-Daten, Inline-Ergebnisvorschau und Fehlermarkierung live (Auswertung über `POST /api/workflows/expression/preview` gegen die letzten Run- oder Pin-Daten).

---

## 5. Execution-Engine (Backend)

### 5.1 Ablauf
1. **Start**: Trigger, manuell, Webhook oder Sub-Workflow → `WorkflowRunner.run(workflowSnapshot, startNode, triggerItems, mode)`.
2. **Reihenfolge**: n8ns *v1 Execution Order*. Ein Zweig wird depth-first zu Ende ausgeführt, bevor der nächste dran ist; Merge-Nodes warten auf alle angeschlossenen Inputs. Es gibt einen Ausführungs-Stack (`executionStack`) und einen Wartebereich für Nodes mit mehreren Inputs.
3. **Pro Node**: Parameter je Item auflösen → `execute()` → Ausgabe validieren → `runData` anhängen → bei `saveExecutionProgress` sofort persistieren.
4. **Fehler**: `retryOnFail` (maxTries, waitBetweenTries mit Backoff), dann `onError`: stoppen / reguläre Ausgabe weiter / Fehlerausgang. Am Ende eines fehlgeschlagenen Laufs wird der Error-Workflow ausgelöst.
5. **Abbruch**: Jeder Node bekommt ein `AbortSignal`; der Pi-Agent-Node gibt es als `abort` an die Session weiter. Workflow-Timeout und Budget-Überschreitung lösen dasselbe Signal aus.
6. **Ende**: Status setzen, Kosten und Tokens aggregieren, Push-Benachrichtigung (konfigurierbar: nie / bei Fehler / immer), Pruning-Regeln anwenden.

### 5.2 Pi-Agent-Ausführung im Detail
```
startRpcSession(tempKey, "", cwd, { initialModel, thinkingLevel, toolNames,
                                    resources /* neu */, workflowRun /* neu */ })
  → Metadaten-Eintrag "pi-web:workflow-run" { workflowId, executionId, node } in die Session schreiben
  → session.onEvent(): Token/Kosten mitzählen (Budget), extension_ui_request abfangen (§5.5),
                      Fortschritt an Execution-Stream weiterreichen (Live-Ansicht im Canvas)
  → session.send({ type: "prompt", message, images })
  → auf agent_end warten (inkl. Subagent-Runs: hasUnsettledSubagentRun()), Timeout/Budget überwachen
  → get_last_assistant_text, get_session_stats, turn-written-files → Ausgabe-Item
  → Output-Parser: validieren, ggf. Korrektur-Prompt in derselben Session
  → Session nicht sofort zerstören: normaler Idle-Timer, damit „Im Chat öffnen“ live funktioniert
```
- Workflow-Sessions erscheinen in der Sidebar **eingeklappt unter einer Gruppe „Workflow runs“** (analog dazu, wie Subagents in die Parent-Familie gefaltet werden, `lib/session-family.ts`). Sie haben ein Badge mit dem Workflow-Namen. Ein Schalter blendet sie ein und aus.
- Execution-Detail → Node → **„Session öffnen“** öffnet die Session im Hauptchat oder als Tab (`SessionChatPanel`).

### 5.3 Trigger-Manager und Scheduler
- **Singleton** in `globalThis` (HMR-sicher wie die Registry in `rpc-manager.ts`). Er startet in `instrumentation-node.ts` und aktiviert beim Boot alle `active` Workflows.
- Cron-Auswertung über **`croner`** (MIT, ohne Abhängigkeiten, mit Zeitzonen- und DST-Support). Der nächste Fälligkeitszeitpunkt wird in SQLite persistiert (`trigger_state`). Daraus lassen sich verpasste Läufe nach einem Neustart erkennen und gemäß Policy nachholen.
- **Single-Instance-Lock** (`proper-lockfile`, bereits Dependency) auf `~/.pi/agent/workflows.lock`. Laufen zwei Pi-Web-Prozesse auf demselben Agent-Verzeichnis, feuert nur einer die Trigger; der andere zeigt im UI „Trigger laufen in Prozess PID x“.
- Aktivieren und Deaktivieren sind **transaktional**: Webhook-Pfade werden auf Kollisionen geprüft, Trigger mit `activate()` getestet, und bei einem Fehler wird nichts aktiviert. Der Fehler erscheint am Workflow, wie in n8n.

### 5.4 Concurrency und Warteschlange
- Global `maxConcurrentExecutions` (Default 5) und pro Workflow `settings.concurrency`. Darüber hinaus gibt es eine **FIFO-Queue in SQLite**, die einen Neustart überlebt (Status `new`).
- Zusätzlich gilt das bestehende `maxConcurrent` für Subagents (`lib/subagent-settings.ts`).
- Provider-Rate-Limits: Pi-Retries greifen bereits. Zusätzlich gibt es pro Provider ein optionales Token-Bucket-Limit, damit 50 gleichzeitige Cron-Läufe kein 429-Gewitter auslösen.

### 5.5 Waiting, Human-in-the-loop, Resume
- Wait-Node, „Send and wait for approval“ und eskalierte Extension-Dialoge setzen die Execution auf `waiting`. Dabei wird `executionStack` persistiert, außerdem `waitTill` (Zeit) bzw. ein **Resume-Token** (`$execution.resumeUrl`, `/webhook-waiting/<executionId>/<token>`).
- Ein Timer-Sweeper (alle 5 s) setzt fällige Executions fort; Webhook oder UI-Antwort setzen sie sofort fort.
- **Sonderfall Agent-Dialog**: Die Pi-Session selbst wartet (`isAwaitingInput()`), die Execution steht auf `waiting` mit Verweis auf die Session. Der Mensch antwortet direkt im normalen Pi-Web-Chat, denn dort erscheint der Dialog dank Event-Replay. Ein Neustart beendet die Session, daher wird der Agent-Node nach dem Neustart gemäß Retry-Policy neu gestartet bzw. die Session fortgesetzt.

### 5.6 Robustheit („battle-tested“)
- **Crash-Recovery**: Beim Boot werden `running`-Executions ohne lebenden Prozess auf `crashed` gesetzt. Pro Workflow optional: automatisch ab dem letzten persistierten Node fortsetzen (`saveExecutionProgress`). Agent-Nodes sind nicht idempotent, deshalb ist der Default „nicht automatisch wiederholen, benachrichtigen“.
- **Graceful Shutdown**: SIGINT/SIGTERM-Hook in `instrumentation-node.ts`. Keine neuen Trigger mehr annehmen, laufende Executions bis `PI_WEB_WORKFLOW_SHUTDOWN_GRACE_MS` (Default 30 s) laufen lassen, danach `canceled`/`crashed` mit sauberem Stack.
- **Idempotenz**: Webhook-Header `Idempotency-Key` bzw. eine konfigurierbare Dedupe-Expression; Remove-Duplicates über `staticData`.
- **Zeit**: alle Zeitstempel in UTC, Anzeige in der Workflow-Zeitzone; DST-Tests (doppelte und fehlende Stunde).
- **Speicher**: große Item-Mengen werden ab einem Schwellwert ausgelagert; Limits für Item-Anzahl und Größe pro Node mit klarer Fehlermeldung.
- **Beobachtbarkeit**: strukturierte Logs (`[workflow] exec=<id> node=<name> …`), ein neuer Abschnitt im **Debug-Panel** (Scheduler-Status, nächste Fälligkeiten, Queue, laufende Executions, Locks) und `GET /api/workflows/health`.
- **Kein Queue Mode / keine Multi-Worker**: Pi Web ist ein einzelner Prozess, und AgentSessions leben in diesem Prozess. Skalierung erfolgt vertikal; für höhere Last ist ein späterer Worker-Modus über mehrere Pi-Web-Instanzen mit gemeinsamer DB denkbar (nicht Teil dieses Plans).

---

## 6. Sicherheit

| Thema | Maßnahme |
|---|---|
| Web-Passwort (`proxy.ts`, Matcher `/api/:path*`) | Alle `/api/workflows/**` bleiben geschützt. **Nur** `/webhook/**`, `/webhook-test/**`, `/webhook-waiting/**`, `/form/**`, `/chat/**` werden ausgenommen und haben eigene Auth (Token/Basic/HMAC/Formular-Passwort) |
| Bindung an `127.0.0.1` | Externe Webhooks brauchen `--lan`, einen Reverse Proxy oder einen Tunnel. Das UI zeigt die Produktions-URL und warnt, wenn sie von außen nicht erreichbar ist. Setting `WEBHOOK_URL` / Basis-URL wie bei n8n |
| Credentials | AES-256-GCM, Schlüssel aus `PI_WEB_ENCRYPTION_KEY` oder einer generierten Datei `~/.pi/agent/workflows.key` (0600). Werte werden nie an den Client zurückgegeben (nur maskiert, analog `lib/mcp-secrets.ts`) und in Execution-Daten maskiert. Pi-Provider-Logins (`auth.json`) bleiben bei Pi; Workflows referenzieren nur das Modell |
| Dateizugriff | File-, Command- und Git-Nodes respektieren die Allow-List (`lib/file-access.ts`, `lib/path-security.ts`); `cwd` muss ein bekanntes Projekt sein |
| Project Trust | Ein Workflow in einem nicht vertrauten Projekt lädt keine Projekt-MCP-Server und Projekt-Extensions (bestehende Logik `lib/project-trust.ts`). Ein Trigger vertraut nie automatisch |
| Prompt-Injection | Webhook-Payloads sind untrusted. Im Agent-Node ist die Option „Externe Daten als Daten markieren“ default an (umschließt eingesetzte Expressions mit Delimitern und Hinweis). Für Webhook-Workflows wird ein Read-only-Tool-Preset empfohlen; das UI warnt bei „Webhook → Agent mit bash/write“ |
| Sandbox | Expressions in `vm` mit Timeout, Code-Node im Worker mit Heap-Limit; `$env` nur mit Allow-List |
| DoS | Rate-Limit pro Webhook, Body-Größenlimit (`lib/bounded-form-data.ts`), Queue-Obergrenze |
| Audit | Aktivierungen, Credential-Änderungen und manuelle Läufe kommen in eine `audit_log`-Tabelle |

---

## 7. API-Routen (neu)

```
app/api/workflows/route.ts                          GET Liste (?tag=&q=&active=) | POST anlegen/importieren
app/api/workflows/[id]/route.ts                     GET | PUT speichern (versionId-Check gegen Lost Update) | DELETE
app/api/workflows/[id]/activate/route.ts            POST { active } transaktional aktivieren/deaktivieren
app/api/workflows/[id]/run/route.ts                 POST { startNode?, destinationNode?, runData?, pinData? } manuell/partiell
app/api/workflows/[id]/versions/route.ts            GET Versionsliste | POST { versionId } wiederherstellen
app/api/workflows/[id]/export/route.ts              GET n8n-kompatibles JSON
app/api/workflows/[id]/test-webhook/route.ts        POST auf Test-Webhook lauschen | DELETE aufhören
app/api/workflows/executions/route.ts               GET ?workflowId=&status=&mode=&from=&cursor= | DELETE { ids }
app/api/workflows/executions/[id]/route.ts          GET Detail inkl. runData | DELETE
app/api/workflows/executions/[id]/stop/route.ts     POST abbrechen
app/api/workflows/executions/[id]/retry/route.ts    POST { useCurrentWorkflow }
app/api/workflows/executions/[id]/resume/route.ts   POST Antwort für Approval/Wait aus dem UI
app/api/workflows/executions/events/route.ts        GET SSE: Live-Status aller bzw. einer Execution (Node-Start/-Ende, Items)
app/api/workflows/node-types/route.ts               GET Katalog inkl. Parameter-Schemas
app/api/workflows/node-options/route.ts             POST dynamische Optionen (Modelle, Skills, MCP-Server, Projekte, Subagent-Profile)
app/api/workflows/expression/preview/route.ts       POST Expression gegen Beispieldaten auswerten
app/api/workflows/credentials/route.ts              GET (maskiert) | POST
app/api/workflows/credentials/[id]/route.ts         PUT | DELETE | POST test
app/api/workflows/variables/route.ts                GET/PUT globale $vars
app/api/workflows/settings/route.ts                 GET/PUT globale Limits, Pruning, Basis-URL, Benachrichtigungen
app/api/workflows/health/route.ts                   GET Scheduler-/Queue-Status
app/api/workflows/builder/route.ts                  POST „Build with pi“-Session für einen Workflow starten
app/webhook/[...path]/route.ts                      ALL Produktions-Webhooks (außerhalb von /api, eigene Auth)
app/webhook-test/[...path]/route.ts                 ALL Test-Webhooks
app/webhook-waiting/[execId]/[token]/route.ts       ALL Resume
app/form/[...path]/page.tsx · app/chat/[workflowId]/page.tsx   gehostete Formulare/Chats
```
Die Liste kommt zusätzlich in den API-Abschnitt von `AGENTS.md`.

---

## 8. Frontend (n8n-UX nachgebaut)

### 8.1 Navigation
- Neuer Bereich **„Workflows“**, erreichbar über ein Icon oben in der Sidebar (Umschalter *Chats ⇄ Workflows*) und die Route `/workflows`. `/` bleibt der Chat.
- Unterseiten wie n8ns Übersicht: **Workflows · Executions · Credentials · Variables · Templates**.

### 8.2 Workflow-Liste
Karten- oder Listenansicht: Name, Tags, „zuletzt aktualisiert“, Trigger-Icons, **Aktiv-Toggle**, letzter Lauf (Status-Dot), Kosten der letzten 7 Tage. Suche, Tag-Filter, Sortierung. Aktionen: Neu, Importieren (Datei, URL, Paste), Duplizieren, Löschen, Archivieren.

### 8.3 Canvas-Editor
- Bibliothek: **`@xyflow/react` (React Flow, MIT)**. n8n nutzt das Vue-Pendant Vue Flow, daher lassen sich Interaktionen sehr nah nachbauen.
- **Node-Darstellung wie im neuen n8n-Canvas**: abgerundete Quadrate mit Icon in der Mitte und Label darunter; Trigger mit abgerundeter linker Seite (D-Form); der Agent-Cluster ist breit mit Sub-Node-Anschlüssen unten (Raute ◇); Status-Overlays (grüner Haken plus Item-Zahl, rotes Warnzeichen, Spinner im Lauf, Pin-Symbol, „deaktiviert“ ausgegraut und durchgestrichen).
- **Kanten**: Bezier. Beim Hover erscheinen „+“ (Node einfügen) und Mülleimer, das Label zeigt „n items“ nach einem Lauf. Ausgänge mit „+“ öffnen den Node Creator gefiltert.
- **Interaktionen**: Box-Selektion, Mehrfachauswahl, Drag, Snap-to-Grid, **Undo/Redo**, Copy/Paste als **n8n-kompatibles JSON** (über die Zwischenablage auch zwischen n8n und Pi Web), Duplizieren, Ausrichten (Tidy up), Sticky Notes (Markdown, Farben aus den Theme-Tokens).
- **Untere Leiste**: Zoom-Controls (Fit, +, −, Reset), Minimap und mittig der große **„Execute workflow“**-Button, bei mehreren Triggern als Dropdown.
- **Obere Leiste**: Workflow-Name (inline umbenennbar), Tags, **Tabs „Editor | Executions“**, Aktiv-Toggle, Speichern (Autosave optional, Dirty-Indikator), Teilen/Download, „…“-Menü (Settings, Duplizieren, Import, Versionen, Löschen).
- **Shortcuts (n8n-identisch)**: `Tab` Node Creator · `Ctrl+Enter` Workflow ausführen · `Ctrl+S` speichern · `D` deaktivieren · `P` pinnen · `Shift+S` Sticky · `F2` umbenennen · `1` / `0` Zoom-Fit/Reset · `Ctrl+A/C/V/X/Z/Y` · `Del` · `Shift+Alt+T` Tidy up. Die Integration läuft über `hooks/useKeyboardShortcuts.ts`, damit es keine Kollision mit globalen Shortcuts gibt.

### 8.4 Node Creator (rechtes Panel)
Suche mit Fuzzy-Match (`lib/session-fuzzy.ts` bzw. `lib/file-fuzzy.ts` wiederverwenden). Kategorien wie n8n: *Trigger* · *AI / Pi Agent* · *Aktionen* · *Datentransformation* · *Flow* · *Core* · *Human in the loop*. Beim Klick auf einen Sub-Node-Anschluss werden nur passende Sub-Nodes gezeigt.

### 8.5 Node Details View (NDV)
Modal fast in voller Breite mit **drei Spalten**:
1. **INPUT** links: Auswahl des Vorgänger-Nodes, Ansicht **Schema / Table / JSON / Binary**, Item-Navigation, **Felder per Drag & Drop** in Parameter ziehen. Das erzeugt automatisch `{{ $json.feld }}`, bzw. `$('Node').item.json.feld` bei entfernten Nodes.
2. **Parameter | Settings** Mitte: aus `properties` generiertes Formular; jedes Feld lässt sich zwischen *Fixed* und *Expression* umschalten (Expression-Editor mit Autocomplete und Ergebnisvorschau unter dem Feld). Im Tab Settings: Retry, On Error, Always Output Data, Execute Once, Notes. Oben der Button **„Execute step“**.
3. **OUTPUT** rechts: dieselben Ansichten, je Ausgang ein Tab (true/false bei IF), **Pin-Button**, „Edit output“ (Pin-Data bearbeiten), Laufzeit und Item-Zahl. Beim Pi-Agent zusätzlich: **Live-Transkript** (kompakte `MessageView`, Tool-Calls, Kosten- und Token-Zähler) und „Session öffnen“.
- Für Code und JSON wird **CodeMirror 6** (MIT; dasselbe Projekt nutzt n8n) lazy geladen, inklusive JS-Autocomplete für `$json` usw.
- **Wichtig (AGENTS.md, Safari 16.2)**: Prüfen, ob React Flow und CodeMirror RegExp-Lookbehinds oder `static {}`-Blöcke enthalten. Falls ja, kommen sie in `transpilePackages` bzw. bekommen einen Lazy-Chunk mit Fallback. Dafür gibt es einen Testfall in der Safari-16.2-E2E-Suite.

### 8.6 Executions
- Liste (global und je Workflow): Status-Badge, Workflow, Modus, Start, Dauer, Kosten, Tokens, ID. Filter für Status, Zeitraum, Workflow und Custom Data (`$execution.customData`). Mehrfachauswahl zum Löschen. Live-Updates über SSE.
- Detail: **schreibgeschützter Canvas mit den Run-Daten**. Ein Klick auf einen Node öffnet das NDV mit dessen Input und Output dieses Laufs. Buttons: **Retry (aktueller / ursprünglicher Workflow)**, **„Debug in editor“** (lädt die Daten als Pin-Data in den Editor), Stop (bei running), Antwort geben (bei waiting).

### 8.7 Weitere Ansichten
- **Workflow-Settings-Dialog** (Zeitzone, Error-Workflow, Timeout, Speichern von Daten, Concurrency, Budget, Benachrichtigungen, Aufruf-Policy).
- **Credentials**: Liste plus Formular je Credential-Typ (Header Auth, Basic, OAuth2 generisch, SMTP, HMAC-Secret), „Test“-Button.
- **Versionen**: Liste mit Diff (Nodes hinzugefügt, entfernt, geändert), Wiederherstellen.
- **„Build with pi“** (Seitenpanel im Editor): Ein Pi-Agent bekommt Werkzeuge `workflow_get`, `workflow_apply_patch`, `node_types_list` und `workflow_test_run` (als Pi-Web-interne Extension wie `lib/builtin-extensions.ts`). Er erzeugt oder ändert den Workflow; das Ergebnis erscheint als Diff, der sich übernehmen oder verwerfen lässt.
- **Insights-Dashboard**: Läufe, Fehlerquote, Laufzeit, **Kosten pro Workflow und Modell**, Top-Fehler.
- **Mobil**: Workflow-Liste, Aktiv-Toggle, Executions und Approvals voll nutzbar; der Canvas ist auf dem Telefon ansehbar mit Pan und Zoom, Bearbeiten ist eingeschränkt.
- **i18n**: alle Texte über `lib/i18n` (en, zh-CN, zh-TW vorhanden) **plus neue Sprache `de`**.
- **Theming**: nur die bestehenden Tokens aus `app/globals.css`. Die Node-Kategoriefarben werden aus `--accent` und Varianten abgeleitet, damit alle 13 Themes inklusive High Contrast funktionieren.

---

## 9. Eingriffe in bestehenden Code (minimal, markiert)

| Datei | Änderung |
|---|---|
| `lib/rpc-manager.ts` | `RpcSessionStartOptions` erweitern: `resources?` (Skills-, Extensions-, MCP-Auswahl; die Subagent-Snapshot-Logik `readSubagentSessionResources` / `subagentExtensionLoaderOptions` wird verallgemeinert und wiederverwendet), `extraSubagentProfiles?` (Workflow-Scope), `workflowRun?` (Metadaten-Eintrag), `headlessUiPolicy?` (wie Extension-Dialoge ohne Zuschauer beantwortet werden) |
| `lib/subagents.ts` | `SubagentScope` um `"workflow"` ergänzen; `listSubagentProfiles(cwd, extra?)` |
| `lib/session-reader.ts`, `lib/session-family.ts`, `components/SessionSidebar.tsx` | Workflow-Run-Sessions erkennen und gruppiert/ausblendbar anzeigen |
| `proxy.ts` | Matcher bzw. Ausnahme für `/webhook*`, `/form`, `/chat` |
| `instrumentation-node.ts` | Workflow-Manager starten und Shutdown-Hook registrieren |
| `components/AppShell.tsx` | Umschalter zum Workflow-Bereich (eine Zeile plus Lazy Import) |
| `components/SettingsPanel.tsx` | Abschnitt „Workflows“ (globale Limits, Pruning, Basis-URL, Encryption-Key-Status) |
| `components/DebugPanel.tsx`, `lib/debug-snapshot.ts` | Scheduler- und Queue-Snapshot |
| `lib/web-push.ts` | neue Benachrichtigungstypen (`workflowFailed`, `approvalRequested`) |
| `package.json` | `@xyflow/react`, `croner`, `luxon`, `@codemirror/*`, `nanoid`, `jmespath`; alles MIT/ISC, exakt gepinnt |
| `AGENTS.md`, `docs/agents/workflows.md` (neu), `docs/adr/0008-agentic-workflows.md` (neu) | Doku |

Merge-Strategie mit Upstream: ein eigener Branch `agentic` als Fork-Main, regelmäßig `git merge upstream/main`. Ein CI-Job prüft, ob alle `[agentic-fork]`-Markierungen noch vorhanden sind.

---

## 10. Teststrategie

Stil wie im Repo: `node --test` mit `*.test.mjs` neben dem Code, `*.integration.test.mjs` mit echtem SDK und Fake-Provider, Playwright-E2E unter `e2e/`.

1. **Unit**: Expression-Parser und Sandbox (inklusive Ausbruchsversuchen), jeder Node-Typ (Tabellen-Tests aus n8n-Doku-Beispielen), Execution-Order-Regeln (Merge, Loops, Multi-Input, Fehlerausgänge), Cron und Zeitzonen (DST), Credential-Verschlüsselung, Migrationen, Import und Export (Round-trip n8n-JSON).
2. **Integration**: Pi Agent mit Fake-Provider (wie `lib/llama-cpp.integration.test.mjs` bzw. bestehende Fakes): Prompt → agent_end → Output; Budget-Abbruch; Subagent-Modell-Override; Skills- und MCP-Scoping; Extension-Dialog headless; Structured-Output-Korrekturschleife; Worktree-Cleanup.
3. **Resilienz**: Prozess-Kill mitten im Lauf → Crash-Recovery; Neustart mit wartender Execution → Resume; verpasste Cron-Läufe; zwei Prozesse auf demselben Agent-Verzeichnis (Lock); volle Queue; Webhook-Flut (Rate-Limit); 10 000 Executions plus Pruning.
4. **Soak-Test** (nightly): 24 h lang 20 Workflows mit Cron jede Minute. Dabei werden Speicher (kein Leak bei Wrappern, Workern und Timern), offene FDs und DB-Größe überwacht.
5. **E2E (Playwright)**: Workflow bauen per Node Creator → Parameter mit Drag & Drop mappen → Execute → Output prüfen → Aktivieren → Webhook per curl → Execution erscheint live → Retry → Debug in editor. Mobile-Viewport und Safari 16.2 (WebKit) als Smoke-Test.
6. **Kompatibilitätsliste**: Ein Satz echter n8n-Export-Workflows (nur Core-Nodes) muss importierbar und lauffähig sein.

---

## 11. Phasen und Meilensteine

Grobe Aufwände für einen erfahrenen Entwickler (Personenwochen), parallelisierbar zwischen Backend und Frontend.

| Phase | Inhalt | Ergebnis | PW |
|---|---|---|---|
| **P0 Fundament** | Datenmodell, SQLite, Migrationen, Node-Framework, Execution-Engine (v1 Order, Items, Fehler, Abbruch), Expression-Engine Basis, Nodes: Manual Trigger, Pi Agent (Prompt/cwd/Modell/Thinking/Tools), Edit Fields, IF, Merge, No-Op; API für CRUD und Run; Execution-Persistenz; RPC-Manager-Erweiterungen | Workflow per API anlegen und ausführen; Agent-Lauf als Session sichtbar | 4 |
| **P1 Editor** | `/workflows`, Liste, Canvas (React Flow) inklusive Shortcuts, Undo und Copy/Paste, Node Creator, NDV mit generierten Formularen und Table/JSON/Schema, Live-Ausführung über SSE, Executions-Liste und -Detail | Workflows komplett im UI bauen, testen und nachvollziehen | 5 |
| **P2 Trigger & Betrieb** | Trigger-Manager, Schedule, Webhook (+Test-URL, Auth, Response-Modi), Error Trigger, Execute Workflow und Trigger, Pi-Session-, File- und Git-Trigger, Aktivierung, Workflow-Settings, Credentials, Variables, Expression-Autocomplete und Drag-Mapping, Push-Benachrichtigungen | Produktive, automatisch laufende Workflows | 4 |
| **P3 Agent-Vollausbau** | Sub-Nodes: Model (mit Fallback), Subagent (eigenes Modell), Skills, MCP, Tools, Workflow-as-Tool, HTTP-Tool, Memory, Structured Output Parser; Session-Modi; Worktree pro Lauf; Budgets; Live-Transkript im NDV | Der Kern-Use-Case „Agent mit Prompt, Modell, Subagent-Modellen, Skills und MCPs per Trigger“ | 4 |
| **P4 Flow & Daten** | Switch, Loop Over Items, Wait, Filter, Sort, Limit, Aggregate, Split Out, Remove Duplicates, Date & Time, Code-Node (Worker-Sandbox), HTTP Request, Execute Command, Files, Git, Approval/HITL, Respond to Webhook, Stop and Error; Pin Data, Execute Step / partielle Ausführung, Retry on fail, Error-Output, Retry von Executions, Debug in editor | n8n-Core-Parität | 5 |
| **P5 Härtung** | Crash-Recovery, Graceful Shutdown, Concurrency und Queue, Provider-Rate-Limits, Pruning, Versionen und Diff, n8n-Import/Export, Audit-Log, Debug-Panel, Soak- und Chaos-Tests, Security-Review, „Build with pi“, deutsche Übersetzung, Doku/ADR | Release-fähig, „battle-tested“ | 5 |
| **P6 Extras** | Chat Trigger mit gehosteter Seite, Form Trigger und Form, Insights-Dashboard, Evaluations, Templates, Polling-Trigger (RSS/IMAP/HTTP), SMTP, MCP-Client-Node | Komfort und Reichweite | 4 |

**Gesamt ≈ 31 Personenwochen** für P0–P6. Ein **MVP (P0 + P1 + P2 + Kern von P3)** ist nach ca. 14–16 PW nutzbar. Jede Phase endet mit Typecheck, Lint, grünen Tests und einer Demo.

---

## 12. Offene Fragen an euch

1. **Betrieb**: Läuft Pi Web bei euch dauerhaft (Server/Docker, 24/7) oder auf Entwickler-Laptops? Davon hängen die Default-Policy für verpasste Läufe und die Webhook-Erreichbarkeit ab.
2. **Nutzer**: Reicht Single-User (wie heute: ein Web-Passwort), oder braucht ihr Multi-User mit Rollen, Teilen und Projekten wie in n8n Enterprise? Multi-User ist ein großer Zusatzblock (+6–8 PW) und berührt Pi Webs gesamtes Sicherheitsmodell.
3. **Integrationen**: Sollen App-Integrationen nur über MCP und HTTP Request laufen (Vorschlag), oder braucht ihr native Nodes (Slack, Telegram, E-Mail/IMAP, GitHub, Google …)? Welche genau?
4. **„Build with pi“** (Workflow per Prompt erzeugen und ändern): schon im MVP oder später?
5. **n8n-Kompatibilität**: Wie wichtig ist es, bestehende n8n-Workflows zu importieren und Nodes per Copy-Paste auszutauschen? Davon hängt ab, wie streng wir uns an n8ns Node-Typnamen und Parameter halten.
6. **Code-Node**: Reicht JavaScript, oder braucht ihr Python (n8n bietet beides; Python bedeutet eine Laufzeit im Container)?
7. **Speicherort**: Ist der Vorschlag „Workflows als JSON-Dateien, Executions in SQLite“ ok, oder sollen Workflows komplett in die DB (oder komplett in Dateien)?
8. **Gehostete Seiten** (Chat-, Form-, Approval-Seiten für Externe): Gibt es Externe, die ohne Pi-Web-Passwort zugreifen sollen?
9. **Budgets und Kosten**: Gibt es harte Kostengrenzen pro Lauf, Tag oder Monat, die systemweit durchgesetzt werden sollen?
10. **Branding und Theme**: Soll der Workflow-Bereich das n8n-Look-and-Feel auch farblich nachbilden (n8n-Orange, eigene Palette), oder sich in die bestehenden Pi-Web-Themes einfügen (Vorschlag)?
