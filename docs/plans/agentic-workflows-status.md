# Agentic Workflows: Stand der Umsetzung

Stand: 2026-11-29 · Branch `ccr-6321e6b7-99niwv` (setzt auf P1 aus `ccr-7e6f3020-nz81wl` auf) · P2 umgesetzt

Bezug: [Plan](agentic-workflows.md) · [Spezifikation](../specs/workflows/README.md) · [Topic-Note mit Fallstricken](../agents/workflows.md) · [ADR 0008](../adr/0008-agentic-workflows.md)

## 1. Überblick

| Phase | Inhalt | Status |
|---|---|---|
| **P0 Fundament** | Datenmodell, SQLite, Registry, Engine, Expressions, Kern-Nodes, Pi Agent, API | **fertig** |
| **P1 Editor** | `/workflows`, Liste, Canvas, Node Creator, NDV, Executions-Ansicht | **fertig** |
| **P2 Trigger & Betrieb** | Trigger-Manager, Schedule, Webhook, Credentials, Aktivierung, Workflow-Settings, Expression-Autocomplete, Drag-Mapping, … | **fertig** |
| P3a Agent-Vollausbau | Agent-Profile, Sub-Nodes, Session-Modi, Worktree | **nächste Phase** |
| P3b Build with pi | Builder-Session, Vorschau-Diff | offen |
| P4–P7 | Flow-/Daten-Nodes, Härtung, Extras, Plugins | offen |

## 2. Ergebnisse P0 (Kurzfassung)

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

## 3. Ergebnisse P1 (Editor)

Abnahmekriterien (Spezifikation 13 §4), geprüft mit `node e2e/workflows/editor.mjs` gegen den Dev-Server:

| Kriterium | Ergebnis | Nachweis |
|---|---|---|
| A1.1 Workflow aus A0.1 vollständig im UI bauen: Node Creator, Verbinden, NDV, Execute, Output in Table/JSON/Schema | erfüllt (ohne den Pi-Agent-Node, der im E2E-Lauf ein Modell bräuchte; er wird über denselben Weg angelegt und konfiguriert) | E2E Abschnitt A1.1: Trigger → Edit Fields → If per Node Creator und „+“ am Ausgang, Parameter im NDV, Ctrl+Enter, Ausgabe in allen drei Ansichten |
| A1.2 Undo/Redo, Copy/Paste, Umbenennen mit Referenzanpassung, Tidy up, Tastenkürzel aus 09 §3.4 | erfüllt | E2E Abschnitt A1.2; Unit-Tests `lib/workflows/client/editor.test.mjs` (Store, Operationen, Zwischenablage, Layout, Kürzel-Tabelle) |
| A1.3 Executions-Liste und Detail mit schreibgeschütztem Canvas, live aktualisiert | erfüllt | E2E Abschnitt A1.3: ein per API gestarteter Lauf erscheint ohne Reload in der Liste, Detail mit Item-Zahlen an den Kanten, NDV schreibgeschützt |
| A1.4 Alle 13 Themes und Mobil-Ansicht (Liste, Executions) per E2E-Screenshot geprüft | erfüllt | E2E Abschnitt A1.4: 13 Themes × Desktop (Liste, Editor, Executions) und Telefon 390 px (Liste, Executions, Editor), je ohne horizontales Scrollen und ohne Konsolenfehler; Screenshots in `test-results/workflows/` |

Typecheck und Lint grün; 21 neue Unit-Tests (Editor-Logik, Kürzel, Übersetzungen, Safari-16.2-Prüfung), zusammen mit P0 58 Workflow-Tests, alle grün. Gesamtsuite: 3915 von 3922 bestanden, 3 übersprungen, 4 Fehlschläge – dieselben umgebungsbedingten vier wie vor P0.

### Funktionsumfang

- **Navigation:** Eigener Bereich `/workflows` (eine Catch-all-Seite, Code als Lazy-Chunk, damit das Chat-Bundle nicht wächst) mit schmaler linker Navigation *Workflows · Executions · Variables · Zurück zu Chats*, im Editor eingeklappt, auf dem Telefon als Leiste unten. Einstieg aus dem Chat: Workflow-Symbol in der Kopfzeile der Session-Sidebar.
- **Workflow-Liste:** Suche (`/` fokussiert), Sortierung, Zeilen mit Tags, „Aktualisiert vor …“, Trigger-Symbolen, Status des letzten Laufs, Kosten 7 Tage, Warnsymbol bei Fehlern; Menü Öffnen, Duplizieren, JSON herunterladen, Löschen; leerer Zustand.
- **Editor:** Kopfzeile mit Name (inline), Tags, Tabs *Editor | Executions*, Dirty-Anzeige und Speichern (Ctrl+S, `409 version_conflict` mit *Neu laden / Meine Version behalten*); Banner bei Änderung außerhalb des Editors (geprüft beim Fokus); Nachfrage beim Verlassen mit ungespeicherten Änderungen und `beforeunload`.
- **Canvas (React Flow 12.12.1):** Punktraster 20 px mit Snap, Node-Formen (Standard, Trigger in D-Form, breiter Pi Agent mit Modell, Sub-Node-Rauten vorbereitet, Sticky Note), benannte Ausgänge (true/false, Error bei `continueErrorOutput`), „+“ an freien Ausgängen, Kanten als Bezier bzw. Bogen bei Rückführungen, beim Hover „+“ (einfügen, teilt die Kante) und Löschen, „N items“ nach einem Lauf; Zustände am Node (Auswahl, Spinner, Haken mit Item-Zahl, Fehler mit Meldung, Issues, deaktiviert, Pin, Notiz) jeweils als Symbol und Text (`aria-label`); Hover-Toolbar, Kontextmenüs für Node und Fläche, Rahmenauswahl, Pan mit Leertaste/mittlerer Taste/Touchpad, Minimap, Zoom-Leiste, Execute-Button (bei mehreren Triggern mit Auswahl), Stop während des Laufs.
- **Undo/Redo** über 100 Schritte als Befehle; Tastatureingaben in einem Feld werden innerhalb von 500 ms zu einem Schritt zusammengefasst. **Copy/Paste** als n8n-kompatibles JSON-Fragment über die Zwischenablage (neue IDs, eindeutige Namen, angepasste Expressions, Position an der Maus). **Umbenennen** (F2 oder NDV-Kopf) passt Verbindungen, Pin-Data und `$('Name')`/`$node["Name"]` an. **Tidy up** als geschichtetes Links-nach-rechts-Layout. **Sticky Notes** (`core.stickyNote`, Markdown, 7 Farben aus Theme-Tokens, Größe ziehbar).
- **Tastenkürzel:** die vollständige Tabelle aus 09 §3.4 außer Ctrl+I (Builder, P3b), Übersicht mit `?`.
- **Node Creator:** rechtes Panel, Fuzzy-Suche über Name, Aliase und Beschreibung, Trigger-Liste bei leerem Workflow, sonst Kategorien (Agents, Flow, Datentransformation, Aktionen, Core), Tastatur (Pfeile, Enter, →, ←, Esc); neue Nodes werden rechts vom Ausgang bzw. in der Bildmitte platziert, verbunden und ihr NDV öffnet sich.
- **NDV:** Modal 92 % × 88 % mit INPUT | Parameter/Settings | OUTPUT, auf dem Telefon als Tabs. Input mit Vorgänger-Auswahl, Ausgabe mit Ausgangs-Tabs, Ansichten Schema/Table/JSON, Pin und *Edit output* (Pin-Data als JSON), Laufzeit und Item-Zahl, Fehlerkarte, Links auf die Agent-Sessions eines Pi-Agent-Laufs; *Execute step* führt bis zu diesem Node aus. Fokusfalle und Fokusrückgabe.
- **Generierte Formulare:** string (ein-/mehrzeilig, Passwort, Vorschläge über `loadOptionsMethod`), number (Grenzen), boolean, options, multiOptions, collection, fixedCollection, json, code, dateTime, color, resourceLocator, filter (Bedingungs-Editor mit den Operatoren der Engine), assignmentCollection, notice; `displayOptions`; Umschalter *Fixed | Expression*; Tippen von `{{` macht ein Feld zur Expression; Pflichtfeld-, Bereichs- und JSON-Prüfung unter dem Feld. Settings-Tab: Always Output Data, Execute Once, Retry On Fail (Versuche, Wartezeit), On Error, Notes, Notes in Flow.
- **Executions:** global als Tabelle (Status, Workflow, Start, Laufzeit, Modus, Kosten, Tokens, ID; Statusfilter; Mehrfachauswahl löschen; „N laufen · M in Warteschlange“; Cursor-Paging), im Editor als schmale Liste mit schreibgeschütztem Canvas der gewählten Execution (öffnet die neueste automatisch), Stop und Löschen; alles live über SSE. Auf dem Telefon ist das Detail eine aufklappbare Liste der Nodes.
- **Variables:** editierbare Tabelle mit Schlüsselprüfung und Hinweis `$vars.<key>`.
- **Server:** `POST /api/workflows/node-options` (Methode `projects`: Ordner, in denen Pi Web arbeiten darf); `POST /api/workflows/validate` liefert zusätzlich die Ports von Node-Typen mit dynamischen Ports; neuer Node-Typ `core.stickyNote`.
- **Texte:** alle unter `workflows.*` in Englisch, vereinfachtem und traditionellem Chinesisch (`lib/workflows/client/messages/`), in `lib/i18n/registry.ts` zu den Sprachpaketen hinzugefügt.
- **Safari 16.2:** React Flow 12.12.1 und sein gesamter Abhängigkeitsbaum (inkl. d3-zoom, zustand) sowie der eigene Client-Code enthalten keine RegExp-Lookbehinds und keine `static {}`-Blöcke (Test `lib/workflows/client/safari.test.mjs`).

### Eingriffe in Upstream-Dateien in P1 (mit `[agentic-fork]` markiert)

`components/SessionSidebar.tsx` (Workflow-Link in der Kopfzeile, Import), `lib/i18n/registry.ts` (Workflow-Texte je Sprache), `AGENTS.md` (Route, Topic-Note), `package.json` (`@xyflow/react` 12.12.1 exakt; 13.x ist jünger als zwei Wochen).


## 4. Ergebnisse P2 (Trigger & Betrieb)

Abnahmekriterien (Spezifikation 13 §4):

| Kriterium | Ergebnis | Nachweis |
|---|---|---|
| A2.1 Schedule-Workflow läuft über einen Neustart hinweg weiter, verpasste Läufe nach `runOnce` | erfüllt (ohne Docker: in der Umgebung gibt es kein Docker; geprüft mit dem echten Server-Prozess) | Dev-Server: Workflow „jede Minute“ aktiviert, Lauf um 15:44:00, Server per SIGTERM beendet, 15:45 und 15:46 verpasst, Neustart 15:46:24 → genau ein Lauf mit `customData.missed = "2"`, nächste Fälligkeit 15:47:00. Unit-Tests: Muster, Zeitzonen, Sommerzeit-Lücke, `skip`/`runOnce`/`runAll`, 7-Tage-Grenze, Nachholen nach Neustart |
| A2.2 Webhook mit HMAC über Reverse Proxy, Antwort-Modi | erfüllt ohne Reverse Proxy (keiner in der Umgebung; `X-Forwarded-*` ist unit-getestet, Beispiele für Caddy und nginx in `docs/workflows-deploy.md`) | curl gegen `/webhook/<pfad>` des Dev-Servers mit GitHub-Signatur: 200 mit der Ausgabe des letzten Nodes, falsche Signatur 403; Unit-Tests für GitHub und Stripe (Zeitstempel-Toleranz), `onReceived`, `lastNode`, `responseNode`, „No response node reached“ (500), Header-Auth, Rate-Limit (429 + `Retry-After`), Dedupe, IP-Liste, Body-Limit (413); E2E: Test-URL im Editor, Produktions-URL mit Respond to Webhook |
| A2.3 Error-Workflow, Execute Workflow, Session-, File- und Git-Trigger | erfüllt | `lib/workflows/triggers/triggers.test.mjs`: Error-Workflow mit dem Fehler-Item (nicht bei manuellen Läufen), Sub-Workflow mit Feld-Abbildung, `callerPolicy: none`, Tiefe 10; Session-Trigger (Workflow-Sessions ausgenommen, Kosten-Schwelle einmal je Session); File-Trigger (Glob, Ignore, Batch); Git-Trigger (Commits mit Dateien, Branch, Tag) in einem echten Repository |
| A2.4 Credentials verschlüsselt, nie im Klartext in API oder Run-Daten | erfüllt | AES-256-GCM mit AAD `id\|type`, Schlüsseldatei 0600, kein Ersatzschlüssel bei vorhandenen Datensätzen, API liefert `__secret__`; maskiert in Run-Daten, Trigger-Payload und Fehlermeldungen (Unit-Tests, E2E prüft die gespeicherte Execution auf den Token) |
| A2.5 `/workflows` hinter dem Passwort, `/webhook` nicht | erfüllt | `lib/workflows/proxy.test.mjs`: Matcher erfasst `/workflows/**`, nicht `/webhook*`; jede Seite unter `app/` (außer `/login`) liegt im Matcher |

Tests: 32 neue Unit-Tests (Trigger, Webhooks, Credentials, Vorschau, Autocomplete), zusammen 92 Workflow-Tests, alle grün. Gesamtsuite: 3948 von 3955 bestanden, 3 übersprungen, 4 Fehlschläge – dieselben umgebungsbedingten vier wie vor P0. Typecheck und Lint grün. E2E: `node e2e/workflows/triggers.mjs` (neu, P2) und `node e2e/workflows/editor.mjs` (P1, weiterhin grün), Screenshots in `test-results/workflows/`.

### Funktionsumfang

- **Trigger-Manager** (`lib/workflows/triggers/manager.ts`): Single-Instance-Lock `workflows.lock` (proper-lockfile, `stale` 30 s, `update` 10 s, Inhaber-PID in `workflows.lock.owner`), Passivmodus mit Übernahmeversuch alle 30 s und Banner im UI, Aktivierung alles-oder-nichts mit Issues (`no_trigger` bei nur Manual Trigger, `webhook_path_conflict`, `missing_credential`, `unsafe_exposed_instance`), Speichern eines aktiven Workflows aktiviert neu und lässt bei Fehlern die alte Version laufen, Datei-Watcher auf `workflows/` (externe Änderung → Neuaktivierung), ein Scheduler-Timer für alle Zeit-Trigger (max. 24 h), Dedupe-Fenster 24 h (Migration 002), Graceful Shutdown (Webhooks 503, Lock frei).
- **Trigger-Nodes**: `pi.scheduleTrigger` (Sekunden bis Monate, Cron mit 5/6 Feldern, croner 10.0.1 in der Workflow-Zeitzone, verpasste Läufe nach `settings.missedRuns`, `skipIfRunning`), `pi.webhook` (Methoden, Pfad mit `:params`, Header-/Basic-/HMAC-Auth mit GitHub- und Stripe-Vorlage, drei Antwort-Modi, Raw Body, Multipart, CORS, IP-Liste, Bots, Idempotency-Header, Rate-Limit, Body-Limit), `pi.errorTrigger`, `pi.executeWorkflowTrigger` (Durchreichen, Felder mit Typen, Beispiel-JSON), `pi.sessionTrigger`, `pi.fileTrigger`, `pi.gitTrigger`.
- **Flow-Nodes**: `core.executeWorkflow` (gespeichert oder JSON, einmal/je Item, warten oder nicht, Modus `integrated` mit `parent_execution_id`), `core.stopAndError`, `core.respondToWebhook` (erstes/alle Items, JSON, Text, Binär, Redirect, keine Daten, Code, Header, Feld), `pi.notify` (Web-Push).
- **Webhook-Routen** `app/webhook/[...path]` und `app/webhook-test/[...path]` (alle Methoden, außerhalb des Passworts), Prüfreihenfolge Methode → IP → Größe → Rate-Limit → Auth → Dedupe → Queue; Test-URL für den ungespeicherten Editor-Stand, 120 s, einmalig, als manuelle Execution.
- **Error-Workflow und Benachrichtigungen**: Fehlgeschlagene Trigger-, Webhook- und Retry-Executions starten den Error-Workflow (`mode: error`, Item aus 02 §7, keine Kaskade); `settings.notify` schickt Web-Push bei Fehler oder immer.
- **Credentials**: verschlüsselte Ablage (`lib/workflows/credentials/*`), Typen Header Auth, Basic Auth, HMAC, API (`/api/workflows/credentials*`, `/credential-types`), Seite *Credentials* im Workflow-Bereich (Liste, Anlegen, Bearbeiten mit „unverändert“, Testen, Löschen mit Rückfrage bei Verwendung), Auswahl und *Neu* im NDV, Prüfung `missing_credential`.
- **Editor**: Aktiv-Schalter in Kopfzeile (speichert vorher) und Liste (Fehler als Toast mit „Im Editor öffnen“, Warnsymbol bei Aktivierungsfehler), Menü ⋯ › *Workflow-Einstellungen* (Allgemein, Ausführung, Daten speichern, Budget, Benachrichtigungen; als Undo-Schritt im Entwurf), Webhook-Block im NDV (Test-/Produktions-URL, „Auf Test-Event warten“ mit Countdown, der Lauf erscheint im Editor), Hinweis bei Webhook ohne Authentifizierung.
- **Expressions im Editor**: Autocomplete (Wurzeln, Felder des Inputs, Felder von `$('Node')`, Methoden nach Typ, Node-Namen), Live-Vorschau über `POST /api/workflows/expression/preview` (150 ms entprellt, gegen Run- und Pin-Data), Drag-and-Drop von Schema-Zeilen und Tabellenspalten aus INPUT auf Parameter, Edit-Fields-Werte und Bedingungen (`{{ $json.pfad }}` bzw. `{{ $('Node').item.json.pfad }}`).
- **Sicherheit**: Warnung `untrusted_input_to_privileged_agent` (Agent mit Schreib-/Shell-Tools hinter Webhook, File- oder Session-Trigger), Maskierung sensibler Header und Credential-Werte, Webhook-IDs eindeutig beim Einfügen und Duplizieren.
- **Betrieb**: Healthcheck auf `/api/workflows/health` (Status `passive`, `lockOwnerPid`, `nextTriggerAt`, `credentialKey`), Dockerfile mit `python3` (Build-Arg `WITH_PYTHON`), `STOPSIGNAL`, `compose.yaml` mit `stop_grace_period: 45s` und den neuen Variablen, `docs/workflows-deploy.md` (Caddy, nginx, Schlüssel, Neustarts, Passivmodus, Signaturen).

### Eingriffe in Upstream-Dateien in P2 (mit `[agentic-fork]` markiert)

`lib/rpc-manager.ts` (zwei Aufrufe für den Session-Trigger und ein Import), `lib/web-push.ts` (`notifyWorkflow`, `notifyPayload`), `Dockerfile`, `compose.yaml`, `AGENTS.md` (Routen, Topic-Note), `package.json` (`croner` 10.0.1 exakt; 11.x ist eine junge Major-Version).

## 5. Abweichungen von der Spezifikation und offene Punkte

| Stelle | Abweichung | Wann klären |
|---|---|---|
| `ExecuteContext` (02 §5) | zusätzlich `evaluateExpression()`, `assertCwdAllowed()`, `getInputCount()`, `addHint()`, `sendWebhookResponse()`, `executeWorkflow()` | Spezifikation 02/11 nachziehen (P5, Einfrieren der Plugin-API) |
| `NodeType` / `TriggerContext` (07 §1.3, 11) | `NodeType.webhook` (`methods`, `path`, `responseMode`, `handle`) statt eines eigenen Webhook-Kontexts; `TriggerImplementation.manualOnly`/`invokedOnly`; `TriggerContext` zusätzlich `settings`, `isWorkflowRunning()`, `assertPathAllowed()`; `emit` ist asynchron und liefert die Execution-ID | Spezifikation 07/11 nachziehen (P5) |
| `NodeProgressEvent` | neue Art `agent_run`, über die der Service `execution_agent_runs` schreibt | Spezifikation 02 §13 nachziehen |
| Projekt-Workflows | nur Scope `global` | P5 |
| Pi-Session-Trigger | nur Sessions, die in Pi Web laufen (Hook in `lib/rpc-manager.ts`); Sessions der pi CLI über den Session-Listen-Scanner fehlen | P5 |
| Binärdaten | Webhook-Uploads und Raw Body stehen inline (Base64) im Item, noch nicht unter `workflow-data/`; Respond to Webhook *Binär* liest diese Inline-Daten | P4 (Binärspeicher) |
| Settings › Workflows | keine Seite in Pi Webs Einstellungen (globale Settings inkl. `publicUrl` nur per API); Audit-Ansicht fehlt; `allowUnprotectedActivation` ist die Umgebungsvariable `PI_WEB_ALLOW_UNPROTECTED_ACTIVATION=1` | P5 |
| CLI | `pi-web workflows rotate-key` und `backup` fehlen (`CredentialRepository.rotate()` existiert) | P5 |
| Webhook-IP | Route-Handler sehen keine Socket-Adresse; die IP-Liste nutzt den rechten Eintrag von `X-Forwarded-For` und braucht einen Reverse Proxy (dokumentiert) | bleibt |
| Rate-Limit | zählt jeden Aufruf einer Route, auch abgelehnte (Reihenfolge laut Spezifikation vor der Authentifizierung) | bleibt |
| Error-Workflow | nicht für Sub-Workflow-Executions (`integrated`); der Fehler landet im Aufrufer | bleibt (wie n8n) |
| Sidebar (Chat) | Workflow-Sessions erscheinen noch als normale Zeilen, nicht gruppiert | P3a |
| Expression-Editor (09 §6) | Textfeld mit eigenem Autocomplete-Popup und Vorschau statt CodeMirror; kein großer Expression-Editor (⤢), keine Syntaxfarben; in Edit-Fields-Werten und Bedingungen nur Drag-and-Drop, kein Autocomplete | P4 (mit CodeMirror für den Code-Node) |
| CodeMirror 6 | nicht aufgenommen; `json`/`code` sind Textareas mit Monospace und JSON-Prüfung | P4 (Code-Node) |
| Pi-Picker für Modell und Projektordner | Vorschlagsliste (datalist) aus `GET /api/models` bzw. `node-options`, nicht `ModelSelector`/`DirectoryPicker` | P3a (Agent-Profile) |
| Node Creator *Agents* | nur *Pi Agent*; Profile als Einträge folgen mit den Profilen | P3a |
| Executions-Aktionen | *Retry* und *Debug in editor* fehlen (keine Retry-Route) | P4 (A4.2) |
| NDV | Spalten nicht verstellbar; keine Item-Verknüpfung beim Hover; Binary-Ansicht fehlt (noch keine Binärdaten); JSON ohne Syntaxfarben; Tabelle blättert in 200er-Schritten statt zu virtualisieren; kein Transkript-Tab | P2/P4, Transkript P3a |
| Versionen-Panel (09 §9) | nicht gebaut (API vorhanden) | P5 |
| Verlassen mit ungespeicherten Änderungen | Ja/Nein-Abfrage (`confirm`) statt *Speichern / Verwerfen / Abbrechen* | bei Bedarf |
| Undo nach Umbenennen | der Name kehrt zurück, die Lauf-Anzeige des Editors behält den neuen Namen bis zum nächsten Lauf | klein, bei Bedarf |
| Deutsch (`de`) | noch keine deutsche Sprache; die Workflow-Texte sind vorbereitet für weitere Sprachdateien | P5 |
| WebKit-Smoke-Test | nicht gelaufen (in der Umgebung nur Chromium); statische Prüfung der Abhängigkeiten statt dessen | vor dem Release |

## 6. Bekannte Lücken und Risiken

- **Graceful Shutdown** (`lib/workflows/lifecycle.ts`): Ob Next.js den Prozess die 30 s Gnadenfrist leben lässt, ist ungetestet. Abgestürzte Läufe werden beim nächsten Start korrekt `crashed`. → P5.
- **Produktionsbuild ungeprüft:** `next build` (Webpack) mit `node:sqlite`, der zur Laufzeit gelesenen Luxon-Datei, dem `/workflows`-Chunk und jetzt `croner`/`proper-lockfile` in den Webhook-Routen wurde nicht gebaut (laut `AGENTS.md` während der Entwicklung verboten). Im Turbopack-Dev-Server funktioniert alles. → vor dem ersten Docker-Release prüfen, dabei auch das Image selbst (Healthcheck, `WITH_PYTHON`, `stop_grace_period`) und A2.1/A2.2 im Container mit Reverse Proxy wiederholen.
- **Docker und Reverse Proxy nicht ausprobiert:** in dieser Umgebung gibt es kein Docker; A2.1 und A2.2 wurden am echten Server-Prozess geprüft (siehe §4).
- Noch nicht vorhanden: `$jmespath`, Pruning, `versionsMaxPerWorkflow`, Wait/Resume (`/webhook-waiting`), Retry von Executions.
- Die Gesamtsuite zeigt weiterhin die vier umgebungsbedingten Fehlschläge, die schon vor P0 bestanden (siehe §8).

## 7. Übergabe an P3a (Agent-Vollausbau)

Umfang laut Plan §11 und Spezifikation [06-pi-agent.md](../specs/workflows/06-pi-agent.md): Agent-Profile (Node Creator *Agents*, `GET/POST /api/workflows/agents`), Sub-Nodes (Model, Subagents, Skills, MCP, Tools, Memory, Output Parser) mit den Rauten-Anschlüssen am Canvas, Session-Modi (`persistent_agent_sessions`, `memoryKey`), Worktree-Isolation, Transkript-Tab im NDV, Pi-Picker (`ModelSelector`, `DirectoryPicker`) statt Datalists, Gruppierung der Workflow-Sessions in der Chat-Sidebar. Abnahme: A3a.*.

Was P3a vorfindet:
- **Trigger-Daten an Agents**: Webhook-, File- und Session-Trigger liefern nicht vertraute Daten; die Warnung `untrusted_input_to_privileged_agent` (Service, `untrustedInputIssues()`) und `unsafeExposureIssues()` (Trigger-Manager) prüfen heute das `tools`-Preset des Agent-Nodes – mit Profilen und Sub-Nodes müssen beide die aufgelösten Tools ansehen.
- **Sub-Workflows als Tools** (`pi.workflowTool`) können `ctx.executeWorkflow()` nutzen; der Manager kennt Tiefe, `callerPolicy` und die Feld-Abbildung des Execute Workflow Triggers (`mapSubWorkflowInput`).
- **Credentials für Agent-Tools**: `ctx.getCredentials(name)` verlangt die Deklaration in `NodeType.credentials`; die Werte werden pro Execution maskiert (`ExecutionManager.secretsOf`).
- **Session-Ereignisse**: `lib/workflows/triggers/session-events.ts` ist der Bus; Agent-Node-Sessions tragen den `pi-web:workflow-run`-Eintrag, den der Session-Trigger zum Ausschließen liest.
- **Expressions**: `$agent` und das Schema der Agent-Ausgabe erscheinen automatisch im Autocomplete, sobald Run-Daten vorliegen (`lib/workflows/client/expression-complete.ts`).

Vor dem Start lesen: `docs/agents/workflows.md` (Traps, besonders Trigger-Manager, Masking, Test-Webhook), `docs/agents/subagents.md` (Profile), `docs/agents/sessions.md` (Sidebar-Gruppierung).

## 8. Arbeitsweise und Prüfbefehle

```bash
npm ci                                   # node_modules fehlen in einer frischen Session
node_modules/.bin/tsc --noEmit
npm run lint
node --experimental-strip-types --test "lib/workflows/**/*.test.mjs"
npm run dev                              # Port 30141; nie next build
node e2e/workflows/editor.mjs            # P1-Abnahme gegen den laufenden Dev-Server (Screenshots: test-results/workflows/)
node e2e/workflows/triggers.mjs          # P2-Abnahme (Credentials, Webhook, Aktivierung, Expressions, Themes)
```

`next dev` kann `AGENTS.md` verändern (generierter Block) — vor dem Commit `git status` prüfen.
