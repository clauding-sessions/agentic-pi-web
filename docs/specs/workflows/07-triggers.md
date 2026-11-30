# 07 · Trigger

Module: `lib/workflows/triggers/manager.ts` (Aktivierung, Lock, Scheduler-Loop), `lib/workflows/triggers/webhook-router.ts`, je Trigger ein Node in `lib/workflows/nodes/`.

## 1. Trigger-Manager

### 1.1 Start und Singleton
- `instrumentation-node.ts` ruft `startWorkflowManager()` auf (unawaited, Fehler werden geloggt). Der Manager liegt in `globalThis.__piWebWorkflowManager`, damit Hot-Reload im Dev-Modus keinen zweiten startet (Muster wie die Registry in `lib/rpc-manager.ts`).
- Startreihenfolge: (1) Lock `~/.pi/agent/workflows.lock` nehmen, (2) DB öffnen und migrieren, (3) Node-Registry laden, (4) Workflow-Index mit den Dateien abgleichen, (5) Recovery (02 §8), (6) aktive Workflows aktivieren, (7) Scheduler-, Wait- und Pruning-Loops starten, (8) Status `ready`.
- **Lock nicht erhalten** (ein anderer Pi-Web-Prozess auf demselben Agent-Verzeichnis): Der Manager läuft im Modus `passive`. Editor, Liste und Executions funktionieren; manuelle Ausführungen laufen lokal; Trigger, Queue und Wait-Sweeper laufen nicht. Das UI zeigt ein Banner „Trigger werden von Prozess <pid> ausgeführt“. Alle 30 s versucht der Manager, das Lock zu übernehmen (z. B. nach dem Ende des anderen Prozesses). `proper-lockfile` mit `stale: 30000`, `update: 10000`.

### 1.2 Aktivierung
`activate(workflowId)`:
1. Workflow laden und validieren (01 §2.3); Fehler → `activation_failed` mit Issues, `active` bleibt false.
2. Für jeden Trigger-Node: `trigger.activate(ctx)` bzw. Webhook-Registrierung. Schlägt ein Trigger fehl, werden die bereits aktivierten wieder deaktiviert (alles oder nichts).
3. `active: true` in der Datei speichern (ohne neue `versionId`, aber mit Index-Update), Audit-Eintrag.

`deactivate(workflowId, { cancelRunning?: boolean })`: alle Trigger deaktivieren, Webhooks entfernen, `active: false`. Laufende Executions laufen standardmäßig weiter.

**Speichern eines aktiven Workflows** deaktiviert und reaktiviert ihn mit der neuen Version (wie n8n). Schlägt die Reaktivierung fehl, bleibt die **alte** Version aktiv und das UI zeigt den Fehler.

### 1.3 Trigger-Kontext
```ts
interface TriggerContext {
  workflow: WorkflowFile; node: WorkflowNode;
  emit(items: Item[], options?: { customData?: CustomData; dedupeKey?: string }): Promise<string /* executionId */>;
  getState(): TriggerState; setState(patch: Partial<TriggerState>): void;  // trigger_state
  getStaticData(): Record<string, unknown>;
  schedule(next: Date): void;                                               // für Zeit-Trigger
  logger: Logger;
}
```
`emit` legt eine Execution im Modus `trigger` an (bei Webhooks `webhook`) und übergibt sie dem Manager (Queue/Slots). Ein `dedupeKey`, der in den letzten 24 h schon verwendet wurde, erzeugt keine neue Execution (Idempotenz).

## 2. Manual Trigger · `pi.manualTrigger`
Kein Parameter. Nur für Ausführungen aus dem Editor. Ein Workflow mit nur diesem Trigger kann nicht aktiviert werden (`no_trigger`).

## 3. Schedule Trigger · `pi.scheduleTrigger`

| Parameter | Typ | Beschreibung |
|---|---|---|
| `rules` | Liste von Regeln (min. 1) | jede Regel ist eine der folgenden |
| `rules[].interval` | `seconds` (min. 10) · `minutes` · `hours` · `days` · `weeks` · `months` · `cron` | |
| `…seconds/minutesInterval` usw. | number | |
| `…triggerAtHour`, `triggerAtMinute` | number | bei days/weeks/months |
| `…triggerAtDay` | Wochentage (weeks) bzw. Tag im Monat (months; 31 = letzter Tag) | |
| `…expression` | Cron mit 5 oder 6 Feldern (mit Sekunden) | |

- Berechnung der Fälligkeiten mit **croner** in der Zeitzone des Workflows (01 §2.2). Ausgabe-Item (n8n-kompatibel): `{ timestamp, "Readable date", "Readable time", "Day of week", Year, Month, "Day of month", Hour, Minute, Second, Timezone }`.
- Der Manager speichert je Regel `next_due_at` in `trigger_state`. Ein einziger Scheduler-Timer zeigt immer auf die nächste Fälligkeit aller Regeln (kein Timer je Regel; Timer > 24 h werden auf 24 h begrenzt und dann neu berechnet, Grenze von `setTimeout`).
- **Verpasste Läufe** (Neustart, Stillstand, Systemuhr gesprungen): Beim Start und nach jedem Aufwachen vergleicht der Manager `next_due_at` mit jetzt:
  - `skip`: nicht nachholen, nächste Fälligkeit neu berechnen.
  - `runOnce` (Default, D1): genau einen Lauf nachholen, mit `customData.missed = <Anzahl>` und `timestamp` der ersten verpassten Fälligkeit.
  - `runAll`: bis `missedRunsMax` Läufe nachholen, jeweils mit ihrem Zeitstempel, nacheinander über die Queue.
  - Verpasste Läufe älter als 7 Tage werden nie nachgeholt.
- **Sommerzeit**: Eine Fälligkeit in einer nicht existierenden lokalen Stunde läuft zur ersten gültigen Minute danach; eine doppelte Stunde läuft nur einmal (croner-Verhalten, getestet).
- **Überlappung**: Läuft eine Execution desselben Workflows noch, greift `settings.concurrency`. Option `rules[].skipIfRunning` (Default false) überspringt stattdessen und protokolliert das.

## 4. Webhook · `pi.webhook`

| Parameter | Typ | Default |
|---|---|---|
| `httpMethod` | GET, POST, PUT, PATCH, DELETE, HEAD oder mehrere | POST |
| `path` | Text; Segmente mit `:name` sind Parameter | `webhookId` (UUID) |
| `authentication` | `none` · `headerAuth` · `basicAuth` · `hmac` | `none` (Warnung im UI) |
| `credential` | passend zur Authentifizierung | |
| `responseMode` | `onReceived` · `lastNode` · `responseNode` | `onReceived` |
| `responseCode` | number | 200 |
| `responseData` | `firstEntryJson` · `allEntries` · `noData` (bei lastNode) | firstEntryJson |
| `options.rawBody` | boolean | false |
| `options.binaryPropertyName` | Text | `data` |
| `options.allowedOrigins` | CORS-Origins | leer = kein CORS |
| `options.ipWhitelist` | CIDR-Liste | leer |
| `options.ignoreBots` | boolean | false |
| `options.dedupeHeader` | Header-Name | `Idempotency-Key` |
| `options.rateLimitPerMinute` | number | 60 |
| `options.maxBodyBytes` | number | 16 MB |

**URLs** (Basis aus `PI_WEB_PUBLIC_URL`, sonst aus dem Request abgeleitet):
- Produktion: `<basis>/webhook/<path>`; nur bei aktivem Workflow registriert.
- Test: `<basis>/webhook-test/<path>`; registriert, solange der Editor „Auf Test-Event warten“ zeigt (max. 120 s, dann automatisch beendet). Ein Test-Aufruf startet eine manuelle Execution, deren Daten der Editor sofort anzeigt.

**Routing**: `app/webhook/[...path]/route.ts` exportiert alle Methoden. Ablauf: Pfad normalisieren → exakte Route in `webhooks` suchen → sonst dynamische Routen mit gleicher Segmentanzahl (Parameter-Segmente matchen alles; bei mehreren Treffern gewinnt die mit den meisten statischen Segmenten) → 404 `{ code: "webhook_not_registered", message, hint }` (Hinweis, ob der Workflow inaktiv ist, nur bei Test-URLs).

**Prüfungen in dieser Reihenfolge**: Methode (405) → IP-Whitelist (403) → Body-Größe (413) → Rate-Limit (429 mit `Retry-After`) → Authentifizierung (401/403) → Dedupe (200 mit `{ deduplicated: true, executionId }`) → Queue voll (503).

**Authentifizierung**:
- `headerAuth`: Header-Name und -Wert aus dem Credential, Vergleich in konstanter Zeit.
- `basicAuth`: Benutzer und Passwort aus dem Credential.
- `hmac`: Credential `{ secret, header, algorithm: sha1 | sha256 | sha512, encoding: hex | base64, prefix? }`. Signatur über den **rohen Body**. Vorlagen für GitHub (`X-Hub-Signature-256`, `sha256=`) und Stripe (`Stripe-Signature` mit Zeitstempel-Toleranz 5 min).

**Ausgabe-Item**: `{ headers, params, query, body, method, path, webhookUrl, executionMode: "production" | "test" }`, Binärdaten bei Multipart oder Raw-Body. Header `authorization`, `cookie` und der HMAC-Header werden vor dem Speichern maskiert.

**Antworten**:
- `onReceived`: sofort `responseCode` mit `{ message: "Workflow was started", executionId }`.
- `lastNode`: wartet auf das Ende (max. `PI_WEB_WEBHOOK_SYNC_TIMEOUT_MS`, Default 300 s, danach 504 und die Execution läuft weiter) und sendet die Ausgabe des letzten Nodes gemäß `responseData`.
- `responseNode`: antwortet, sobald ein Respond-to-Webhook-Node erreicht ist (05).

**Web-Passwort**: `/webhook*` liegt außerhalb von `/api` und wird in `proxy.ts` ausdrücklich vom Login ausgenommen (siehe 12). Die Webhook-Authentifizierung ist die einzige Schutzschicht; ohne Authentifizierung zeigt das UI eine dauerhafte Warnung am Node.

## 5. Execute Workflow Trigger · `pi.executeWorkflowTrigger`
`inputSource: passthrough | fields | jsonExample`; bei `fields` eine Liste `{ name, type }`, die das Input-Schema für Aufrufer (Execute Workflow, `pi.workflowTool`) bildet. Der Workflow muss nicht aktiv sein, um aufgerufen zu werden (n8n-Verhalten).

## 6. Error Trigger · `pi.errorTrigger`
Kein Parameter. Liefert das Item aus 02 §7. Ein Workflow mit Error-Trigger kann aktiviert werden, muss aber nicht.

## 7. Pi Session Trigger · `pi.sessionTrigger`

| Parameter | Werte |
|---|---|
| `events` | `runFinished` · `runFailed` · `sessionCreated` · `costThreshold` |
| `projects` | Liste (leer = alle) |
| `includeWorkflowSessions` | boolean, Default false (verhindert Schleifen) |
| `includeSubagents` | boolean, Default false |
| `costThresholdUsd` | number (bei costThreshold; feuert einmal je Session beim Überschreiten) |

- Quelle: ein interner Ereignisbus, den `AgentSessionWrapper` bei `agent_end` und beim Anlegen einer Session bedient (kleiner Hook in `lib/rpc-manager.ts`). Sessions, die **außerhalb** von Pi Web laufen (pi CLI), werden über den bestehenden Session-Listen-Scanner erkannt (`lib/session-list-scanner.ts`): neue oder geänderte Dateien, Abschluss erkannt am letzten Assistant-Eintrag mit `stopReason`. Verzögerung dort bis 30 s.
- Ausgabe: `{ event, sessionId, sessionPath, cwd, name, model, lastAssistantText, costUsd, tokens, durationMs, error? }`.

## 8. File Trigger · `pi.fileTrigger`

| Parameter | Werte |
|---|---|
| `path` | Ordner innerhalb erlaubter Roots |
| `events` | `add` · `change` · `unlink` · `addDir` · `unlinkDir` |
| `glob` | z. B. `**/*.md` |
| `ignore` | Liste von Globs, Default `.git/**`, `node_modules/**` |
| `debounceMs` | Default 1 000 |
| `batch` | boolean: alle Ereignisse eines Debounce-Fensters in einer Execution |

Umsetzung mit `fs.watch` (recursive, Node ≥ 22 auf Linux) über die vorhandene Watch-Infrastruktur, falls passend (`lib/file-watch-registry.ts`), sonst eigener Watcher. Maximal 10 000 überwachte Einträge je Trigger; darüber Aktivierungsfehler `too_many_watched_files`. Ausgabe je Ereignis `{ event, path, relativePath, size?, mtime? }`.

## 9. Git Trigger · `pi.gitTrigger`

| Parameter | Werte |
|---|---|
| `repository` | Projekt-Picker |
| `source` | `local` (eigene Commits im Repo) · `remote` (`git fetch` und Vergleich) |
| `remote`, `branches` | bei remote: Remote-Name, Branch-Glob |
| `events` | `newCommit` · `newBranch` · `newTag` |
| `pollIntervalMinutes` | Default 5, min. 1 |

Zustand (`cursor`): letzte bekannte Refs. Erster Lauf nach der Aktivierung setzt nur den Cursor und feuert nicht. Ausgabe je neuem Commit `{ event, ref, sha, author, message, date, files }` (max. 100 Commits je Poll, dann Hinweis).

## 10. Nach dem MVP
- **Chat Trigger** (`pi.chatTrigger`): gehostete Seite `/chat/<workflowId>`, Modus `public` (mit optionalem Passwort) oder `embedded`, Sitzungs-ID je Besucher als `memoryKey`, Streaming der Agent-Antwort.
- **Form Trigger** (`pi.formTrigger`): gehostetes Formular `/form/<path>` mit Feldern (Text, Zahl, Datum, Auswahl, Datei, Passwort), mehrseitig über einen Form-Node, Abschlussseite.
- **Polling-Trigger** für Plugins: Teil der Plugin-Schnittstelle (11 §3).
