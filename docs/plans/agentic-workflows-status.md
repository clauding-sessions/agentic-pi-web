# Agentic Workflows: Stand der Umsetzung

Stand: 2026-11-30 · Branch `ccr-bc3c3c42-ecjjxh` (setzt auf `ccr-6321e6b7-99niwv` auf) · P0–P7 umgesetzt, offene Punkte aus §10/§11 nachgearbeitet (§15)

Bezug: [Plan](agentic-workflows.md) · [Spezifikation](../specs/workflows/README.md) · [Topic-Note mit Fallstricken](../agents/workflows.md) · [ADR 0008](../adr/0008-agentic-workflows.md)

## 1. Überblick

| Phase | Inhalt | Status |
|---|---|---|
| **P0 Fundament** | Datenmodell, SQLite, Registry, Engine, Expressions, Kern-Nodes, Pi Agent, API | **fertig** |
| **P1 Editor** | `/workflows`, Liste, Canvas, Node Creator, NDV, Executions-Ansicht | **fertig** |
| **P2 Trigger & Betrieb** | Trigger-Manager, Schedule, Webhook, Credentials, Aktivierung, Workflow-Settings, Expression-Autocomplete, Drag-Mapping, … | **fertig** |
| **P3a Agent-Vollausbau** | Agent-Profile, Sub-Nodes, Session-Modi, Worktree | **fertig** |
| **P3b Build with pi** | Builder-Session, Vorschau-Diff | **fertig** |
| **P4 Flow & Daten** | Flow-/Daten-Nodes, Code, Wait, Retry, Debug in editor | **fertig** |
| **P5 Härtung** | Resilienz, Pruning, Versionen, Import/Export, Audit, Backups, Deutsch, Plugin-API | **fertig** |
| **P6 Extras** | Chat- und Form-Trigger, Insights, Evaluations, Vorlagen | **fertig** |
| **P7 Plugins** | fremde Plugins laden, Hot-Reload, Konnektoren HTTP Request, E-Mail (SMTP/IMAP), GitHub, Telegram (D11) | **fertig** (§15) |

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

## 5. Ergebnisse P3a (Agent-Vollausbau)

Abnahmekriterien (Spezifikation 13 §4):

| Kriterium | Ergebnis | Nachweis |
|---|---|---|
| A3.1 Kern-Use-Case: Profil aus Settings › Agents per Cron, eigener Prompt und Modell, zwei Subagents mit **unterschiedlichen Modellen**, ausgewählte Skills und MCP-Server, alles in den Sessions nachweisbar | erfüllt | `lib/workflows/agent-profiles.integration.test.mjs` mit echten Pi-Sessions (Faux-Provider) und echtem MCP-Server (`lib/__fixtures__/mcp-env-server.mjs`): Lauf über den Schedule-Trigger; der Lead läuft auf dem Profilmodell mit Profil-Prompt und dem ausgewählten Skill im Systemprompt; nur der ausgewählte MCP-Server ist verbunden (`mcp__fix__*`, nicht `mcp__other__*`); die Subagents laufen auf den Modellen ihrer Sub-Nodes (auch gegen das Modell im Tool-Aufruf und im Profil), in ihren eigenen Session-Dateien nachweisbar; ein nicht erlaubtes Profil wird mit `subagent_profile_not_allowed` abgelehnt; das Profil ist in `execution_data.resolved_profiles` eingefroren |
| A3.2 Budgets, Limits, Structured Output, Session-Modi, Worktree, Fallback-Modell | erfüllt | ebd.: Structured Output mit Korrektur in derselben Session; Fallback-Modell bei 429; persistente Session je Memory-Key (zweiter Lauf hängt an, geänderte Konfiguration beginnt neu); `forkTemplate` (Meta-Eintrag direkt nach dem Header); Fenster-Gedächtnis; Worktree je Lauf, nach Erfolg entfernt; Knoten-Budget (`budget_exceeded`); Workflow als Tool (`builtin:workflow-tools`, Lauf `integrated`). Unit-Tests `lib/workflows/agent/plan.test.mjs` (Vorrang Profil/Node/Sub-Node, Policy, Schema-Teilmenge, Fehlerklassen) |
| A3.3 Transkript-Tab zeigt den Lauf live; Steer und Stop wirken | erfüllt (Steer und Stop sind die des eingebetteten Chat-Panels; im E2E wird die Live-Anzeige geprüft) | `node e2e/workflows/agents.mjs` gegen einen Dev-Server auf `e2e/workflows/agents-setup.mjs`: Profil aus dem Node Creator, Subagent am Port, Agent-Karte mit Profil und Modell, Lauf mit Live-Transkript, Kostenzeile, „Als Agent-Profil speichern“, 13 Themes × Desktop und Telefon |

Tests: 15 neue Unit- und Integrationstests (Workflow-Tests gesamt 107, alle grün; die Integrationstests brauchen ca. 15 s). Typecheck und Lint grün. Die Subagent-, RPC- und Builtin-Extension-Suites laufen unverändert (614 Tests, nur der bekannte umgebungsbedingte Fehlschlag #804). E2E: `agents.mjs` (neu), `editor.mjs` und `triggers.mjs` weiterhin grün.

### Funktionsumfang

- **Plan** (`lib/workflows/agent/plan.ts`): Profil → Node-Overrides → Sub-Nodes ergeben Modell (auch `provider/model:level`), Reasoning, Fallbacks, Ressourcen-Snapshot, Tool-Preset, Subagent-Policy, Workflow-Tools, Turns, Isolation, Output-Schema, Gedächtnis und einen `profileHash`. Fehler (`agent_profile_not_found`, `model_not_found`, `subagents_disabled`, `invalid_parameter`) werden nicht wiederholt.
- **Ressourcen wie bei Subagents** (06 §5.1): Der Snapshot steht im `pi-web:workflow-run`-Eintrag, `startRpcSession()` baut die Session daraus (Tools, Skills, Extensions, MCP-Auswahl samt Exposure, Code mode, Systemprompt) und lädt zusätzlich AGENTS.md, die erlaubten Subagent-Tools und die Workflow-Tools. Eine im Chat wieder geöffnete Workflow-Session behält damit ihre Konfiguration.
- **Sub-Nodes**: `pi.model` (Fallbacks nach Fehlerklasse), `pi.subagent` (Profil, Modell, Reasoning, Turns, Isolation, Hintergrund), `pi.skills`, `pi.mcp` (Server, Exposure), `pi.tools` (Preset, Extensions, `ext:`-Tools), `pi.workflowTool` (Name, Beschreibung, Ziel, Schema aus dem Execute Workflow Trigger), `pi.memory` (Session oder Fenster), `pi.outputParser` (aus Beispiel oder JSON Schema, Korrekturen).
- **Subagent-Policy** in `lib/subagent-runtime.ts`: erlaubte Profile, Overrides mit Vorrang vor Aufruf und Profil; die Tool-Beschreibung nennt nur erlaubte Profile; Kosten der Subagent-Sessions zählen zum Knoten und zur Execution.
- **Session-Modi**: `new`, `persistent` (Mutex je Schlüssel, neue Session bei geänderter Konfiguration, Option zum Behalten, Tabelle `persistent_agent_sessions` mit `profile_hash`, Migration 003), `forkTemplate`.
- **Worktree je Lauf** (Branch `pi-workflow/<workflow>/<exec>-<node>`), Aufräumen *nach Erfolg* / *immer* (Änderungen als `worktreePatch` im Item) / *nie*.
- **Ausgabe** nach 06 §11 inklusive `structured`, `usedFallback`, `subagents`, Worktree-Feldern, `memoryKey`, optionalem Transkript; Bildanhänge aus Binärfeldern.
- **Sicherheitsprüfungen** (`agentMayWrite()`): die Warnung `untrusted_input_to_privileged_agent` und `unsafe_exposed_instance` sehen jetzt Profil, Tools- und MCP-Sub-Node.
- **Editor**: Node Creator › *Agents* mit den Profilen (Farbe, Modell) und *Pi Agent* ohne Profil; „+“ an jedem Sub-Node-Port öffnet die passenden Sub-Nodes (am Subagents-Port die Profile); Agent-Karte mit Profilfarbe, Profil und Modell; Auswahllisten für Profile, Skills, MCP-Server und Sessions aus dem Projektordner des Agents; NDV mit Tab *Transkript* (eingebettetes Chat-Panel, live, Item-Navigation, Subagents darin öffnen), Kostenzeile und „Als Agent-Profil speichern“ (global oder Projekt); schmales NDV für Sub-Nodes.
- **API**: `GET/POST /api/workflows/agents`; `node-options` um `agentProfiles`, `skills`, `mcpServers`, `sessions`.

### Eingriffe in Upstream-Dateien in P3a (mit `[agentic-fork]` markiert)

`lib/rpc-manager.ts` (Ressourcen aus dem Workflow-Eintrag, Subagent- und Workflow-Tools, feste Tool-Auswahl), `lib/subagent-runtime.ts` (Policy beim Start), `lib/subagents.ts` (`parseSubagentResourceSnapshot()` herausgelöst), `lib/builtin-extensions.ts` (`selectMcpServers()`, Optionen `servers`/`exposure`), `AGENTS.md`.

## 6. Ergebnisse P3b (Build with pi)

| Kriterium | Ergebnis | Nachweis |
|---|---|---|
| A3b.1 Golden-Prompts 1–3 erzeugen gültige Vorschläge mit den erwarteten Nodes | erfüllt | `lib/workflows/builder.integration.test.mjs`: echte Builder-Session über `startRpcSession()`, aufgezeichnete Modellantworten aus `lib/workflows/builder/__fixtures__/golden/*.json` (Wochen-Review mit Profil und Push; Bug-Webhook mit Header-Auth, Output-Parser, If, Worktree-Agent, Respond to Webhook; Fehlerzweig als JSON-Patch an einem bestehenden Workflow). Geprüft: Node-Typen, Kanten, Parameter, keine Fehler-Issues, Diff (IDs bleiben), Credential-Werte erreichen das Modell nie |
| A3b.2 Vorschau mit Übernehmen / Verwerfen / Einzeln prüfen; Übernahme ist ein Undo-Schritt; Konflikt bei geänderter Version | erfüllt | Integrationstest (Speichern mit Quelle `builder`, `version_conflict`, `lastProposal` an den Agenten) und `node e2e/workflows/builder.mjs`: Prompt-Feld im leeren Workflow, Panel mit Chat, Badges *neu/geändert/entfernt*, zwei von drei Nodes einzeln übernommen, Strg+Z nimmt die Übernahme als Ganzes zurück, Verwerfen, Konflikt nach Speichern an anderer Stelle mit automatischer Nachricht an den Builder, 13 Themes × Desktop und Telefon |
| A3b.3 Dry-Run kostet nichts; echter Lauf nur nach Bestätigung | erfüllt | Testlauf im Modus `builder_test` startet keine Agent-Session (Treiber zählt), Kosten 0; `realAgents: true` fragt über `ctx.ui.confirm` (pi-Dialog im Chat), abgelehnt → nichts läuft; E2E prüft die `builder_test`-Execution |

Tests: 5 Unit-Tests (`lib/workflows/builder/builder.test.mjs`: JSON-Patch inkl. Prototype-Schutz, Normalisierung, Diff, Teilübernahme, Dry-Run in der Engine), 5 Integrationstests, 1 Sidebar-Test; Workflow-Tests gesamt 117. E2E: `builder.mjs` (neu), `editor.mjs`, `triggers.mjs`, `agents.mjs` grün.

### Funktionsumfang
- **Builder-Session** je Workflow (Meta-Eintrag `pi-web:workflow-builder`, Tabelle `builder_sessions`, Migration 004) im Projektordner bzw. `~/pi-cwd`; nur `read` und die 13 Builder-Tools (10 §2), keine Skills, kein MCP, keine Subagents; Skill als Systemprompt-Anhang, bei jedem Start aktuell.
- **Vorschläge** als ganzer Workflow oder JSON-Patch (RFC 6902) gegen den Editor-Stand; Normalisierung (IDs über ID oder Namen erhalten, eindeutige Namen, Typversion, Positionen neuer Nodes aus dem Tidy-up relativ zum Nachbarn, max. 200 Nodes), Validierung, Diff nach Node-ID, ein offener Vorschlag je Workflow, Ereignis über den Execution-Stream.
- **Testläufe** (`workflow_test_run`): Trigger simuliert (Start-Items oder Beispiel je Trigger-Typ), Pin-Data gilt, Agent-Nodes und Nodes mit Nebenwirkungen simulieren (`NodeType.dryRun` / `sideEffects`), Ergebnis kompakt je Node.
- **Editor**: Knopf *Build with pi* (Strg+I), Panel 360–480 px verstellbar (Telefon: Vollbild) mit eingebettetem Chat, Prompt-Feld mit Beispielen im leeren Workflow, Vorschauleiste mit Zusammenfassung, Issues, *Einzeln prüfen* (Häkchen je Node, Parameter vorher/nachher), Canvas während der Vorschau schreibgeschützt, Entwurf 1 s entprellt an den Server.
- **Chat**: Gruppe „Workflow-Läufe“ je Projekt in der Sidebar (eingeklappt, öffnet sich für die gewählte Session, Lauf-Indikator), Kopfzeile „Gestartet von Workflow … · Execution · Node“ bzw. Builder-Hinweis mit Links.
- **API**: `GET/POST /api/workflows/[id]/builder`, `GET …/builder/proposal`, `POST …/builder/proposal/[proposalId]`, `PUT …/builder/draft`.

### Eingriffe in Upstream-Dateien in P3b (mit `[agentic-fork]` markiert)
`lib/rpc-manager.ts` (Builder-Extension und Tool-Namen), `lib/session-list-scanner.ts` (Builder-Sessions, Index-Version 3), `lib/types.ts` (`builder?` an der Relation), `lib/session-tree.ts`, `components/SessionTree.tsx`, `components/SessionSidebar.tsx` (Gruppe „Workflow-Läufe“), `components/ChatWindow.tsx` (Kopfzeile, feste Builder-Tools), `app/globals.css`, `components/SessionTree.test.mjs` (Zeilenhöhen-Vertrag), `AGENTS.md`.

## 7. Ergebnisse P4 (Flow & Daten)

| Kriterium | Ergebnis | Nachweis |
|---|---|---|
| A4.1 Alle Nodes aus 05 (P4) mit Tests; Code-Node in JS und Python | erfüllt bis auf XLSX/ODS (siehe Abweichungen) | `lib/workflows/engine/flow.test.mjs` (Switch, Filter, Loop Over Items, Wait), `lib/workflows/nodes/data.test.mjs` (Sort, Limit, Aggregate, Split Out, Remove Duplicates, Summarize, Rename Keys, Date & Time, Crypto, Compare Datasets, HTML, Markdown, XML, Convert to File, Extract from File, Compression), `lib/workflows/nodes/code-actions.test.mjs` (Code in beiden Sprachen und Modi, Rückgabeformate, Konsole, Syntax- und Laufzeitfehler, Timeout, Speicherlimit mit neuem Worker, `python_unavailable`; Execute Command, Read/Write Files mit Allow-List und Symlink-Schutz, Git, Pi Session) |
| A4.2 Pin-Data, Execute step, Debug in editor, Retry von Executions | erfüllt | Engine-Tests (Retry ab dem fehlgeschlagenen Node mit früheren Run-Daten, `retrySuccessId`; partielle Ausführung: saubere Vorfahren bleiben, geänderte laufen) und `node e2e/workflows/flow-data.mjs`: Retry mit aktuellem Workflow, Debug in editor pinnt die Ausgaben, Wait per Resume aus der Executions-Ansicht, Code-Editor und Konsole, Datei-Download, 13 Themes × Desktop und Telefon |

Wait und Resume: Wartezeiten unter 65 s im Prozess; längere parken die Execution (`waiting`, Slot frei, Zustand in der DB) und laufen per Zeit (Sweeper, auch nach einem Neustart) oder über die einmalige Resume-URL weiter; Stop bricht eine wartende Execution ab. Getestet mit Neustart des Service auf denselben Dateien und dem öffentlichen Resume-Handler (falsches Token, falsche Methode, Einmaligkeit).

Tests: 21 neue Unit-/Integrationstests (Workflow-Tests gesamt 139). E2E: `flow-data.mjs` (neu) sowie `editor.mjs`, `triggers.mjs`, `agents.mjs`, `builder.mjs` grün.

### Funktionsumfang
- **Engine**: `ctx.putExecutionToWait()` / `getResumeData()` / `getNodeContext()` / `getNodeOutputs()` / `addConsoleOutput()`; Run-Ergebnis `waiting`; Resume über dieselbe Execution-ID; Retry und partielle Ausführung starten aus einem Zustand (`engine/continue.ts`); Binärdaten unter `workflow-data/` mit Download-Route und 100-MB-Grenze je Execution.
- **Nodes** (05 P4): Switch (Regeln mit Fallback oder Expression), Filter (optional Ausgang für Verworfenes), Loop Over Items, Wait (Zeit, Zeitpunkt, Webhook mit Zeitlimit), Sort, Limit, Aggregate, Split Out, Remove Duplicates (auch über Executions hinweg), Summarize, Rename Keys, Date & Time, Crypto, Compare Datasets, HTML (CSS-Selektoren, Vorlage, Tabelle), Markdown, XML, Convert to File / Extract from File (CSV, TSV, JSON, Text, HTML, ICS), Compression (zip, gzip), Code (JavaScript im Worker-Pool, Python als Subprozess), Execute Command, Read/Write Files, Git, Pi Session.
- **API**: `POST …/executions/[id]/retry`, `POST …/executions/[id]/resume`, `GET …/executions/[id]/binary/[binaryId]`, `ALL /webhook-waiting/[executionId]/[token]`, `POST …/run` mit `previousExecutionId`.
- **UI**: Code-Editor mit Syntaxfarben, Zeilennummern und Tab-Einrückung für `code`/`json`; NDV mit Konsole, Dateien (Ansehen/Herunterladen) und Warte-Status; Executions mit *Retry* (aktueller oder damaliger Workflow), *Debug in editor*, *Resume now*, Stop für wartende Läufe; Execute step nutzt die letzte Execution; ein Tippen öffnet Nodes auf schreibgeschützten Canvas-Ansichten (Telefon, Executions).
- **Abhängigkeiten** (MIT, nur serverseitig): `fflate`, `fast-xml-parser`, `node-html-parser`, `marked`, `turndown`.

## 8. Ergebnisse P5 (Härtung)

| Kriterium | Ergebnis | Nachweis |
|---|---|---|
| A5.1 Resilienz- und Soak-Tests grün | erfüllt für alle sieben Szenarien aus 13 §3 und einen Soak-Lauf über 3 Minuten; der 24-Stunden-Lauf ist vorbereitet, aber nicht gelaufen | `node e2e/workflows/resilience/run.mjs` (kill -9 mitten im Agent-Lauf, SIGTERM mit Gnadenfrist, Neustart während eines Waits, zwei Stunden verpasste Cron-Läufe, zwei Prozesse auf einem Agent-Ordner, Webhook-Burst, Pruning von 10 000 Executions), `node e2e/workflows/resilience/soak.mjs` (20 aktive Workflows; RSS, FDs und Timer stabil) |
| A5.2 Versionen mit Diff, Audit-Log, Backup und Wiederherstellung, Deutsch vollständig | erfüllt | `lib/workflows/backup.test.mjs` (Backup, Wiederherstellung in einen leeren Agent-Ordner, Schlüsselrotation), Versionen-Panel im Editor (Vergleich mit dem aktuellen Stand, Wiederherstellen als neue Version), Audit-Ansicht in Workflows › Einstellungen; `lib/i18n/registry.test.mjs` prüft, dass `de` jeden englischen Schlüssel mit denselben Platzhaltern hat (App und Workflow-Bereich, rund 2300 Texte) |
| A5.3 Plugin-API `apiVersion 1` eingefroren, Beispiel-Plugin und SDK-Harness grün | erfüllt | `packages/workflow-sdk` (Typen aus dem App-Vertrag mit Compile-Zeit-Prüfung, `defineNode`/`defineCredential`, `runNode`/`runTrigger`), `lib/workflows/plugins/loader.test.mjs`, Tests des Beispiel-Plugins |

Die Resilienz-Szenarien fanden zwei Fehler, beide behoben: Nach `kill -9` blieb der neue Prozess bis zum Ablauf der Sperre passiv, und Läufe eines toten Inhabers wurden erst nach 60 s `crashed`. Jetzt wird die Sperre eines toten Inhabers sofort übernommen und seine Läufe sofort als abgestürzt markiert; Wiederherstellung und Pruning laufen, sobald dieser Prozess die Sperre hält.

### Funktionsumfang
- **Laufzeit**: Wiederaufnahme beim Start (Executions aus der Queue laufen unter ihrer ID weiter, abgestürzte werden nach `autoResumeCrashed` als Retry fortgesetzt, eine Push-Meldung für unterbrochene Läufe), Provider-Rate-Limits je Agent-Durchgang, Pruning von Executions samt Dateien (optional ihrer Agent-Sessions), überzähliger Versionen und alter Audit-Einträge (stündlich und auf Abruf), WAL-Checkpoint beim Schließen, Workflow-Zeile im Debug-Panel.
- **Betrieb**: Workflows › Einstellungen (globale Settings, Aufbewahrung, Rate-Limits, Schlüsselstatus, Backup, Audit-Log), Versionen-Panel, JSON-Export, Import von Pi-Web- und n8n-Workflows mit Zuordnungstabelle und Hinweisen, `pi-web workflows backup <ordner>` und `pi-web workflows rotate-key`, Routen `backup`, `prune`, `audit`, `import`, `plugins`.
- **Plugins**: Loader mit Prüfung von Manifest, API-Version, Namespace und Modulpfaden; ein fehlerhaftes Plugin wird als Ganzes deaktiviert; fehlende Typen werden Platzhalter; `reloadPlugins()` aktiviert betroffene Workflows neu.
- **Deutsch**: Sprache `de` für die ganze App und den Workflow-Bereich, Browser-Erkennung (`de`, `de-*`), kompakte Zeitangaben in der Seitenleiste.
- **Security-Review (12)**: neu sind ein Banner bei Betrieb ohne Passwort auf einer Nicht-Loopback-Adresse (`unprotectedHost` in der angemeldeten Health-Antwort), Audit-Einträge auch für Speichern (Versions-ID, ohne Autosave), Settings- und Variablen-Änderungen (nur Schlüsselnamen) und Builder-Übernahmen, und ein bestehendes Backup-Ziel wird selbst gegen die Allow-List geprüft (ein leerer Ordner oder Link außerhalb wird abgelehnt). Geprüft und unverändert: Login-Matcher für `/workflows`, Origin- und Host-Prüfung aller `/api`-Routen in `proxy.ts`, öffentliche Routen nur mit eigener Authentifizierung, Maskierung von Credential-Werten und Headern, `untrusted_input_to_privileged_agent`, Ressourcengrenzen aus 12 §6.

Tests: Workflow-Tests gesamt 153 (P5: Härtung, Backup, n8n-Import, Plugins, ungeschützte Instanz), dazu die Resilienz-Szenarien als echte Prozesse.

## 9. Ergebnisse P6 (Extras)

Die Spezifikation legt die Abnahme für P6 erst bei Beauftragung fest (13 §4). Geprüft wurde gegen den Plan (§2.1, §7, §11) mit diesen Kriterien:

| Kriterium | Ergebnis | Nachweis |
|---|---|---|
| A6.1 Gehostete Formulare: Felder, Pflicht und Typen, mehrseitig über den Form-Node, Abschlussseite, Basic Auth, Einmal-URL der Folgeseite | erfüllt | `lib/workflows/hosted/hosted.test.mjs`, `node e2e/workflows/extras.mjs` (Formular auf dem Telefon ausgefüllt, zwei Seiten und Abschluss) |
| A6.2 Gehosteter Chat: Seite, Nachrichten als Stream (Token-Deltas des Agenten), Antwort des letzten Nodes, Gedächtnis je Besucher über `persistent` und `memoryKey = {{ $json.sessionId }}` | erfüllt | Unit-Test (Seite mit CSP-Nonce, NDJSON-Stream, Prüfung der Session-ID), E2E im Browser |
| A6.3 Insights: Läufe, Fehlerquote, Laufzeit, Kosten je Workflow und Modell, Top-Fehler, Builder-Kosten, Vergleich mit dem Zeitraum davor | erfüllt | `lib/workflows/evaluations.test.mjs` (Insights-Teil), E2E (Dashboard, Zeitraum, Themes) |
| A6.4 Evaluations: Datensatz, ein Lauf je Zeile im Modus `evaluation`, Metriken (enthält, gleich, Ähnlichkeit, Muster, Zahl), Mittelwerte, Vergleich zum Lauf davor, „Check if evaluating“ | erfüllt | `lib/workflows/evaluations.test.mjs`, E2E (Evaluations-Tab) |
| A6.5 Vorlagen: lokal mitgeliefert, „Vorlage verwenden“ legt einen inaktiven Workflow mit `meta.templateId` an | erfüllt | Test: jede Vorlage ist ein gültiger Workflow; E2E (Galerie, Kategorie, Übernahme) |

Tests: 9 neue Unit-/Integrationstests (Workflow-Tests gesamt 168), Migration 5 mit eigenem Test (Umbau der Executions-Tabelle ohne Datenverlust). E2E: `extras.mjs` (neu, 13 Themes × Desktop und Telefon, Deutsch).

### Funktionsumfang
- **Form Trigger** (`pi.formTrigger`, `/form/<path>`, Test unter `/form-test/<path>`): Felder Text, langer Text, Zahl, E-Mail, Passwort, Datum, Auswahl (auch mehrfach), Checkboxen, Datei (als Binärdaten); Pflichtfelder und Typen werden geprüft und die Seite mit Fehlermeldung und den eingegebenen Werten neu gezeigt; Abschluss sofort oder nach dem Workflow; Basic Auth.
- **Form** (`core.form`): *Nächste Formularseite* parkt die Execution als Formular-Wait (`/form-waiting/<execution>/<token>`, `$execution.resumeFormUrl`, Einmal-Token wie beim Resume-Webhook); *Formular-Ende* bestimmt die Abschlussseite. Ohne Form Trigger dient die Seite als Freigabe („Human in the loop“), z. B. per Push-Link.
- **Chat Trigger** (`pi.chatTrigger`, `/chat/<webhookId>`, Test unter `/chat-test/…`): gehostete Seite (ohne Fremd-Skripte, CSP mit Nonce) oder nur Endpunkt mit CORS (`embedded`); Nachrichten als NDJSON-Stream mit Token-Deltas (`agent_delta`) und Tool-Hinweisen; Basic Auth; eigenes Rate-Limit.
- **Insights** (`GET /api/workflows/insights`, Workflows › Insights): Kacheln mit Trend, Läufe pro Tag (fehlgeschlagene markiert), Tabellen je Workflow und Modell, häufigste Fehler; Builder- und Evaluationsläufe zählen nicht zu den Läufen, die Builder-Kosten stehen eigens.
- **Evaluations** (Migration 5, `pi.evaluationTrigger`, `core.evaluation`, Editor-Tab *Evaluations*, Routen unter `/api/workflows/[id]/evaluations`): Datensatz als JSON, Läufe im Hintergrund (einer je Workflow, abbrechbar), Ergebnisse je Zeile mit Link zur Execution.
- **Vorlagen** (Workflows › Vorlagen, `GET /api/workflows/templates`, `POST …/templates/[id]`): sieben Vorlagen (Wochen-Review, Bug-Triage per Webhook, Chat-Assistent, Anfrageformular, Freigabe vor dem Handeln, tägliche Git-Zusammenfassung, Agent evaluieren); Namen und Beschreibungen in allen vier Sprachen.
- **Send and Wait for Approval** (`core.approval`, 05): Push mit Link auf eine Seite mit *Freigeben*/*Ablehnen*, Ausgänge *approved* und *rejected*, optionales Zeitlimit (danach *rejected*).
- **Plugin-API**: additiv in `apiVersion 1` ergänzt (`ExecutionMode` `evaluation`, `execution.resumeFormUrl`, `WaitRequest.form`, `HostedFormPage` mit `buttons`), SDK-Typen nachgezogen.

## 10. Abweichungen von der Spezifikation und offene Punkte

| Stelle | Abweichung | Wann klären |
|---|---|---|
| `ExecuteContext` (02 §5) | zusätzlich `evaluateExpression()`, `assertCwdAllowed()`, `getInputCount()`, `addHint()`, `sendWebhookResponse()`, `executeWorkflow()` | in P5 in 02 §5 und 11 §9 nachgetragen (Teil von `apiVersion 1`) |
| `NodeType` / `TriggerContext` (07 §1.3, 11) | `NodeType.webhook` (`methods`, `path`, `responseMode`, `handle`) statt eines eigenen Webhook-Kontexts; `TriggerImplementation.manualOnly`/`invokedOnly`; `TriggerContext` zusätzlich `settings`, `isWorkflowRunning()`, `assertPathAllowed()`; `emit` ist asynchron und liefert die Execution-ID | in P5 in 11 §9 nachgetragen |
| `NodeProgressEvent` | neue Art `agent_run`, über die der Service `execution_agent_runs` schreibt | bleibt (intern, nicht Teil der Plugin-API) |
| Projekt-Workflows | Scope `project`: Dateien in `<projekt>/.pi/workflows/`, nur in vertrauten Ordnern aktiv und lauffähig | erledigt (§15) |
| Pi-Session-Trigger | Sessions der pi CLI über einen Beobachter der Session-Dateien (Option, Standard an) | erledigt (§15) |
| Binärdaten | Webhook-Uploads und Raw Body bleiben inline (Base64) im Item: beim Lesen der Anfrage gibt es noch keine Execution; Binärdaten sind nicht pinbar (wie spezifiziert) | bleibt |
| Settings › Workflows | eigene Seite im Workflow-Bereich (Workflows › Einstellungen) statt eines Abschnitts in Pi Webs Einstellungen; `allowUnprotectedActivation` bleibt die Umgebungsvariable `PI_WEB_ALLOW_UNPROTECTED_ACTIVATION=1`: eine Einstellung ließe sich auf einer ungeschützten Instanz gerade von dem setzen, vor dem sie schützen soll | bleibt |
| CLI | `rotate-key` und `backup` gebaut; Wiederherstellen ist dokumentiertes Zurückkopieren bei gestopptem Pi Web, kein eigener Befehl | bleibt |
| Webhook-IP | Route-Handler sehen keine Socket-Adresse; die IP-Liste nutzt den rechten Eintrag von `X-Forwarded-For` und braucht einen Reverse Proxy (dokumentiert) | bleibt |
| Rate-Limit | zählt jeden Aufruf einer Route, auch abgelehnte (Reihenfolge laut Spezifikation vor der Authentifizierung) | bleibt |
| Error-Workflow | nicht für Sub-Workflow-Executions (`integrated`); der Fehler landet im Aufrufer | bleibt (wie n8n) |
| Sidebar (Chat) | Link „N weitere in Executions“ ab 20 Sessions; Aufklapp-Zustand im Browser gespeichert; in der Liste *Zuletzt* stehen Workflow-Sessions weiterhin normal | erledigt (§15) |
| Builder-Skill | `lib/workflows/builder/skill.ts` (versionierte Konstante) statt `SKILL.md`: der Server-Bundle liest keine Markdown-Datei zur Laufzeit zuverlässig | bleibt |
| Builder-Ressourcen | lädt Extensions (sonst fehlen Modelle, die eine Extension bereitstellt); die Allowlist hält ihre Tools heraus | bleibt (dokumentiert) |
| Builder-Vorschau | Doppelklick öffnet den Node schreibgeschützt mit Parametern vorher/nachher; entfernte Kanten gestrichelt | erledigt (§15) |
| Builder-Qualität | `e2e/workflows/builder-golden-live.mjs` für den monatlichen Lauf gegen ein echtes Modell; hier nicht gelaufen (kein Modell in der Umgebung) | eingerichtet, Lauf durch euch |
| Expression-Editor (09 §6) | weiterhin Textfeld statt CodeMirror, jetzt mit Syntaxfarben, großem Editor (⤢) und Autocomplete auch in Edit-Fields-Werten und Bedingungen | erledigt (§15) |
| Code-Editor (04 §1) | weiterhin Prism-Textfeld statt CodeMirror, jetzt mit Vorschlägen (`$input`/`_input`, Node-Namen …) und markierter Fehlerzeile | erledigt (§15) |
| Daten-Nodes | XLSX/ODS (eigener Leser/Schreiber auf fflate + fast-xml-parser), Sort *Code*, Pi Session *Export HTML*, Git mit Token-Credential, `$('Loop Over Items').context` | erledigt (§15) |
| Approval / Human in the loop | in P6 gebaut: `core.approval` (Send and Wait for Approval, Ausgänge *approved*/*rejected*, Push mit Link, Zeitlimit → *rejected*) und der Form-Node *Nächste Formularseite*; beide als Formular-Wait mit Einmal-URL | bleibt |
| Sub-Workflow mit Wait | der Aufrufer wartet mit und läuft mit dem Ergebnis weiter | erledigt (§15) |
| Pi-Picker für Modell und Projektordner | ModelSelector und DirectoryPicker im NDV | erledigt (§15) |
| Overrides im NDV (06 §13) | Punkt-Marker und „Auf Profil zurücksetzen“ für Modell, Reasoning, Systemprompt-Modus, Isolation | erledigt (§15) |
| Agent-Karte | 400 px statt 240 px breit, Port-Beschriftungen kurz und versetzt (acht Ports passen sonst nicht) | bleibt |
| Agent-Parameter | `limits.keepSessionAliveMs` (Standard 2 min); Anhänge auch als Dateien im Projekt; Code mode `inherit` folgt dem Chat-Standard des Ordners | erledigt (§15) |
| Subagent-Kosten | laufen während des Laufs ins Budget (Polling der Kind-Sessions); bei Überschreitung werden auch Hintergrund-Subagents gestoppt | erledigt (§15) |
| Profile ohne Extensions | laden auch keinen Provider, den eine Extension registriert (wie Subagents); das Profil muss die Extension nennen (`extensions: <name>`) | bleibt (dokumentiert) |
| NDV | verstellbare Spalten, Item-Verknüpfung beim Hover (pairedItem), Dateivorschau (Bild, Text), JSON mit Syntaxfarben, virtuelles Scrollen | erledigt (§15) |
| Versionen-Panel (09 §9) | Vergleich zwischen zwei beliebigen Versionen | erledigt (§15) |
| Verlassen mit ungespeicherten Änderungen | Dialog *Speichern / Verwerfen / Abbrechen* | erledigt (§15) |
| Undo nach Umbenennen | die Lauf-Anzeige folgt jeder Umbenennung per Node-ID, auch Undo/Redo | erledigt (§15) |
| Deutsch (`de`) | vollständig; Beschreibungen und Parameterbezeichnungen der Node-Typen bleiben Englisch (wie in n8n, sie kommen vom Server) | bleibt |
| Chat Trigger | Adresse ist `/chat/<webhookId>` des Nodes statt `/chat/<workflowId>` (eindeutig je Trigger, nicht aus der Workflow-ID ableitbar); „Execute workflow“ im Editor startet mit einer Beispielnachricht statt eines Chat-Panels, getestet wird über `/chat-test/…` nach „Listen for test event“; Antwort ist das Feld `text`/`output`/`answer`/`message` des letzten Nodes (einstellbar), kein eigener „Respond to Chat“-Node | bleibt |
| Form Trigger | Modus *Respond to Webhook*; Abschluss als Text oder Weiterleitung (auch Form-Node) | erledigt (§15) |
| Evaluations | Datensatz in `workflows.db` statt einer Tabelle/Sheet; Zeilen laufen nacheinander; Metriken vom Typ LLM-Judge gibt es nicht als eigenen Typ (ein Agent-Node mit strukturierter Ausgabe und der Metrik-Art *Zahl* leistet das) | bleibt |
| Insights | Pruning verdichtet gelöschte Executions in ein Tages-Rollup (Migration 7); 30/90 Tage behalten ihre Geschichte; p95 und Top-Fehler aus den behaltenen Executions | erledigt (§15) |
| Vorlagen | als TypeScript-Konstanten mitgeliefert (`lib/workflows/templates.ts`), keine Online-Galerie; Version der Vorlage wird nicht mitgeführt | bleibt |
| WebKit-Smoke-Test | nicht gelaufen (in der Umgebung nur Chromium); statische Prüfung der Abhängigkeiten statt dessen | vor dem Release |

## 11. Bekannte Lücken und Risiken

- **Graceful Shutdown**: am Workflow-Service mit SIGTERM geprüft (Resilienz-Szenario 2); ob der Next.js-Produktionsserver die Gnadenfrist ebenso einhält, ist ungetestet. Abgestürzte Läufe werden beim nächsten Start `crashed` und je nach `autoResumeCrashed` fortgesetzt.
- **Produktionsbuild:** am 2026-11-30 in einer separaten Kopie von HEAD gebaut (Turbopack, `next build`): erfolgreich. 19 Warnungen „Dynamic filesystem access causes tracing of the whole project“, davon fünf im Workflow-Code (Python-Aufruf, `.pi/mcp.json`-Lesen, Binärablage) und der Rest in Upstream-Dateien; sie betreffen nur die Größe eines Standalone-Outputs. Nicht geprüft: das Docker-Image selbst (Healthcheck, `WITH_PYTHON`, `stop_grace_period`) und A2.1/A2.2 im Container mit Reverse Proxy.
- **Docker und Reverse Proxy nicht ausprobiert:** in dieser Umgebung gibt es kein Docker; A2.1 und A2.2 wurden am echten Server-Prozess geprüft (siehe §4).
- `$jmespath` ist seit §15 vorhanden (`jmespath` 0.16.0, Apache-2.0). Der 24-Stunden-Soak (`SOAK_MS=86400000`) ist nicht gelaufen, nur drei Minuten.
- Die Gesamtsuite zeigt weiterhin die vier umgebungsbedingten Fehlschläge, die schon vor P0 bestanden (siehe §11).

## 12. Gesamtcheck P0–P6 (2026-11-30)

### 12.1 Gegen die Spezifikation

Vorgehen: maschinelle Abgleiche (Node-Katalog 05 gegen die Registry, API-Liste 08 gegen `app/api`, Expression-Globals 03 gegen die Sandbox, Agent-Parameter 06 gegen `pi.agent`, alle MUSS-Aussagen), Security-Review gegen 12, UI-Spezifikation 09 Punkt für Punkt, dazu alle Unit-/Integrationstests (Workflow-Suite 170 grün) und alle Workflow-E2E-Läufe gegen den Dev-Server (editor, triggers, agents, builder, flow-data, extras; jeweils 13 Themes × Desktop und Telefon).

Gefunden und im Check behoben:

| Stelle | Befund | Behoben durch |
|---|---|---|
| 08 §2 | `GET /api/workflows/[id]/export` und `POST …/versions/[versionId]/restore` fehlten | Export als n8n-JSON (Typen, Sub-Node-Ports und abweichende Parameter zurückgemappt, Credentials nur `{ id, name }`, Rundreise getestet) oder Pi-Web-JSON; Restore als Route mit Versionssperre; Menüeintrag „Für n8n herunterladen“ |
| 05 | `core.approval` (Send and Wait for Approval) fehlte | gebaut, mit Test; Vorlage „Freigabe, bevor ein Agent handelt“ nutzt ihn |
| 09 §2.1 | Aktiv-Filter, Sortierung nach letztem Lauf, „Mit pi bauen“ beim Anlegen und im leeren Zustand fehlten | gebaut; zusätzlich „Aus Vorlage“ |
| 09 §2.2 | Filter nach Workflow, Modus, Zeitraum und Custom Data fehlten | gebaut |
| 09 §4 | Kategorie *Human in the loop* im Node Creator fehlte | Node-Gruppe `human` (additiv in `apiVersion 1`) für Form und Approval |
| 12 §2, §7 | Banner ohne Passwort fehlte; Audit ohne Speichern, Settings, Variablen, Builder-Übernahmen; Backup-Ziel über Link | in P5 behoben (siehe §8) |
| 12 §6 (neu in P6) | GET der Formular- und Chat-Seiten war nicht rate-limitiert, Basic Auth ließ sich darüber ungebremst raten | jede Methode zählt (GET mit doppeltem Kontingent) |
| Approval | ohne öffentliche URL zeigt der Push-Link auf 127.0.0.1 | Hinweis am Node mit Verweis auf Workflows › Einstellungen |

Offen gegenüber der Spezifikation (bewusst, mit Begründung in §10): `$jmespath` (Abhängigkeit `jmespath` nicht freigegeben), XLSX/ODS, `keepSessionAliveMs`, Projekt-Workflows (nur global), Pi-Session-Trigger für CLI-Sessions, NDV-Feinheiten (verstellbare Spalten, Item-Verknüpfung beim Hover, JSON mit Syntaxfarben, Virtualisierung, Doku-Link), Expression- und Code-Editor ohne CodeMirror, Verlassen-Dialog mit drei Optionen, echte Pi-Picker für Modell und Ordner, Override-Marker im NDV, Subagent-Budget mitten im Lauf, Versionsvergleich zwischen zwei beliebigen Versionen.

### 12.2 Gegen das, was man von einer Workflow-Plattform erwartet (n8n als Maßstab)

| Erwartung | Stand |
|---|---|
| Visueller Editor, Undo, Copy/Paste, Shortcuts, Pin Data, Execute step, Debug in editor, Retry | vorhanden |
| Trigger: manuell, Zeitplan, Webhook, Formular, Chat, Fehler, Sub-Workflow, Datei, Git, Pi-Session | vorhanden |
| Ablauf und Daten: If, Switch, Merge, Loop, Wait, Filter, Sort, Aggregate, Code (JS/Python), Dateien, XML/HTML/Markdown, Krypto, Datum | vorhanden (ohne XLSX) |
| Mensch im Ablauf: Formularseiten, Freigabe mit Push | vorhanden |
| KI: Agent mit Modellen, Tools, MCP, Skills, Subagents, Memory, strukturierter Ausgabe, Budgets, Worktree; Bauen per Chat; Evaluations | vorhanden, über n8n hinaus (Pi-Sessions als Agent) |
| Betrieb: Credentials verschlüsselt, Variablen, Versionen, Import/Export (n8n), Vorlagen, Insights, Audit, Backups, Pruning, Crash-Recovery, Health, Push bei Fehlern, Deutsch | vorhanden |
| **HTTP Request** und Konnektoren (E-Mail, GitHub, Chat), generisches OAuth2 | vorhanden seit P7 (§15): HTTP Request, E-Mail (SMTP/IMAP), GitHub, Telegram als mitgelieferte Plugins; OAuth2 generisch und je Plugin |
| Mehrere Benutzer, Rollen, Teilen, Projekte/Ordner | Benutzer und Rollen nicht vorgesehen (D2: Single-User); Projekt-Workflows seit §15 |
| Skalierung (Queue-Modus, Worker), Prometheus-Metriken, Log-Streaming | nicht vorgesehen; ein Prozess mit Sperre und Passivmodus, `/api/workflows/health` |
| Versionsverwaltung in Git | Workflows sind JSON-Dateien unter `~/.pi/agent/workflows/` und lassen sich von Hand mit Git versionieren; keine eingebaute Anbindung |
| Datentabellen | fehlen (Variablen und `staticData` decken einfache Fälle) |

### 12.3 Nicht prüfbar in dieser Umgebung

Der Produktionsbuild lief in einer separaten Kopie (siehe §11) erfolgreich. Nicht prüfbar: Docker-Image und Reverse Proxy (kein Docker), WebKit/Safari (nur Chromium), 24-Stunden-Soak (nur 3 Minuten), echte Modelle beim Builder (nur Faux-Provider).

## 13. P7 (Plugins)

Umgesetzt in der Nacharbeit (§15). Chat-Dienst nach D11: Telegram.

## 14. Arbeitsweise und Prüfbefehle

```bash
npm ci                                   # node_modules fehlen in einer frischen Session
node_modules/.bin/tsc --noEmit
npm run lint
node --experimental-strip-types --test "lib/workflows/**/*.test.mjs"
npm run dev                              # Port 30141; nie next build
node e2e/workflows/editor.mjs            # P1-Abnahme gegen den laufenden Dev-Server (Screenshots: test-results/workflows/)
node e2e/workflows/triggers.mjs          # P2-Abnahme (Credentials, Webhook, Aktivierung, Expressions, Themes)
PI_CODING_AGENT_DIR=$(node e2e/workflows/agents-setup.mjs) npm run dev   # Dev-Server mit Faux-Modellen und Profilen
node e2e/workflows/agents.mjs            # P3a-Abnahme gegen diesen Server
node e2e/workflows/builder.mjs           # P3b-Abnahme gegen denselben Server
node e2e/workflows/flow-data.mjs         # P4-Abnahme (beliebiger Dev-Server)
node e2e/workflows/resilience/run.mjs    # P5: Resilienz-Szenarien als echte Prozesse (ohne Dev-Server)
node e2e/workflows/resilience/soak.mjs   # P5: Soak, 3 Minuten; SOAK_MS=86400000 für 24 h
node e2e/workflows/extras.mjs            # P6-Abnahme (Vorlagen, Formular, Chat, Evaluations, Insights; beliebiger Dev-Server)
node --experimental-strip-types --test "workflow-plugins/**/*.test.mjs"   # P7: mitgelieferte Konnektoren
node e2e/workflows/builder-golden-live.mjs --model provider/modelId       # Golden Prompts gegen ein echtes Modell (monatlich)
```

`next dev` kann `AGENTS.md` verändern (generierter Block) — vor dem Commit `git status` prüfen.

## 15. Nacharbeit: offene Punkte und P7 (2026-11-30)

Auftrag: alle offenen Punkte aus §10–§12 schließen und P7 umsetzen; Chat-Dienst nach D11: **Telegram**.

### P7 (Plugins)

| Kriterium | Ergebnis | Nachweis |
|---|---|---|
| Fremde Plugins laden, UI, Hot-Reload | erfüllt: globale Pakete aus Settings › Plugins mit `pi.workflow` und die mitgelieferten aus `workflow-plugins/*`; Neuladen nach jeder Änderung in Settings › Plugins und per Knopf; Workflows › Einstellungen zeigt Plugins, Node-Typen und Fehler; Settings › Plugins markiert Pakete mit Workflow-Nodes und deren vollen Zugriff | `lib/workflows/plugins/bundled.integration.test.mjs`, `lib/workflows/plugins/loader.test.mjs`, Browser-Smoke |
| Credentials aus Plugins, `httpRequest`, OAuth2 | erfüllt: Credential-Typen in der Registry, `authenticate`/`oauth2`/`test`; OAuth2 mit Autorisierungs-Code (auch PKCE) und Client Credentials, Refresh bei Ablauf und nach 401, Tokens verschlüsselt und maskiert; Verbinden im Credential-Dialog | `lib/workflows/http/http.test.mjs` (lokaler Server: Body-Formate, alle Typen, Token holen, Refresh, Code-Tausch mit PKCE) |
| HTTP Request | erfüllt (`http.request`): Methoden, Query, Header, JSON/Form/Multipart/Raw/Datei, Antwort als JSON, Text oder Datei, Arrays als Items, alle eingebauten Credential-Typen | Integrationstest mit maskiertem Schlüssel |
| E-Mail | erfüllt: Send Email (SMTP, Anhänge, nodemailer 10.6.0), Email Trigger (IMAP, eigener Client, postal-mime 4.2.1, Cursor UIDVALIDITY + UID, als gelesen markieren, Anhänge) | `workflow-plugins/email/test` gegen Fake-SMTP- und Fake-IMAP-Server |
| GitHub | erfüllt: Issues, Pull Requests, Kommentare, Dateien, Releases, Actions, Suche; Token oder OAuth2-App; GitHub Trigger pollt die Events-API mit ETag (keine öffentliche URL nötig) | `workflow-plugins/github/test` |
| Telegram (D11) | erfüllt: Text (Formatierung, Buttons), Foto/Dokument aus Binärdaten, Bearbeiten, Löschen, Tippen, Button-Antwort, Chat lesen; Telegram Trigger per Long-Polling mit Chat-Filter; der Bot-Token steckt nur in `authenticate()` | `workflow-plugins/telegram/test` |

Nicht gegen echte Dienste geprüft (keine Zugänge in der Umgebung): SMTP/IMAP-Server, GitHub, Telegram und OAuth2-Anbieter laufen in den Tests als Fakes bzw. lokale Server.

### Offene Punkte aus §10/§11

| Bereich | Umgesetzt |
|---|---|
| Daten-Nodes | `$jmespath` in Expressions und Code (jmespath 0.16.0, Apache-2.0); XLSX/ODS lesen und schreiben (geprüft gegen Dateien aus openpyxl und LibreOffice, eigene Dateien in beiden geöffnet); Sort *Code*; Pi Session *Export HTML* (pis Exporter, jetzt mit der Export-Route geteilt); Git mit Token-Credential (über `GIT_CONFIG_*`, nie in der Kommandozeile); `$('Loop Over Items').context` |
| Agent | Anhänge als Dateien in `.pi-web/workflow-inputs` (git-ignoriert, nach dem Lauf entfernt), Bilder auch über 64 KB; Subagent-Kosten zählen während des Laufs, bei Überschreitung werden Lauf und Subagents gestoppt; Code mode `inherit`; `limits.keepSessionAliveMs` |
| Projekt-Workflows | `<projekt>/.pi/workflows/`, Migration 6, Ordnerverwaltung mit Vertrauen, Filter und Ordner-Badge in der Liste, Nodes übernehmen den Projektordner, der Builder arbeitet darin |
| Session-Trigger | Sessions der pi CLI über einen Beobachter der Session-Dateien |
| Engine/Betrieb | Sub-Workflow mit Wait; Form Trigger mit *Respond to Webhook* und Weiterleitung; Insights über das Pruning hinaus (Tages-Rollup, Migration 7) |
| Editor | Pi-Picker (ModelSelector, DirectoryPicker); Override-Marker; Verlassen-Dialog mit drei Optionen; Versionsvergleich beliebiger Versionen; Lauf-Anzeige folgt Umbenennungen auch bei Undo; NDV (virtuelle Tabelle, verstellbare Spalten, Hover-Verknüpfung, JSON-Farben, Dateivorschau); Expression-Editor (Farben, großer Editor, Autocomplete in Edit Fields und Bedingungen); Code-Editor (Vorschläge, Fehlerzeile); Builder-Vorschau (Node schreibgeschützt öffnen mit vorher/nachher, entfernte Kanten); Sidebar (Link zu Executions, gespeicherter Zustand); Skript für den monatlichen Golden-Prompt-Lauf |

### Bewusst so belassen

- Expression- und Code-Editor bleiben Textfelder mit Farbschicht statt CodeMirror (keine neue Editor-Bibliothek im Client-Bundle; native Eingabe, IME und Mobiltastaturen bleiben).
- Projekt-Pakete von Settings › Plugins laden nicht als Workflow-Plugins (die Registry gilt für alle Workflows).
- Insights: p95 und Top-Fehler nur über die behaltenen Executions; der Rollup hat Tagesauflösung.
- Manuell gelöschte Executions gehen nicht in den Rollup (nur das Pruning verdichtet).

### Prüfung

Typecheck und Lint grün. Workflow-Tests (lib/workflows, SDK, Plugins): 194 von 194. E2E gegen den Dev-Server (`e2e/workflows/*`: editor, triggers, flow-data, extras, agents, builder; je 13 Themes × Desktop und Telefon): alle grün. Browser-Smoke der neuen Oberflächen (Projektordner, Picker im NDV, HTTP-Request-NDV, Verlassen-Dialog, Plugin-Liste, OAuth2-Dialog; Ausführung mit virtueller Tabelle, Hover-Verknüpfung und Spaltenbreite, großer Expression-Editor, Code-Vervollständigung, Override-Markierungen mit Agentenprofil, Versionsvergleich): ohne Konsolenfehler. Die Smoke-Läufe fanden drei Fehler, alle behoben: die Farbschicht des Expression-Felds trug dessen Klasse, die Index-Spalte der virtuellen Tabelle verschwand nach dem Ziehen einer Spalte, und der Modell-Picker blieb leer, wenn der Ordner des Agenten außerhalb der erlaubten Wurzeln liegt (jetzt globale Liste; die Prüfung meldet den Ordner).

Nicht hier prüfbar: echte Modelle (`e2e/workflows/builder-golden-live.mjs`), echte externe Dienste (Telegram, GitHub, IMAP/SMTP, OAuth2-Anbieter), WebKit, Docker-Image, 24-h-Dauerlauf.

Nicht geprüft: echte Modelle für den Golden-Prompt-Lauf, echte externe Dienste, WebKit, Docker, 24-Stunden-Soak.

