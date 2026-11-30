# 02 · Execution-Engine

Module: `lib/workflows/engine/runner.ts` (Ablauf), `stack.ts` (Ausführungsreihenfolge), `context.ts` (Node-Kontext), `persistence.ts` (Schreiben der Run-Daten), `manager.ts` (Concurrency, Queue, Recovery). Die Engine ist **frei von Next und React** und mit Fake-Nodes vollständig unit-testbar.

## 1. Lebenszyklus einer Execution

```
            enqueue                start              Node wartet
  (Start) ──────────▶ new ──────────────▶ running ─────────────────▶ waiting
                       │                   │  ▲                         │
                       │ cancel            │  └──── resume ─────────────┘
                       ▼                   ├──▶ success
                    canceled ◀── cancel ───┤
                                           ├──▶ error
                                           └──▶ crashed   (Prozess weg, Recovery beim Boot)
```

| Übergang | Auslöser | Persistenz |
|---|---|---|
| → `new` | Trigger, Webhook, manuell, Sub-Workflow, Retry | Zeile in `executions`, `execution_data` mit Snapshot und Trigger-Payload, ggf. `execution_queue` |
| `new` → `running` | Manager vergibt einen Slot | `started_at`, `owner_pid`, `heartbeat_at` |
| `running` → `waiting` | Wait-Node, Approval, eskalierter Agent-Dialog | `execution_stack`, `waiting_state`, `wait_till`; Slot wird frei |
| `waiting` → `running` | Zeit erreicht, Resume-Webhook, UI-Antwort | erneute Slot-Vergabe |
| → `success` / `error` | Stack leer bzw. Fehler mit `stopWorkflow` | `stopped_at`, Summen, `run_data`; Stack gelöscht |
| → `canceled` | Stop-Button, Workflow deaktiviert mit „laufende abbrechen“, Timeout, Budget | wie oben, Fehler `canceled` / `timeout` / `budget_exceeded` am betroffenen Node |
| → `crashed` | Boot findet `running` mit fremder oder toter `owner_pid` bzw. Heartbeat älter als 60 s | siehe §8 |

Status `timeout` und `budget_exceeded` sind **Fehlerursachen**, keine eigenen Status: Die Execution endet `canceled` (Timeout, n8n-Verhalten) bzw. `error` (Budget), mit `error_message` und `error_node`.

## 2. Datenstrukturen zur Laufzeit

```ts
interface ExecutionState {
  executionId: string;
  workflow: WorkflowFile;               // Snapshot
  graph: WorkflowGraph;                 // vorberechnet: Eltern, Kinder, Eingänge je Node, Sub-Node-Bindungen
  runData: RunData;
  stack: StackEntry[];                  // nächstes Element = stack[0]
  waiting: Record<string, Record<number, { main: (Item[] | null)[] }>>;  // Multi-Input-Nodes je runIndex
  pinData?: Record<string, Item[]>;     // nur mode = manual
  signal: AbortSignal;
  costUsd: number; tokens: Usage;
  nodeExecutionCount: number;
}
interface StackEntry {
  node: string;
  data: { main: (Item[] | null)[] };    // je Eingang
  source: NodeRun["source"];
  runIndex: number;
}
```

## 3. Ausführungsreihenfolge (n8n „v1“)

1. **Start**: Der Startknoten (Trigger oder bei manueller Ausführung der gewählte Trigger) wird mit den Trigger-Items auf den Stack gelegt.
2. **Schleife**: Solange `stack` nicht leer ist: `entry = stack.shift()`; Node ausführen (§4); Ergebnis in `runData[node]` anhängen; Kinder einplanen (Punkt 3).
3. **Kinder einplanen**: Für jeden Ausgang `o` mit **mindestens einem Item** und jede Verbindung `main[o]`:
   - Ziel hat **einen** main-Eingang → `StackEntry` erzeugen.
   - Ziel hat **mehrere** main-Eingänge → Daten in `waiting[ziel][runIndex].main[eingang]` ablegen. Sobald alle Eingänge belegt sind, die in diesem Lauf noch Daten bekommen können, wird ein `StackEntry` erzeugt und `waiting` geleert.
   - Die neuen Einträge eines Nodes werden **vor** den bestehenden Stack gestellt (depth-first: ein Zweig wird zu Ende ausgeführt, bevor der nächste dran ist).
   - Mehrere neue Einträge desselben Nodes werden nach der **Canvas-Position des Ziels** geordnet: zuerst kleineres `y`, dann kleineres `x` (n8n v1). Damit ist die Reihenfolge für Nutzer sichtbar und deterministisch.
4. **Leere Ausgabe**: Ein Ausgang ohne Items startet keine Kinder. Ausnahme: `alwaysOutputData: true` erzeugt ein leeres Item `{ json: {} }`.
5. **Multi-Input bei leerem Stack**: Ist der Stack leer und `waiting` nicht, werden wartende Nodes mit den vorhandenen Eingängen ausgeführt (fehlende Eingänge sind `null`), geordnet nach Canvas-Position. Jeder Merge-Modus definiert, wie er fehlende Eingänge behandelt (siehe 05).
6. **runIndex**: Wird ein Node in derselben Execution erneut ausgeführt (Schleife), erhöht sich sein `runIndex`. `$runIndex` und die Auswahl im NDV beziehen sich darauf.
7. **Schutzgrenzen**: max. `maxNodeExecutions` (Default 10 000) Node-Ausführungen pro Execution und max. 1 000 Runs je Node. Überschreitung → Fehler `loop_limit_exceeded`.
8. **Deaktivierte Nodes** (`disabled`) reichen die Items des ersten Eingangs unverändert an den ersten Ausgang weiter (Runs werden mit Hinweis „deaktiviert“ protokolliert).
9. **Sub-Nodes** werden nicht über den Stack ausgeführt. Ihr Root-Node liest sie beim Ausführen über `ctx.getSubNodes(type)` (siehe 06).

## 4. Ausführung eines Nodes

```
executeNode(entry):
  if pinData[node] and mode == manual → Ausgabe = pinData (Hinweis „gepinnt“), fertig
  items = entry.data.main
  if node.executeOnce → items je Eingang auf das erste Item kürzen
  tries = 0
  loop:
    tries++
    try:
      output = await nodeType.execute(ctx)          // ctx: siehe §5
      validateOutput(output)                         // Array je Ausgang, Items mit json-Objekt, Limits
      assignPairedItems(output, items)               // §6
      return success(output)
    catch err:
      if signal.aborted → return canceled
      if node.retryOnFail and tries < maxTries and isRetryable(err):
        await sleep(waitBetweenTries, signal); continue
      return handleError(err)                        // §7
```

- `isRetryable` ist für alle Fehler wahr außer `canceled`, `budget_exceeded`, `invalid_parameter`, `expression_error` und `item_limit_exceeded` (Retry würde nichts ändern).
- Jeder Run speichert `metadata.tries`.

## 5. Node-Kontext (`ExecuteContext`)

> Verbindlicher Stand seit P5: `packages/workflow-sdk/src/types.ts` (siehe 11 §9). Die Fassung unten ist der ursprüngliche Entwurf.

Die einzige Schnittstelle zwischen Engine und Node (eingebaut wie Plugin, siehe 11):

```ts
interface ExecuteContext {
  readonly node: Readonly<WorkflowNode>;
  readonly workflow: { id: string; name: string; active: boolean; timezone: string };
  readonly execution: { id: string; mode: ExecutionMode; resumeUrl?: string; customData: CustomData };
  readonly runIndex: number;
  readonly signal: AbortSignal;
  getInputData(inputIndex?: number): Item[];
  getNodeParameter<T = unknown>(name: string, itemIndex: number, fallback?: T): T;   // löst Expressions auf
  getCredentials<T = Record<string, unknown>>(name: string): Promise<T>;
  getSubNodes(type: ConnectionType): SubNodeHandle[];          // nur Root-Nodes
  getStaticData(scope: "global" | "node"): Record<string, unknown>;
  putExecutionToWait(state: WaitRequest): never;               // wirft internes WaitSignal
  sendProgress(event: NodeProgressEvent): void;                // Live-Ansicht (SSE)
  addCost(usage: { costUsd: number; tokens: Usage }): void;    // Budget-Prüfung (§9)
  reportItemError(itemIndex: number, error: NodeError): void;  // Fehler für ein einzelnes Item (§7, continueErrorOutput)
  helpers: {
    binary: BinaryHelpers;                                     // prepare/get/stream
    returnJsonArray(data: unknown[]): Item[];
    constructExecutionMetaData(items: Item[], opts: { itemData: PairedItem | PairedItem[] }): Item[];
    httpRequest(options: HttpRequestOptions): Promise<HttpResponse>;   // nur Plugins und interne Nodes
  };
  logger: { debug, info, warn, error }(message: string, meta?: object): void;
}
```

## 6. Paired Items

- Gibt ein Node **gleich viele Items aus, wie er bekommen hat**, und setzt keine `pairedItem`, setzt die Engine `pairedItem: { item: i }` (1:1).
- Bei einem Eingang und **genau einem Ausgabe-Item** ohne Angabe: `pairedItem` zeigt auf alle Eingangs-Items (Aggregation).
- Sonst MUSS der Node `pairedItem` setzen. Fehlt es, protokolliert die Engine einen Hinweis; `$('Node').item` wirft dann zur Laufzeit `paired_item_unavailable` mit einer erklärenden Meldung (wie n8n), `.first()`, `.all()` und `.itemMatching()` funktionieren weiter.

## 7. Fehlerbehandlung

| `onError` | Verhalten |
|---|---|
| `stopWorkflow` (Default) | Run mit `error` protokollieren, Execution endet `error`, Error-Workflow wird ausgelöst |
| `continueRegularOutput` | Fehler als Item `{ json: { error: message }, error }` am ersten Ausgang weitergeben, Workflow läuft weiter |
| `continueErrorOutput` | Node bekommt im Editor einen zusätzlichen Ausgang **„Error“**. Fehlgeschlagene Items gehen dorthin, erfolgreiche an die normalen Ausgänge. Nodes mit Pro-Item-Ausführung (z. B. Pi Agent) MÜSSEN Fehler pro Item melden (`ctx.reportItemError(i, err)`), damit eine Teilmenge weiterlaufen kann |

**Error-Workflow**: Endet eine Execution mit `error` (nicht bei `canceled`, nicht bei `mode = manual`) und ist `settings.errorWorkflow` gesetzt, startet der Manager den Ziel-Workflow im Modus `error` mit genau einem Item:
```json
{ "execution": { "id": "...", "url": "<basis>/workflows/<id>/executions/<execId>", "retryOf": null,
                 "error": { "message": "...", "node": "...", "code": "..." }, "lastNodeExecuted": "...", "mode": "trigger" },
  "workflow": { "id": "...", "name": "..." },
  "trigger": { "node": "Schedule Trigger" } }
```
Der Ziel-Workflow MUSS einen Error-Trigger haben und muss nicht aktiv sein (wie n8n). Fehler im Error-Workflow lösen keinen weiteren Error-Workflow aus (keine Kaskade).

## 8. Abbruch, Timeout, Recovery

- **Abbruch**: Jede Execution hat einen `AbortController`. Stop, Timeout, Budget und Shutdown rufen `abort(reason)` auf. Nodes MÜSSEN `ctx.signal` beachten; der Agent-Node leitet es an die Pi-Session weiter (`abort`, siehe 06). Ein Node, der 10 s nach dem Abort nicht zurückkehrt, wird von der Engine aufgegeben (Run `canceled`, Hinweis „Node reagierte nicht auf Abbruch“); seine Ressourcen räumt der Node selbst auf, sobald er zurückkehrt.
- **Timeout**: `executionTimeout` gilt ab `running` ohne Wartezeiten. Ein globales Maximum `maxExecutionTimeout` (Default 24 h) begrenzt auch Workflows ohne eigenes Timeout nicht, sondern nur deren Einstellung.
- **Heartbeat**: Der führende Prozess aktualisiert `heartbeat_at` alle 10 s für alle laufenden Executions in einem Statement.
- **Recovery beim Boot** (nach Migrationen, vor Trigger-Aktivierung):
  1. `running` mit `owner_pid ≠ eigener PID` und Heartbeat älter als 60 s → `crashed`, `error_message = "Pi Web wurde während der Ausführung beendet"`.
  2. Ist `saveExecutionProgress` aktiv, liegt ein `execution_stack` vor, und erlaubt der Workflow `settings.autoResumeCrashed` (Default **aus**, weil Agent-Läufe nicht idempotent sind), wird eine **neue** Execution im Modus `retry` mit dem gespeicherten Stack und den vorhandenen Run-Daten gestartet (fortgesetzt ab dem ersten nicht abgeschlossenen Node).
  3. `waiting` bleibt `waiting`; der Wait-Sweeper übernimmt.
  4. `new` in der Queue bleibt in der Queue.
  5. Benachrichtigung (Web-Push „N Ausführungen abgebrochen“), falls `notify` ≠ `never`.

## 9. Budget (D9)

- `settings.budget` gilt pro Execution über alle Agent-Nodes; zusätzlich gibt es Grenzen am einzelnen Agent-Node (siehe 06).
- `ctx.addCost()` wird vom Agent-Node bei jedem `message_end` mit Usage aufgerufen. Überschreitet die Summe `maxCostUsd` bzw. `maxTokens`, ruft die Engine `abort("budget_exceeded")` auf; der laufende Agent-Node endet mit Fehler `budget_exceeded`, die Execution mit `error`.
- Kostenangaben stammen aus Pis Usage-Berechnung (Modellpreise aus dem Katalog). Fehlt ein Preis (lokales Modell), zählen nur Tokens; das UI zeigt „Kosten unbekannt“.

## 10. Concurrency und Queue

- **Slots**: global `maxConcurrentExecutions` (Default 5, 1..64); pro Workflow `settings.concurrency`. **Manuelle Ausführungen und `builder_test` zählen nicht** gegen die Limits (wie n8n), haben aber ein eigenes Limit von 3.
- **Queue**: Ist kein Slot frei, bleibt die Execution `new` in `execution_queue` (FIFO nach `priority DESC, enqueued_at`). Retry hat Priorität 1, alles andere 0. Maximal `maxQueueLength` (Default 1 000); darüber werden Trigger-Starts abgelehnt (`queue_full`, Webhook antwortet 503 mit `Retry-After`).
- **Sub-Workflows** laufen im Slot der aufrufenden Execution (kein Deadlock bei voller Queue).
- **Provider-Drosselung**: optionales Token-Bucket je Provider (`providerRateLimits: { [provider]: { requestsPerMinute } }`). Ein Agent-Node, der keinen Token bekommt, wartet (mit Abort-Unterstützung) und zeigt das im NDV.

## 11. Persistenzzeitpunkte

| Ereignis | Schreibt |
|---|---|
| Node-Start | nichts (nur SSE) |
| Node-Ende | bei `saveExecutionProgress`: `run_data` und `execution_stack` (eine Transaktion, gedrosselt auf höchstens alle 250 ms; Node-Enden innerhalb dieses Fensters werden gebündelt) |
| Agent-Run Start/Ende | `execution_agent_runs` |
| Wait | Stack, `waiting_state`, Status |
| Ende | alles, abhängig von `saveData*`, dann Pruning-Prüfung |

## 12. Partielle Ausführung (Editor, P4)

`POST /run` mit `destinationNode` und optional vorhandenen `runData` des Editors:
1. Teilgraph = `destinationNode` und alle Vorfahren (main-Verbindungen).
2. Ein Vorfahr gilt als **sauber**, wenn er Run-Daten hat, nicht geändert wurde (Hash über Parameter, Credentials, Settings seit dem Run) und alle seine Vorfahren sauber sind. Gepinnte Nodes sind immer sauber.
3. Startpunkte sind die ersten nicht sauberen Nodes; ihre Eingänge kommen aus den Run-Daten der sauberen Eltern. Gibt es keinen sauberen Pfad zum Trigger, startet die Ausführung beim Trigger (bei Webhook: „Warte auf Test-Event“).
4. Nach dem Ziel-Node wird nicht weiter ausgeführt („Execute step“).

## 13. Live-Ereignisse

Die Engine sendet Ereignisse an `lib/workflows/engine/events.ts` (In-Process-Bus); die SSE-Route verteilt sie:

```ts
type ExecutionEvent =
  | { type: "execution_started"; executionId; workflowId; mode; startedAt }
  | { type: "node_started"; executionId; node; runIndex; startedAt }
  | { type: "node_progress"; executionId; node; runIndex; progress: NodeProgressEvent }   // z. B. Agent-Text, Tool-Calls, Kosten
  | { type: "node_finished"; executionId; node; runIndex; status; itemCounts: number[]; executionTime; error? }
  | { type: "execution_waiting"; executionId; waitTill?; reason }
  | { type: "execution_finished"; executionId; status; stoppedAt; costUsd; error? }
  | { type: "queue_changed"; length };
```

Run-Daten selbst (Items) werden **nicht** gestreamt, sondern nach `node_finished` bei Bedarf über die API geladen (kleine Events, keine großen Payloads über SSE).
