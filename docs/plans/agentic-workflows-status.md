# Agentic Workflows: Stand der Umsetzung

Stand: 2026-11-29 · Branch `ccr-19f59d2d-j6pb93` · letzter Umsetzungs-Commit `03197cc` („feat(workflows): P0 foundation of agentic workflows“)

Bezug: [Plan](agentic-workflows.md) · [Spezifikation](../specs/workflows/README.md) · [Topic-Note mit Fallstricken](../agents/workflows.md) · [ADR 0008](../adr/0008-agentic-workflows.md)

## 1. Überblick

| Phase | Inhalt | Status |
|---|---|---|
| **P0 Fundament** | Datenmodell, SQLite, Registry, Engine, Expressions, Kern-Nodes, Pi Agent, API | **fertig** |
| P1 Editor | `/workflows`, Liste, Canvas, Node Creator, NDV, Executions-Ansicht | **nächste Phase** |
| P2 Trigger & Betrieb | Trigger-Manager, Schedule, Webhook, Credentials, … | offen |
| P3a Agent-Vollausbau | Agent-Profile, Sub-Nodes, Session-Modi, Worktree | offen |
| P3b Build with pi | Builder-Session, Vorschau-Diff | offen |
| P4–P7 | Flow-/Daten-Nodes, Härtung, Extras, Plugins | offen |

## 2. Ergebnisse P0

Abnahmekriterien (Spezifikation 13 §4):

| Kriterium | Ergebnis | Nachweis |
|---|---|---|
| A0.1 Workflow `Manual Trigger → Edit Fields → Pi Agent → If → Edit Fields` per API anlegen und ausführen, Run-Daten abrufbar | erfüllt | `lib/workflows/agent.integration.test.mjs`, zusätzlich per curl gegen den Dev-Server |
| A0.2 Agent-Lauf als Pi-Session sichtbar, im Chat öffenbar, behält beim Wiederöffnen seine Konfiguration (Tools, Modell) | erfüllt | Integrationstest öffnet die Session nach dem Shutdown neu |
| A0.3 Alle Kern-Nodes über die Registry mit dem `NodeType`-Vertrag registriert | erfüllt | `lib/workflows/nodes/index.ts` |
| A0.4 Unit- und Integrationstests grün, Typecheck und Lint grün | erfüllt | 37/37 Workflow-Tests; Gesamtsuite 3894/3901, die 4 Fehlschläge treten identisch auf dem Stand vor P0 auf (umgebungsbedingt) |

### Funktionsumfang

- **Datenmodell und Speicher (D7):** Workflows als JSON-Dateien `~/.pi/agent/workflows/<id>.json` (atomar geschrieben, Papierkorb `.trash/`), alles andere in `~/.pi/agent/workflows.db` (`node:sqlite`, WAL, Migration 001 mit dem vollständigen Schema aus Spezifikation 01 §4). Index mit Abgleich externer Dateiänderungen, Versionshistorie, Lost-Update-Schutz (`409 version_conflict`).
- **Registry:** Eingebaute Nodes registrieren sich wie spätere Plugins (Namespaces `core`, `pi` reserviert, Modulprüfung, Fehlerisolierung).
- **Validierung:** typebox-Schema (Strukturfehler blockieren das Speichern), semantische Issues (doppelte Namen, unbekannte Typen, hängende Verbindungen, Pflichtparameter, Expression-Syntax, Sub-Node-Kardinalität, fehlender Trigger, unerreichbare Nodes).
- **Engine:** n8n-v1-Reihenfolge (depth-first, Canvas-Position), Multi-Input-Wartebereich, Paired Items inkl. `paired_item_unavailable`, `onError` in allen drei Modi inkl. Fehlerausgang, Retry mit Backoff, nicht wiederholbare Fehlercodes, Abbruch mit 10-s-Gnadenfrist, Timeout, Budget pro Workflow, Schleifenlimits, deaktivierte Nodes, `alwaysOutputData`, `executeOnce`, Pin-Data (nur manuell), Live-Events.
- **Manager:** Slots (global, pro Workflow, eigenes Limit für manuelle Läufe), FIFO-Queue mit Priorität für Retries, gedrosselte Fortschritts-Persistenz (≤ 1 / 250 ms), Heartbeat, Crash-Recovery beim Start (`running` → `crashed`), `saveData*`-Regeln.
- **Expressions:** `node:vm`-Realm ohne Host-Objekte, String-Codegenerierung aus, 1 s Timeout, AST-Prüfung (acorn). Kontextvariablen `$json`, `$binary`, `$input`, `$()`, `$node[]`, `$prevNode`, `$workflow`, `$execution` (inkl. `customData`), `$vars`, `$env` (Allow-List `PI_WEB_WORKFLOW_ENV_ALLOW`), `$now`/`$today` (Luxon in der Workflow-Zeitzone), `$runIndex`, `$itemIndex`, `$nodeVersion`, `$if`, `$ifEmpty`, `$min`, `$max`, `$agent`, `DateTime`/`Duration`/`Interval`. Erweiterungsmethoden für String, Number, Array, Object per AST-Umschreibung.
- **Nodes:** `pi.manualTrigger`, `core.set`, `core.if`, `core.merge` (append, combineByFields, combineByPosition, combineAll, chooseBranch), `core.noOp`, `pi.agent`.
- **Pi Agent (P0-Umfang):** Projektordner (gegen Pi Webs Datei-Allow-List geprüft), Prompt (fest oder aus `chatInput`/`prompt` des Items), Modell `provider/modelId` (vorab geprüft → `model_unavailable`), Reasoning, Tool-Preset (wie in Pi Web / Coding / alle / Read-only / Chat only / Liste), pro Item oder einmal, parallele Items (1–8), `<external-data>`-Markierung von Expression-Werten, Extension-Dialoge (abbrechen/fehlschlagen), Warten auf Hintergrund-Subagents, Limits (Turns, Timeout, Kosten, Tokens). Jeder Lauf ist eine echte Pi-Session mit Eintrag `pi-web:workflow-run` und Name `<Workflow> · <Node>`; Agent-Runs stehen in `execution_agent_runs`. Die Session-Liste zeigt sie mit `relation.kind = "workflow"`.
- **API:** siehe `AGENTS.md` (Abschnitt API Routes, Zeilen `workflows/…`): CRUD, Duplizieren, manueller Lauf (auch mit ungespeichertem Editor-Stand), Versionen, Executions (Liste mit Cursor, Detail, Löschen, Stop), SSE-Events, Node-Katalog, Validierung, globale Settings, `$vars`, Health.
- **Sicherheit:** `/workflows` und `/workflows/*` hinter dem Web-Passwort; `/api/workflows/health` ohne Login, dann nur `{ status }` (Header `x-pi-web-authenticated` setzt immer der Proxy).

### Eingriffe in Upstream-Dateien (alle mit `[agentic-fork]` markiert)

`proxy.ts` (Matcher, Health), `instrumentation-node.ts` (Start, Shutdown), `lib/session-list-scanner.ts` (liest den Workflow-Eintrag mit, `INDEX_FORMAT_VERSION` 2), `lib/session-reader.ts` und `lib/types.ts` (Relation `workflow`), `AGENTS.md` (Routen, Topic-Note), `package.json` (`acorn` 8.16.0, `luxon` 3.7.2, `@types/luxon` 3.7.1, exakt gepinnt).

## 3. Abweichungen von der Spezifikation (bewusst, nachziehen)

| Stelle | Abweichung | Wann klären |
|---|---|---|
| `ExecuteContext` (02 §5) | zusätzlich `evaluateExpression()`, `assertCwdAllowed()`, `getInputCount()`, `addHint()` | Spezifikation 02/11 nachziehen (P5, Einfrieren der Plugin-API) |
| `NodeProgressEvent` | neue Art `agent_run`, über die der Service `execution_agent_runs` schreibt | Spezifikation 02 §13 nachziehen |
| `TriggerContext` | vereinfacht (`emit` synchron, kein `getState`/`schedule`) | P2, Trigger-Manager |
| Health | Status `passive` existiert noch nicht (kein Single-Instance-Lock) | P2 |
| Workflow-Index | Abgleich bei `GET /api/workflows` und beim Start, noch kein Datei-Watcher | P2 |
| Projekt-Workflows | nur Scope `global` | P2/P5 |
| Sidebar | Workflow-Sessions erscheinen noch als normale Zeilen, nicht gruppiert | P1 oder P3a |

## 4. Bekannte Lücken und Risiken

- **Graceful Shutdown** (`lib/workflows/lifecycle.ts`): Ob Next.js den Prozess die 30 s Gnadenfrist leben lässt, ist ungetestet. Abgestürzte Läufe werden beim nächsten Start korrekt `crashed`. → P5.
- **Produktionsbuild ungeprüft:** `next build` (Webpack) mit `node:sqlite` und der zur Laufzeit gelesenen Luxon-Datei (`node_modules/luxon/build/global/luxon.js`) wurde nicht gebaut (laut `AGENTS.md` während der Entwicklung verboten). Im Turbopack-Dev-Server funktioniert beides. → vor dem ersten Docker-Release prüfen.
- Noch nicht vorhanden: `$jmespath`, Credentials, Secret-Maskierung in Run-Daten, Pruning, `versionsMaxPerWorkflow`, Error-Workflow, Push-Benachrichtigungen.

## 5. Übergabe an P1 (Editor)

Umfang laut Plan §11 und Spezifikation [09-ui.md](../specs/workflows/09-ui.md): `/workflows`, Workflow-Liste, Canvas (React Flow) mit Shortcuts, Undo/Redo und Copy/Paste, Node Creator, NDV mit aus `properties` generierten Formularen und Table/JSON/Schema-Ansicht, Live-Ausführung über SSE, Executions-Liste und -Detail. Abnahme: A1.1–A1.4 (Spezifikation 13 §4).

Was P1 vorfindet:
- **Daten für den Client:** `GET /api/workflows/node-types` liefert `NodeTypeDescription` (Ports, `outputNames`, `properties` mit `displayOptions`, `dynamicPorts`); Typen client-sicher in `lib/workflows/types.ts` und `lib/workflows/node-types.ts`, Helfer `matchesDisplayOptions()`/`withDefaults()` in `lib/workflows/parameters.ts` (keine Node-Imports).
- **Ausführen aus dem Editor:** `POST /api/workflows/[id]/run` mit `{ workflow }` führt den ungespeicherten Stand aus; Fortschritt über `GET /api/workflows/executions/events?executionId=`; Items danach über `GET /api/workflows/executions/[id]?includeData=1`.
- **Umbenennen mit Referenzanpassung:** `renameNodeReferences()` in `lib/workflows/graph.ts`.
- **Agent-Lauf öffnen:** `sessionUrl` im Ausgabe-Item des Agent-Nodes (`/?session=<id>`), Session-Ids auch in `runData[node][run].metadata.agentRuns`.

Noch zu bauen bzw. zu entscheiden in P1:
- Abhängigkeiten `@xyflow/react` und CodeMirror 6 (exakt pinnen, MIT); **Safari 16.2 prüfen** (RegExp-Lookbehind, `static {}`), ggf. `transpilePackages` oder Lazy-Chunk.
- Route `POST /api/workflows/node-options` (Modelle, Projekte für Picker) — im Plan §7, Spezifikation 08 §4.
- i18n-Texte unter `lib/i18n` mit Präfix `workflows.`; nur Theme-Tokens aus `app/globals.css` (D10).
- Einstieg in `components/AppShell.tsx` (Umschalter Chats ⇄ Workflows, eine markierte Zeile plus Lazy Import).
- Workflow-Sessions in der Sidebar gruppieren (`lib/session-family.ts`, `components/SessionSidebar.tsx`), falls in P1 statt P3a.

Vor dem Start lesen: `docs/agents/workflows.md` (insbesondere: kein `instanceof` über Routen hinweg, Turbopack bündelt jede Route einzeln) und die Topic-Notes der berührten Bereiche (`sessions.md` für Sidebar/AppShell, `client-platform.md` für Shortcuts).

## 6. Arbeitsweise und Prüfbefehle

```bash
npm ci                                   # node_modules fehlen in einer frischen Session
node_modules/.bin/tsc --noEmit
npm run lint
node --experimental-strip-types --test "lib/workflows/**/*.test.mjs"
npm run dev                              # Port 30141; nie next build
```

`next dev` verändert `AGENTS.md` (generierter Block) — vor dem Commit mit `git checkout AGENTS.md` zurücksetzen, sofern man die Datei nicht selbst bearbeitet hat.
