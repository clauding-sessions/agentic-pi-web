# 13 · Tests und Abnahme

## 1. Teststufen

| Stufe | Werkzeug | Ort | Läuft |
|---|---|---|---|
| Unit | `node --test` (`*.test.mjs`), wie im Repo | neben dem Code in `lib/workflows/**`, `components/workflows/**` | jeder Commit (`npm test`) |
| Integration | `*.integration.test.mjs` mit echtem Pi-SDK und Fake-Provider (Muster der vorhandenen `rpc-manager-*.integration.test.mjs`) | `lib/workflows/**` | jeder Commit |
| E2E | Playwright über `e2e/run.mjs` | `e2e/workflows/*.mjs` | jeder PR |
| Resilienz | Skripte, die Pi Web als Kindprozess starten und beenden | `e2e/workflows/resilience/*.mjs` | nightly |
| Soak | 24-h-Lauf | `e2e/workflows/soak.mjs` | nightly bzw. vor Releases |
| Builder-Golden | Fake-Provider mit Aufzeichnungen; monatlich echte Modelle | `lib/workflows/builder/__fixtures__/golden` | jeder Commit / monatlich |

Vor jedem Commit zusätzlich `node_modules/.bin/tsc --noEmit` und `npm run lint` (AGENTS.md). **Nie `next build` während der Entwicklung.**

## 2. Pflichttests nach Bereich

**Engine (02)**
- Ausführungsreihenfolge: lineare Kette, IF mit beiden Zweigen, Zweig-Reihenfolge nach Canvas-Position, Merge mit fehlendem Eingang (jeder Modus), Schleife über Loop Over Items mit Rückführung, `runIndex`-Zählung, `loop_limit_exceeded`.
- Leere Ausgaben, `alwaysOutputData`, `executeOnce`, deaktivierte Nodes.
- Paired Items: 1:1-Automatik, Aggregation, fehlendes Pairing mit `paired_item_unavailable`.
- Fehler: alle drei `onError`-Modi, Retry mit Backoff, nicht wiederholbare Fehler, Error-Workflow (ausgelöst, nicht bei manual, keine Kaskade).
- Abbruch: Stop, Timeout, Budget, Node ignoriert Abort (Aufgabe nach 10 s).
- Concurrency: globales und Workflow-Limit, manuelle Läufe außerhalb, Queue-Reihenfolge, `queue_full`.
- Persistenz: Progress-Schreiben gedrosselt, `saveData*`-Varianten, Maskierung.
- Partielle Ausführung: saubere und schmutzige Vorfahren, Pin-Data, Ziel-Node stoppt.

**Expressions (03)**: Typerhalt, Interpolation, alle Kontextvariablen, Methoden-Erweiterungen (Tabellen-Tests), `$env`-Allow-List, Timeout, Sandbox-Ausbruchsversuche (`this.constructor.constructor`, `__proto__`, `Function`, `import()`, `process`) schlagen fehl, Umbenennen eines Nodes passt Referenzen an.

**Code-Node (04)**: beide Modi in beiden Sprachen, Rückgabeformate, Konsole, Timeout, Speicherlimit, Worker-Ersatz nach Absturz, `python_unavailable`.

**Pi Agent (06)** (Integration, Fake-Provider):
- Lauf mit Profil: Modell, Thinking, Tools, Skills, MCP-Server-Auswahl kommen in der Session an (über `get_state` und die aktiven Tools geprüft).
- **Wiederöffnen**: Die Workflow-Session nach Idle-Ende im Chat öffnen → dieselben Tools, Skills und MCP-Server (Snapshot wirkt).
- Overrides schlagen Profil; „Auf Profil zurücksetzen“.
- Subagents: erlaubtes und nicht erlaubtes Profil, Modell-Override hat Vorrang vor dem Modell im Tool-Aufruf, `subagents_disabled`, Kosten der Subagents im Budget, `waitForSubagents` wartet auf Hintergrund-Subagent und den folgenden Eltern-Turn.
- Limits: `maxTurns`, `timeoutMs`, `maxCostUsd`, `maxTokens` brechen sauber ab.
- Dialoge: `cancel`, `fail`, geöffneter Browser-Stream verlängert die Frist.
- Session-Modi: `persistent` (Fortsetzung, Serialisierung gleicher Schlüssel, neue Session bei Konfigurationsänderung), `forkTemplate`.
- Structured Output: gültig, Korrekturschleife, `output_parse_failed`.
- Fallback-Modell bei Provider-Fehler.
- Worktree: Anlegen, Cleanup-Policies, Patch-Sicherung.
- Sidebar: Workflow-Sessions erscheinen in der Gruppe, nicht als Zeilen.

**Trigger (07)**: Cron und Intervalle in mehreren Zeitzonen, DST (fehlende und doppelte Stunde), verpasste Läufe in allen drei Policies, Timer > 24 h, Webhook-Routing (statisch vor dynamisch, Konflikte), alle Auth-Arten inklusive HMAC GitHub/Stripe, Prüfreihenfolge, Antwort-Modi, Dedupe, Test-Webhook-Ablauf, File-Trigger-Debounce, Git-Trigger-Cursor, Session-Trigger ohne Schleife, Lock und Passivmodus mit zwei Prozessen.

**API (08)**: Jede Route mit Erfolgs- und Fehlerfällen; `version_conflict`; keine Secret-Werte in Antworten (Snapshot-Test über alle Credential-Routen).

**Sicherheit (12)**: Matcher-Test für alle Seiten, `/webhook` ohne Login erreichbar und ohne Auth nur mit Warnung, Health ohne Login nur `{ status }`, Maskierung in Run-Daten und Logs, Pfade außerhalb der Allow-List, nicht vertraute Projekte, `unsafe_exposed_instance`.

**UI (09)**: Komponententests wie die vorhandenen `components/*.test.mjs` für Store, Undo/Redo, Clipboard-Einfügen mit Umbenennung, Formular-Generierung aus `properties` (`displayOptions`), Expression-Autocomplete-Quellen.

**Plugins (11)**: Beispiel-Plugin-Fixture lädt; Namespace-Kollision, falsche `apiVersion`, Modul wirft beim Laden, fehlender Typ wird Platzhalter, Reload reaktiviert Trigger.

**Safari 16.2**: Prüfung der gebauten Client-Chunks des Workflow-Bereichs auf RegExp-Lookbehind und nicht transpilierte `static {}`-Blöcke; WebKit-Smoke-Test in E2E.

## 3. Resilienz- und Soak-Tests

| Szenario | Erwartung |
|---|---|
| `kill -9` während ein Agent-Node läuft | Nach Neustart: Execution `crashed`, Benachrichtigung; bei `autoResumeCrashed` neue Retry-Execution ab dem Agent-Node |
| SIGTERM während zwei Executions laufen | Beide enden innerhalb der Grace-Zeit oder werden `canceled` mit Stack; Prozess beendet sich |
| Neustart mit wartender Execution (Wait 5 min) | Wird nach Ablauf fortgesetzt |
| Pi Web 2 h aus, Cron jede 15 min | `runOnce`: genau ein Nachhollauf mit `customData.missed = 8` |
| Zwei Pi-Web-Prozesse, ein Agent-Verzeichnis | Nur einer feuert; der andere ist passiv; Übernahme nach Ende des ersten binnen 30 s |
| 1 000 Webhook-Aufrufe in 10 s | Rate-Limit greift, keine verlorenen Executions unterhalb des Limits, Queue bleibt in Grenzen |
| 10 000 Executions, Pruning | DB-Größe nach Pruning und Vacuum stabil, Binärverzeichnisse entfernt |
| Soak 24 h: 20 Workflows, Cron jede Minute, je ein Agent-Node (Fake-Provider) und ein Code-Node | RSS-Wachstum < 10 %, keine wachsende Zahl offener FDs, Timer oder Wrapper (Debug-Snapshot), keine verlorenen Läufe |

## 4. Abnahmekriterien je Phase

**P0 Fundament**
- A0.1 Ein Workflow `Manual Trigger → Edit Fields → Pi Agent → If → Edit Fields` lässt sich per API anlegen und ausführen; die Execution ist mit Run-Daten abrufbar.
- A0.2 Der Agent-Lauf ist als Pi-Session sichtbar, im Chat öffenbar, und behält beim Wiederöffnen seine Konfiguration.
- A0.3 Alle Kern-Nodes sind über die Registry mit dem `NodeType`-Vertrag registriert.
- A0.4 Unit- und Integrationstests der Engine grün; Typecheck und Lint grün.

**P1 Editor**
- A1.1 Workflow aus A0.1 vollständig im UI bauen: Node Creator, Verbinden, NDV, Execute, Output in Table/JSON/Schema.
- A1.2 Undo/Redo, Copy/Paste, Umbenennen mit Referenzanpassung, Tidy up, Tastenkürzel aus 09 §3.4.
- A1.3 Executions-Liste und Detail mit schreibgeschütztem Canvas, live aktualisiert.
- A1.4 Alle 13 Themes und Mobil-Ansicht (Liste, Executions) per E2E-Screenshot geprüft.

**P2 Trigger und Betrieb**
- A2.1 Schedule-Workflow läuft im Docker-Container über einen Neustart hinweg korrekt weiter, verpasste Läufe nach `runOnce`.
- A2.2 Webhook mit HMAC über Reverse Proxy ausgelöst; Antwort-Modi funktionieren.
- A2.3 Error-Workflow, Execute Workflow, Session-, File- und Git-Trigger funktionieren.
- A2.4 Credentials verschlüsselt, nie im Klartext in API oder Run-Daten.
- A2.5 `/workflows` ist hinter dem Passwort, `/webhook` nicht.

**P3a Agent-Vollausbau**
- A3.1 **Kern-Use-Case**: Ein Agent-Profil aus Settings › Agents wird im Node Creator gewählt, per Cron ausgelöst, mit eigenem Prompt, Modell, zwei Subagents mit **unterschiedlichen Modellen**, ausgewählten Skills und MCP-Servern. Alle Werte sind in den Sessions nachweisbar.
- A3.2 Budgets, Limits, Structured Output, Session-Modi, Worktree, Fallback-Modell gemäß Tests.
- A3.3 Transkript-Tab zeigt den Lauf live; Steer und Stop wirken.

**P3b Build with pi**
- A3b.1 Golden-Prompts 1–3 (10 §6) erzeugen gültige Vorschläge mit den erwarteten Nodes (Fake-Provider).
- A3b.2 Vorschau mit Übernehmen/Verwerfen/Einzeln prüfen; Übernahme ist ein Undo-Schritt; Konflikt bei geänderter Version.
- A3b.3 Dry-Run-Testlauf kostet nichts; echter Lauf nur nach Bestätigung.
- **MVP-Abnahme** = A0–A3b vollständig, Resilienz-Szenarien 1–5 grün, Security-Review ohne offene kritische Punkte.

**P4 Flow und Daten**
- A4.1 Alle Nodes aus 05 (P4) mit Tests; Code-Node in JS und Python.
- A4.2 Pin-Data, Execute step, Debug in editor, Retry von Executions.

**P5 Härtung**
- A5.1 Alle Resilienz- und Soak-Tests grün.
- A5.2 Versionen mit Diff, Audit-Log, Backup und Wiederherstellung geprüft, deutsche Übersetzung vollständig.
- A5.3 `apiVersion 1` der Plugin-Schnittstelle eingefroren, Beispiel-Plugin und SDK-Harness grün.

**P6, P7**: Abnahme wird bei Beauftragung festgelegt.
