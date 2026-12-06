# Plan: Pi2Web als Ablöse-Plattform für bestehende Workflow-Programme (n8n, UiPath)

Status: **Entwurf** (2026-12-06) · Branch `claude/pi2web-workflow-integration-gen1bw` · Vorschlag für Phase 13

Baut auf: [agentic-workflows.md](agentic-workflows.md) (D3, D5), [docs/rewrite/PLAN.md](../rewrite/PLAN.md) §7 (Remote-Runner), Spezifikation [11-plugins](../specs/workflows/11-plugins.md).

---

## 1. Kurzantworten

**Ist n8n schon drin?** Ja, als **Import und Export**, aber nicht als vollständige n8n-Ablösung.

- `pi2web/packages/workflows/src/import/n8n.ts` liest n8n-Exporte oder kopiertes JSON. Eine Mapping-Tabelle übersetzt 35 `n8n-nodes-base.*`-Typen (Trigger, If/Switch/Merge, Set, Code JS/Python, Loop, Wait, Datei-, Daten- und Transform-Nodes, Execute Workflow, Respond to Webhook …) und 4 LangChain-Typen (AI Agent → `pi.agent`, Output Parser, Memory, Workflow Tool; Chat-Modelle → `pi.model`). Connections, Positionen, Pin-Daten, Retry/onError und Settings bleiben erhalten.
- Export zurück nach n8n: `GET /api/workflows/:id/export?format=n8n`.
- **Lücken:** (1) Die etwa 400 Integrations-Nodes von n8n (Slack, Google Sheets, Postgres, Salesforce …) haben kein Gegenstück. Es gibt nur die Plugins `http`, `email`, `github` und `telegram`. Unbekannte Nodes bleiben als `unknown_node_type` stehen und blockieren die Aktivierung. (2) Credentials werden verworfen (die Warnung sagt es). (3) Die Error-Workflow-Referenz wird nicht übernommen.

**Kann Pi2Web UiPath-Studio-Workflows nutzen?** Ja, auf drei Ebenen, die aufeinander aufbauen:

| Ebene | Was passiert | Ergebnis |
|---|---|---|
| **A. Orchestrieren** | Pi2Web steuert bestehende UiPath-Prozesse über die Orchestrator-API (Job starten, Queues, Assets) und reagiert auf Orchestrator-Webhooks | UiPath läuft unverändert weiter, Pi2Web wird der Dirigent |
| **B. Übersetzen** | Ein Importer liest UiPath-Projekte (`project.json` + `.xaml`) und baut daraus Pi2Web-Workflows | Logik, Daten- und Dateischritte laufen in Pi2Web, UI-Automation bleibt vorerst in UiPath |
| **C. Agentisch ablösen** | pi übersetzt den Rest (Ausdrücke, UI-Schritte) mit Belegen aus echten Läufen und prüft die Gleichwertigkeit im Schattenbetrieb | Prozess für Prozess wird UiPath abgeschaltet |

Eine UiPath-Studio-Datei **direkt ausführen** kann Pi2Web nicht und soll es nicht können. XAML ist Windows Workflow Foundation mit .NET-Aktivitäten und VB.NET/C#-Ausdrücken. Das bräuchte die UiPath-Laufzeit auf Windows, und Pi2Web läuft entschieden nur auf Linux und macOS (PLAN §7.1).

---

## 2. Die Innovation: Was Pi2Web anders macht als n8n, UiPath, Power Automate

Ablösen gelingt nur, wenn das Neue in den Punkten besser ist, die beim Alten wehtun. Bei RPA sind das brüchige Selektoren, teure Roboter-Lizenzen, Black-Box-Läufe und Migrationen, die Jahre dauern. Pi2Web hat dafür schon die meisten Bausteine:

1. **Absicht statt Selektor.** Ein klassischer RPA-Schritt sagt „klicke auf Element X“. Ein Pi-Agent-Node sagt „lege die Rechnung im ERP an“ und findet den Weg selbst (Browser/MCP-Tools, API). Bricht die UI, bricht nicht der Workflow. Neu ist das Zusammenspiel: deterministische Nodes, wo es geht, ein Agent nur dort, wo Urteil gefragt ist, und beides im selben Graphen mit Run-Daten pro Item.
2. **Migration als Agentenaufgabe.** Statt Berater-Projekten übersetzt pi den Altbestand. Er macht Vorschläge mit Diff (Build with pi, Proposals mit Teilannahme) und belegt die Gleichwertigkeit mit Evaluations gegen echte Ein- und Ausgaben des Altsystems (§5).
3. **Hybrid statt Big Bang (Strangler-Pattern).** Ein importierter Workflow darf Schritte enthalten, die weiter in UiPath laufen (Node „UiPath: Start Job“). Man löst Schritt für Schritt ab und schaltet erst am Ende den Roboter ab.
4. **Prüfbar und eigen.** Workflows sind JSON-Dateien, auch im Projekt unter `.pi/workflows/` und damit in Git mit Review. Läufe sind Pi-Sessions, die man in der Sidebar nachlesen kann. Credentials sind AES-GCM-verschlüsselt, Tool-Freigaben und die OS-Sandbox gelten auch für Agent-Nodes. Es gibt keine Roboter-Lizenz pro Maschine und keine Cloud-Pflicht.
5. **Verteilt ohne Orchestrator-Lizenz.** Der Remote-Runner (T12) delegiert Agent-Aufgaben an andere PCs per mTLS. Das ist das Gegenstück zu „unattended robots“, nur mit pi statt eines Roboters.

Positionierung in einem Satz: **„Die Workflow-Plattform, die alte Workflows selbst migriert und danach nicht mehr bricht.“**

---

## 3. Ebene A: UiPath orchestrieren (Plugin `uipath`)

Ein gebündeltes Workflow-Plugin `pi2web/workflow-plugins/uipath`, gebaut wie `github` (apiVersion 1, nur `ExecuteContext`/`TriggerContext`, `helpers.httpRequest`, Credential mit `authenticate`/`oauth2`/`test`).

**Credential `uipath.orchestrator`**
- Automation Cloud: External Application mit OAuth2 Client Credentials (Token-Endpunkt `https://cloud.uipath.com/identity_/connect/token`, Scopes wie `OR.Jobs OR.Queues OR.Assets OR.Folders`), Organisation und Tenant.
- Standalone/On-Prem: Basis-URL und External App oder Benutzerschlüssel.
- Ordner pro Node wählbar. Jeder ordnerbezogene Aufruf trägt den Header `X-UIPATH-OrganizationUnitId`.
- `test()`: Token holen, `Folders` lesen.

**Nodes**

| Node | Zweck |
|---|---|
| `uipath.startJob` | Prozess (Release) in einem Ordner starten, Input-Argumente aus dem Item; optional bis zum Ende warten (Polling mit Backoff, Timeout) und Output-Argumente als Item ausgeben. Fehlerhafter Job → Fehler-Output |
| `uipath.job` | Job lesen, stoppen, auflisten (Filter nach Status und Zeit) |
| `uipath.queue` | Queue-Item anlegen (einzeln und als Bulk), Transaktion holen und Status setzen, Items auflisten |
| `uipath.asset` | Asset lesen und schreiben (Text, Zahl, Bool; Credential-Assets nur lesen und maskiert) |
| `uipath.trigger` | Trigger auf Orchestrator-Ereignisse (z. B. Job fertig oder fehlgeschlagen, Queue-Item hinzugefügt). Webhook mit Prüfung von `X-UiPath-Signature` (HMAC-SHA256 über den Rohbody, Base64); dazu **Polling-Fallback**, weil Orchestrator fehlgeschlagene Webhook-Zustellungen nicht wiederholt. Dedupe über das vorhandene Dedupe-Fenster von `trigger_state` |

**Warum zuerst:** Das bringt sofort Nutzen ohne Migration. pi kann damit UiPath-Läufe auswerten, Ausnahmen klassifizieren und Queues befüllen. Und es ist die Voraussetzung für die Hybrid-Workflows aus B.

---

## 4. Ebene B: UiPath-Projekte importieren (`import/uipath/`)

### 4.1 Eingabe
- Ordner, `.zip` oder `.nupkg` (beides ZIP, `fflate` ist schon Abhängigkeit) mit `project.json` (`main`, `dependencies`, `targetFramework` Legacy/Windows/Portable, `expressionLanguage`) und den `.xaml`-Dateien.
- Parser: `fast-xml-parser` (schon Abhängigkeit von `@pi2web/workflows`). Es kommt keine neue Abhängigkeit dazu.
- Eingabe ist unvertraut: Größen- und Dateizahl-Grenzen, kein Entpacken außerhalb eines `mkdtemp`-Ordners, keine Ausführung, Zip-Slip-Prüfung. Das folgt den Regeln aus PLAN §4.

### 4.2 Abbildung

| UiPath | Pi2Web | Treue |
|---|---|---|
| `Sequence` | lineare Kette von Nodes | voll |
| `Flowchart` mit `FlowDecision` / `FlowSwitch` | `core.if` / `core.switch`, Positionen aus dem ViewState | voll |
| `If`, `Switch` | `core.if`, `core.switch` | voll (Ausdruck: siehe 4.3) |
| `ForEach`, `While`, `DoWhile`, `ParallelForEach` | `core.loopOverItems` bzw. Schleife über Rückkante; parallel → Hinweis | weitgehend |
| `Assign`, `MultipleAssign` | `core.set` | voll |
| Variablen, In-/Out-Argumente | Item-Felder; Argumente → Felder von `pi.executeWorkflowTrigger` | voll |
| `InvokeWorkflowFile` | `core.executeWorkflow`. Jede `.xaml` wird ein eigener Workflow, verlinkt per ID | voll |
| `TryCatch`, `Throw`, `Rethrow`, `RetryScope` | `onError: continueErrorOutput`, `core.stopAndError`, `retryOnFail`/`maxTries` | weitgehend |
| `Delay` | `core.wait` | voll |
| `LogMessage`, `Comment`, Annotationen | Notes am Node, `core.stickyNote` | voll |
| `HttpClient` / HTTP Request | `http.request` (Plugin) | voll |
| Excel/Workbook lesen und schreiben, CSV | `core.extractFromFile`/`core.convertToFile` (XLSX, ODS, CSV) | weitgehend |
| Mail senden und lesen (SMTP/IMAP) | `email.send`, IMAP-Trigger (Plugin) | weitgehend; Outlook/Exchange: Lücke |
| Datei- und Ordner-Aktivitäten | `core.readWriteFiles`, Execute Command | weitgehend |
| `InvokeCode`, `InvokeMethod`, Coded Workflows (`.cs`) | `core.code` (JS/Python) mit Übersetzung durch pi, als **„prüfen“** markiert | mit pi |
| Orchestrator-Aktivitäten (Add Queue Item, Get Asset …) | Plugin `uipath.*` aus §3 | voll |
| **UI-Automation** (Use Application/Browser, Click, Type Into, Get Text, Selektoren) | Wahl pro Block: (a) **bleibt in UiPath**: Block wird ein eigener UiPath-Prozess, aufgerufen über `uipath.startJob`; (b) **Web-UI**: `pi.agent` mit Browser-Tools (Playwright-MCP), Absicht aus Aktivitätsnamen und Selektoren abgeleitet; (c) **API statt UI**: pi schlägt einen HTTP-Weg vor, falls die Anwendung eine API hat | mit pi |
| `StateMachine` | ein Workflow pro Zustand plus Steuer-Workflow, oder „prüfen“ | teilweise |
| REFramework (erkannt an Struktur und Dateinamen) | Muster: Queue-Trigger → Transaktion holen → Process (Sub-Workflow) → Status setzen; `Config.xlsx` → `$vars` und Credentials | Vorlage |
| Unbekannte Aktivität | Platzhalter-Node `uipath.unmapped` mit Original-XAML in den Notes; blockiert die Aktivierung wie `unknown_node_type` | – |

### 4.3 Ausdrücke
UiPath-Ausdrücke sind VB.NET oder C#. Die Übersetzung nach `{{ … }}` (JS) läuft zweistufig:
1. **Deterministisch** für eine sichere Teilmenge: Literale, Variablen und Argumente, Operatoren, `String.Format`, `.ToString`, `Now`/`DateTime` → Luxon, `Convert.To*`, `String.IsNullOrEmpty`, Indexzugriff auf DataRow und Dictionary. Grundlage ist ein kleiner Tokenizer, kein .NET.
2. **pi** für den Rest. Der Builder schlägt die Übersetzung als Proposal vor; der Node wird „prüfen“ markiert, bis ein Mensch annimmt.

### 4.4 Ergebnis
- `POST /api/workflows/import` erkennt das Format (`detect()` pro Importer; n8n, Pi2Web und UiPath werden Einträge derselben Registry).
- Ein Projekt ergibt ein **Workflow-Paket**: Haupt-Workflow plus ein Workflow je weiterer `.xaml`. Alle sind inaktiv und tragen `meta.importedFrom: "uipath"`, Quelldatei und Aktivitätspfad.
- **Import-Bericht** im Editor: Abdeckung in Prozent (voll / mit pi / bleibt in UiPath / offen) pro Workflow und pro Aktivität, Sprung zum Node. Das ist die bisherige `warnings`-Liste, strukturiert.

---

## 5. Ebene C: Agentische Ablösung mit Nachweis

1. **Migrations-Skill für Build with pi.** Ein Skill neben dem vorhandenen Builder-Skill. pi bekommt den Import-Bericht, die Original-XAML und die Ziel-Workflows, arbeitet die „prüfen“-Nodes ab und schlägt Ersatz für „bleibt in UiPath“ vor. Jede Änderung ist ein Proposal mit Diff und Teilannahme; es gibt keine stillen Änderungen.
2. **Goldene Daten aus dem Altsystem.** Über das Plugin aus §3 holt Pi2Web abgeschlossene Jobs (Input- und Output-Argumente) und verarbeitete Queue-Items und legt sie als Evaluation-Dataset an (`evaluations`, Migration 5 existiert schon).
3. **Schattenbetrieb.** Ein Workflow-Setting `shadowOf: <uipath process>`: Der Pi2Web-Workflow läuft auf denselben Eingaben mit, aber ohne Seiteneffekte. Schreibende Nodes laufen als Dry Run, das gibt es für den Builder schon. Ein Vergleich gegen den UiPath-Output landet in Insights: Übereinstimmung, Abweichungen und Kosten pro Lauf.
4. **Cutover pro Prozess.** Ab einer Übereinstimmungsschwelle schaltet man um: Pi2Web-Workflow aktiv, UiPath-Trigger aus, `uipath.startJob`-Schritte entfernt. Das ist im Audit-Log nachvollziehbar und per Versionsverlauf umkehrbar.

---

## 6. n8n-Ablösung vervollständigen

| # | Maßnahme | Nutzen |
|---|---|---|
| N1 | **Coverage-Messung**: ein Skript zählt in echten n8n-Exporten (Community-Vorlagen, eigene Bestände), welche Node-Typen vorkommen, und priorisiert die Plugins danach | Plugins nach Bedarf statt nach Gefühl |
| N2 | **Top-Plugins** nach N1, voraussichtlich Slack, Google Sheets/Drive, Postgres/MySQL, Microsoft 365 (Outlook, Excel, Teams), Notion, Airtable, S3, Discord | deckt den Großteil realer Workflows ab |
| N3 | **Unbekannte n8n-Nodes per pi** übersetzen: der Builder schlägt `http.request` mit passender Auth und Mapping vor, statt nur `unknown_node_type` zu melden | jeder Import wird lauffähig |
| N4 | **Credentials-Mapping**: n8n-Credential-Typen → Pi2Web-Typen; der Import legt leere Credentials mit Namen an, statt sie zu verwerfen | weniger Nacharbeit |
| N5 | Error-Workflow, `$vars` und Tags beim Import auflösen, wenn ein ganzes Bündel importiert wird | Bestände statt Einzeldateien |
| N6 | Ausdrucks-Kompatibilitätstest gegen eine Sammlung echter n8n-Ausdrücke (Spec 03) | Vertrauen in den Import |

---

## 7. Andere Altsysteme (gleiche Architektur, später)

Die Importer-Registry aus §4.4 nimmt weitere Formate auf. Kandidaten nach Verbreitung: **Power Automate** (Cloud-Flows als JSON-Export, Desktop-Flows als Robin-Skript), **Zapier/Make** (JSON-Export), **Blue Prism** (`.bprelease`, XML), **Camunda/BPMN 2.0** (XML; Benutzeraufgaben → Form-Node). Jeder Importer liefert dasselbe: inaktive Workflows und einen Import-Bericht.

---

## 8. Phasen und Tasks (Vorschlag Phase 13)

| Task | Inhalt | Abhängig von | Aufwand (PT) |
|---|---|---|---|
| T13.0 | Vorarbeit: UiPath-API gegen eine Test-Tenant prüfen (Community Edition), Beispielprojekte sammeln (Sequence, Flowchart, REFramework, Portable, C#) | – | 2 |
| T13.1 | Plugin `uipath`: Credential, `startJob`, `job`, `queue`, `asset`, Tests mit aufgezeichneten Antworten | T13.0 | 5 |
| T13.2 | `uipath.trigger`: Webhook mit HMAC-Prüfung, Polling-Fallback, Dedupe | T13.1 | 3 |
| T13.3 | Importer-Registry (`detect()`), n8n umziehen, Import-Bericht im Editor | – | 3 |
| T13.4 | UiPath-Parser: ZIP/nupkg/Ordner, `project.json`, XAML → Zwischenmodell, Sicherheitsgrenzen | T13.3 | 4 |
| T13.5 | Abbildung Kontrollfluss, Daten, Dateien, HTTP, Mail, InvokeWorkflowFile, Fehlerbehandlung (§4.2) | T13.4 | 6 |
| T13.6 | Ausdrücke VB/C# → JS, deterministische Teilmenge mit Testtabelle | T13.4 | 4 |
| T13.7 | UI-Automation: „bleibt in UiPath“ und Agent-Variante mit Browser-Tools; REFramework-Vorlage | T13.1, T13.5 | 5 |
| T13.8 | Migrations-Skill für Build with pi (Proposals für „prüfen“-Nodes) | T13.5–7 | 4 |
| T13.9 | Goldene Daten aus Orchestrator → Evaluation-Dataset; Schattenbetrieb und Vergleich in Insights | T13.1, T13.8 | 6 |
| T13.10 | n8n N1–N4 (Coverage-Skript, die ersten drei Plugins, Credentials-Mapping, unbekannte Nodes per pi) | T13.3 | 8 |
| T13.11 | E2E: ein REFramework-Projekt von Import bis Cutover im Schattenbetrieb; Doku (`docs/migration.md`) | alle | 3 |

Summe etwa **53 Personentage**. Reihenfolge nach Wert: **T13.1 → T13.3 → T13.4/5 → T13.10** liefern schon nutzbare Ergebnisse, bevor Ebene C fertig ist.

Regeln wie bisher: alles unter `pi2web/`, neue Dateien höchstens 400 Zeilen, Zod für Schemas, keine neue Abhängigkeit ohne Eintrag in `docs/dependencies.md`, Abweichungen in `ABWEICHUNGEN.md`.

---

## 9. Risiken

| Risiko | Gegenmaßnahme |
|---|---|
| UI-Automation lässt sich nicht 1:1 ersetzen (Desktop-Anwendungen, Citrix, SAP GUI) | Ebene A bleibt dauerhaft eine Option: Diese Schritte laufen weiter in UiPath, Pi2Web orchestriert. Kein Versprechen von 100 % |
| VB.NET/C#-Ausdrücke mit .NET-Bibliotheken | Teilmenge deterministisch, Rest per pi mit Pflicht-Review und Evaluations |
| Agent-Schritte sind nicht deterministisch und kosten Tokens | Agent nur wo nötig; Limits pro Node (vorhanden), Evaluations als Gate vor dem Cutover, Kosten in Insights |
| Orchestrator-Webhooks gehen verloren (keine Wiederholung) | Polling-Fallback mit Dedupe (T13.2) |
| API-Unterschiede zwischen Cloud und Standalone-Versionen | Tests mit aufgezeichneten Antworten je Version, Versionserkennung im Credential-Test |
| Marken und Lizenzen | Nur Interoperabilität mit Projekten und APIs der Nutzer selbst; keine UiPath-Bibliotheken, kein UiPath-Code; Name nur beschreibend („Import aus UiPath Studio“) |

---

## 10. Offene Fragen an den Nutzer

1. **Windows:** Bleibt es bei „kein Windows“ (PLAN §7.1)? Dann laufen UiPath-UI-Schritte dauerhaft über Orchestrator (Ebene A). Ein schlanker Windows-Runner, der `UiRobot` lokal startet, würde Orchestrator ganz ersetzen, widerspricht aber der Entscheidung.
2. **UiPath-Umgebung:** Automation Cloud, Automation Suite oder Standalone Orchestrator, und welche Version? Gibt es eine Test-Tenant?
3. **Pilot:** Welche 2–3 echten UiPath-Prozesse sollen als Pilot dienen (am besten einer mit REFramework, einer mit Excel/Mail, einer mit Web-UI)?
4. **Ausdruckssprache** der Bestände: VB.NET, C# oder gemischt? `targetFramework` Windows/Legacy oder Portable?
5. **n8n-Bestand:** Gibt es eigene n8n-Workflows für die Coverage-Messung (N1), oder nehmen wir öffentliche Vorlagen?
6. **Reihenfolge:** Erst UiPath (Ebene A+B) oder erst die n8n-Plugins (N1–N4)?
