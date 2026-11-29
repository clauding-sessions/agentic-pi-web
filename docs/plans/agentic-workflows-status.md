# Agentic Workflows: Stand der Umsetzung

Stand: 2026-11-29 · Branch `ccr-7e6f3020-nz81wl` (enthält P0 aus `ccr-19f59d2d-j6pb93`, zusammengeführt mit `main` samt Design-Layer) · P1 umgesetzt

Bezug: [Plan](agentic-workflows.md) · [Spezifikation](../specs/workflows/README.md) · [Topic-Note mit Fallstricken](../agents/workflows.md) · [ADR 0008](../adr/0008-agentic-workflows.md)

## 1. Überblick

| Phase | Inhalt | Status |
|---|---|---|
| **P0 Fundament** | Datenmodell, SQLite, Registry, Engine, Expressions, Kern-Nodes, Pi Agent, API | **fertig** |
| **P1 Editor** | `/workflows`, Liste, Canvas, Node Creator, NDV, Executions-Ansicht | **fertig** |
| P2 Trigger & Betrieb | Trigger-Manager, Schedule, Webhook, Credentials, Aktivierung, Workflow-Settings, Expression-Autocomplete, Drag-Mapping, … | **nächste Phase** |
| P3a Agent-Vollausbau | Agent-Profile, Sub-Nodes, Session-Modi, Worktree | offen |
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

## 4. Abweichungen von der Spezifikation und offene Punkte

| Stelle | Abweichung | Wann klären |
|---|---|---|
| `ExecuteContext` (02 §5) | zusätzlich `evaluateExpression()`, `assertCwdAllowed()`, `getInputCount()`, `addHint()` | Spezifikation 02/11 nachziehen (P5, Einfrieren der Plugin-API) |
| `NodeProgressEvent` | neue Art `agent_run`, über die der Service `execution_agent_runs` schreibt | Spezifikation 02 §13 nachziehen |
| `TriggerContext` | vereinfacht (`emit` synchron, kein `getState`/`schedule`) | P2, Trigger-Manager |
| Health | Status `passive` existiert noch nicht (kein Single-Instance-Lock) | P2 |
| Workflow-Index | Abgleich bei `GET /api/workflows` und beim Start, noch kein Datei-Watcher | P2 |
| Projekt-Workflows | nur Scope `global` | P2/P5 |
| Sidebar (Chat) | Workflow-Sessions erscheinen noch als normale Zeilen, nicht gruppiert | P3a |
| Aktiv-Schalter (09 §2.1, §3.1) | fehlt in Liste und Editor, weil es noch keine Aktivierung gibt | P2 (mit `POST /activate`) |
| Credentials-Seite, Workflow-Settings-Dialog (09 §2.3, §8) | nicht gebaut; Settings sind im Datenmodell vorhanden | P2 |
| Expression-Editor (09 §6) | einzeiliges/mehrzeiliges Textfeld ohne Autocomplete, ohne großen Editor und ohne Live-Vorschau; Felder aus INPUT noch nicht ziehbar | P2 (Plan §11: Autocomplete, Drag-Mapping), dazu `POST /expression/preview` |
| CodeMirror 6 | nicht aufgenommen; `json`/`code` sind Textareas mit Monospace und JSON-Prüfung | P2 (Expressions) bzw. P4 (Code-Node) |
| Pi-Picker für Modell und Projektordner | Vorschlagsliste (datalist) aus `GET /api/models` bzw. `node-options`, nicht `ModelSelector`/`DirectoryPicker` | P3a (Agent-Profile) |
| Node Creator *Agents* | nur *Pi Agent*; Profile als Einträge folgen mit den Profilen | P3a |
| Executions-Aktionen | *Retry* und *Debug in editor* fehlen (keine Retry-Route) | P4 (A4.2) |
| NDV | Spalten nicht verstellbar; keine Item-Verknüpfung beim Hover; Binary-Ansicht fehlt (noch keine Binärdaten); JSON ohne Syntaxfarben; Tabelle blättert in 200er-Schritten statt zu virtualisieren; kein Transkript-Tab | P2/P4, Transkript P3a |
| Versionen-Panel (09 §9) | nicht gebaut (API vorhanden) | P5 |
| Verlassen mit ungespeicherten Änderungen | Ja/Nein-Abfrage (`confirm`) statt *Speichern / Verwerfen / Abbrechen* | bei Bedarf |
| Undo nach Umbenennen | der Name kehrt zurück, die Lauf-Anzeige des Editors behält den neuen Namen bis zum nächsten Lauf | klein, bei Bedarf |
| Deutsch (`de`) | noch keine deutsche Sprache; die Workflow-Texte sind vorbereitet für weitere Sprachdateien | P5 |
| WebKit-Smoke-Test | nicht gelaufen (in der Umgebung nur Chromium); statische Prüfung der Abhängigkeiten statt dessen | vor dem Release |

## 5. Bekannte Lücken und Risiken

- **Graceful Shutdown** (`lib/workflows/lifecycle.ts`): Ob Next.js den Prozess die 30 s Gnadenfrist leben lässt, ist ungetestet. Abgestürzte Läufe werden beim nächsten Start korrekt `crashed`. → P5.
- **Produktionsbuild ungeprüft:** `next build` (Webpack) mit `node:sqlite`, der zur Laufzeit gelesenen Luxon-Datei und jetzt auch dem `/workflows`-Chunk wurde nicht gebaut (laut `AGENTS.md` während der Entwicklung verboten). Im Turbopack-Dev-Server funktioniert alles. → vor dem ersten Docker-Release prüfen.
- Noch nicht vorhanden: `$jmespath`, Credentials, Secret-Maskierung in Run-Daten, Pruning, `versionsMaxPerWorkflow`, Error-Workflow, Push-Benachrichtigungen.
- Die Gesamtsuite zeigt weiterhin die vier umgebungsbedingten Fehlschläge, die schon vor P0 bestanden (siehe §7).

## 6. Übergabe an P2 (Trigger & Betrieb)

Umfang laut Plan §11 und Spezifikation [07-triggers.md](../specs/workflows/07-triggers.md): Trigger-Manager mit Single-Instance-Lock und Passivmodus, Schedule (croner, Zeitzonen, verpasste Läufe), Webhook (Test-URL, Auth inkl. HMAC, Antwort-Modi, `/webhook` ohne Passwort), Error Trigger, Execute Workflow und Trigger, Pi-Session-, File- und Git-Trigger, Aktivierung, Workflow-Settings, Credentials (verschlüsselt), Variables (vorhanden), Expression-Autocomplete und Drag-Mapping, Push-Benachrichtigungen. Abnahme: A2.1–A2.5.

Was P2 im UI vorfindet:
- **Aktiv-Schalter:** Platz in Kopfzeile (`components/workflows/editor/WorkflowEditor.tsx`, neben Speichern) und Liste (`components/workflows/WorkflowList.tsx`, `wf-row-side`); `ActivationState` kommt schon mit jedem `GET/PUT /api/workflows/[id]`.
- **Navigation:** `WorkflowsApp.tsx` (`viewFromSlug()` und die `nav`-Liste) um *Credentials* erweitern; Settings-Dialog über das Kopfzeilen-Menü.
- **Trigger-Nodes** erscheinen automatisch im Node Creator (Gruppe `trigger`) und als D-Form auf dem Canvas; Parameterformulare entstehen aus `properties`. Für Webhook-URLs (Test/Produktion) im NDV ist ein `notice`-Feld oder ein eigener Block im NDV-Kopf vorgesehen.
- **Expressions:** Der Ausdrucks-Modus lebt in `ParameterField` (`components/workflows/parameters/ParameterForm.tsx`); Autocomplete-Quellen können aus `schemaOf()` (`lib/workflows/client/data-view.ts`, liefert Pfade wie `address.city`) und den Kontextvariablen gebaut werden. Drag-Mapping: Die Schema-Zeilen im INPUT tragen den Pfad schon als `title`.
- **Live-Läufe** von Triggern erscheinen bereits in den Executions-Ansichten (SSE nach `workflowId` bzw. global).

Vor dem Start lesen: `docs/agents/workflows.md` (Abschnitt Traps, insbesondere Canvas, Ports, Zwischenablage, Kürzel), `docs/agents/files-and-access.md` (für `proxy.ts` und `/webhook`), `docs/agents/client-platform.md` (Push).

## 7. Arbeitsweise und Prüfbefehle

```bash
npm ci                                   # node_modules fehlen in einer frischen Session
node_modules/.bin/tsc --noEmit
npm run lint
node --experimental-strip-types --test "lib/workflows/**/*.test.mjs"
npm run dev                              # Port 30141; nie next build
node e2e/workflows/editor.mjs            # P1-Abnahme gegen den laufenden Dev-Server (Screenshots: test-results/workflows/)
```

`next dev` kann `AGENTS.md` verändern (generierter Block) — vor dem Commit `git status` prüfen.
