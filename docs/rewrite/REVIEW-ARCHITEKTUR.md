# Architektur-Review von `pi2web/`: Controller, Service, Model, View

Stand 2026-12-05, nach T11.1a. Auftrag des Nutzers: ein ausführliches Code-Review mit dem Ziel,
strikt nach dem MVC-Service-Muster zu arbeiten. Die Trennung der Zuständigkeiten soll sinnvoll und
nachvollziehbar sein; Lesbarkeit hat Vorrang.

## Ergebnis in Kürze

- Der **Server ist durchgehend geschichtet.** Alle elf Module haben dieselbe Ordnerstruktur
  (`controllers/`, `services/`, `models/`, `views/`). HTTP gibt es nur in Controllern, Fachlogik nur
  in Services, und kein Modul importiert ein anderes.
- Eine **automatische Prüfung** hält diesen Stand. Sie läuft in `npm test` und kennt sechs Regeln.
  Der Altbestand ist von 189 Dateien mit 360 Verstößen auf 32 Dateien gesunken. Übrig sind nur die
  140 direkten `fetch`-Aufrufe der Web-UI.
- Die **Web-UI** ist der offene Teil: `fetch` in den Komponenten, sieben Dateien über 2 000 Zeilen,
  ein flaches `lib/`. Der Plan steht als T11.1d in [TASKS.md](TASKS.md).

## Zielbild

Festgelegt in `pi2web/docs/architecture.md`. Jede Datei gehört zu genau einer Schicht, und ihr
Ordner sagt, zu welcher. Eine Schicht ruft nur die Schichten unter ihr.

| Schicht | Tut | Tut nie |
| --- | --- | --- |
| Controller | liest die Anfrage (Zod), ruft Services, formt die Antwort | Dateien, Prozesse, pi, Fachregeln |
| Service | ein Anwendungsfall oder eine Fachregel | HTTP: kein Hono, kein Status, kein `fail()` |
| Model | Typen, Schemas, Stores (eine Datei oder Tabelle), reine Formate | Services oder Controller rufen |
| View | was der Nutzer sieht: React, HTML einer Route | Daten laden, Fachregeln |

```
Server:   Controller ──► Service ──► Model        Controller ──► View (HTML)
Web-App:  View ──► Controller (Hook) ──► Service (lib/api) ──► /api
```

### Fehler ohne HTTP im Service

Ein Service kennt keine Statuscodes. Er wirft `ServiceError(kind, message, details)` aus
`@pi2web/server`, und der zentrale Fehlerhandler macht daraus Status und Antwort `{ ...details,
error }`. Es gibt zwölf Arten:

| Art | Status |
| --- | --- |
| `invalid` | 400 |
| `forbidden` | 403 |
| `not_found` | 404 |
| `conflict` | 409 |
| `too_large` | 413 |
| `unsupported` | 415 |
| `unprocessable` | 422 |
| `too_many` | 429 |
| `failed` | 500 |
| `upstream` | 502 |
| `unavailable` | 503 |
| `timeout` | 504 |

Fehler aus den Paketen, die der Nutzer sehen soll (`FileError`), erben von `ClientError` und tragen
ihren Status selbst.

Zwei Bereiche behalten bewusst einen eigenen Fehlertyp, weil ihre Oberfläche einen Code übersetzt
und keine Meldung:

- MCP-Einstellungen: `Refusal` mit `reason`. Darunter ist auch 410 für ein abgelaufenes Rückgängig.
- Workflows: `ApiError` mit `code`, nach der n8n-artigen API aus 08-api.md.

Beide Typen tragen keinen HTTP-Status mehr im Service. Den Status setzt ihr Controller.

### Automatische Prüfung

`pi2web/tools/architecture.ts` läuft über `tools/architecture.test.ts` in `npm test` und prüft:

| Regel | Prüft |
| --- | --- |
| `module-layout` | Jede Datei eines Moduls liegt in einem Schicht-Ordner. Ausgenommen sind `index.ts`, Tests und `test-support.ts`. |
| `http-outside-controller` | `hono` und die HTTP-Helfer kommen nur in `controllers/` vor. |
| `controller-io` | Kein `node:fs` und kein `child_process` im Controller. Reine Typ-Importe sind erlaubt. |
| `upward-import` | Models importieren keine Services oder Controller, Services keine Controller. |
| `cross-module` | Ein Modul importiert kein anderes Modul. |
| `web-fetch` | `fetch` und `EventSource` stehen in der Web-App nur in `lib/api/` (und im Service des Workflow-Editors). |

Der Altbestand steht in `tools/architecture-baseline.json` und darf nur schrumpfen. Neuer Code muss
die Regeln von Anfang an einhalten.

## Messung vorher und nachher

| | Vorher (T11.1b) | Nachher |
| --- | --- | --- |
| Dateien mit Verstoß | 189 | 32 (alle Web) |
| `module-layout` | 152 | 0 |
| `http-outside-controller` | 63 | 0 |
| `cross-module` | 5 | 0 |
| `web-fetch` | 140 | 140 |

### Schichten je Modul nachher

Dateien und Zeilen ohne Tests. Ein „–“ heißt: Das Modul braucht diese Schicht nicht.

| Modul | Controller | Services | Models | Views |
| --- | --- | --- | --- | --- |
| chat | 4 / 173 | 18 / 2 218 | 1 / 93 | 1 / 66 |
| files | 6 / 296 | 7 / 409 | 1 / 39 | 1 / 56 |
| git | 1 / 60 | 1 / 94 | 1 / 9 | – |
| notify | 1 / 19 | 3 / 266 | 3 / 255 | 1 / 18 |
| permissions | 1 / 14 | 2 / 128 | 1 / 4 | – |
| remote | 5 / 234 | 14 / 2 180 | 3 / 211 | – |
| sandbox | 1 / 14 | 1 / 57 | 2 / 133 | – |
| sessions | 7 / 236 | 14 / 1 351 | 4 / 381 | – |
| settings | 9 / 507 | 45 / 6 301 | 5 / 366 | – |
| subagents | 1 / 38 | 8 / 1 257 | 1 / 34 | – |
| workflows | 11 / 813 | 20 / 2 289 | 1 / 178 | 1 / 22 |

Die Controller sind zusammen 2 404 Zeilen lang, die Services 16 664. Der größte Controller ist
`workflows/controllers/workflow-routes.ts` mit 176 Zeilen; er hat 14 Routen und jede ruft eine
Service-Methode. Vor dem Umbau hatten mehrere Routendateien 250 bis 360 Zeilen mit Prozessstart,
Dateizugriff und Fachregeln darin.

## Befunde und was geändert wurde

Ein Commit je Modul, jeweils `T11.1c: …`.

| # | Befund | Änderung |
| --- | --- | --- |
| 1 | Keine erkennbare Schichtung: Routen, Logik und Typen lagen flach nebeneinander, z. B. 60 Dateien in `modules/settings/src/`. | Schicht-Ordner in allen elf Modulen; Tests liegen neben der getesteten Datei, der Modultest neben `index.ts`. |
| 2 | Routendateien waren zugleich Controller und Service. Beispiele: `chat` Agent-Routen mit 361 Zeilen, `remote/index.ts` mit 350, `mcp/routes.ts` mit 255. | Die Logik steht in benannten Service-Klassen, die Controller lesen nur Anfrage und Antwort. Die Services sind unten aufgelistet. |
| 3 | Services setzten HTTP-Status: `fail(409, …)`, `HTTPException`, `MaintenanceError`/`LoginError` mit Status, `ApiError` mit Statusüberschreibung. | `ServiceError` mit Art; bei Workflows und MCP Codes ohne Status (siehe oben). Neue Arten nach Bedarf: `unsupported`, `failed`, `upstream`, `unprocessable`, `too_many`, `timeout`. |
| 4 | Modulgrenze verletzt: `subagents` importierte fünfmal aus `settings`. | `subagent-settings` liegt in `@pi2web/pi-config`, `checkedCwd` in `@pi2web/files`, und den Ordner-Scope baut `subagents` selbst. |
| 5 | Doppelte Logik: `settings` (`ProjectTrust`) und `workflows` (`ProjectFolders`) suchten beide selbst die Sessions eines Ordners, die ein Vertrauen neu startet. | `sessionsWithin()` in `@pi2web/server`, mit Test für Unterordner, Links und gleichnamige Nachbarordner. |
| 6 | Folgefehler, beim Umbau gefunden: `workflows/session-actions` erkannte Ablehnungen des Sessions-Moduls nur als `HTTPException`. Seit dessen Umbau kamen sie als `ServiceError` und erreichten den Pi-Session-Knoten als interner Fehler. | `ServiceError` und `ClientError` werden mit ihrer Meldung weitergegeben; der Test ist angepasst. |
| 7 | Uneinheitliche Fehlertypen der Pakete. | `ClientError` (`@pi2web/shared`) als Basis für `FileError`; der zentrale Handler beantwortet ihn. |
| 8 | Namenskonflikt: `chat/services/models.ts` (LLM-Modelle) neben der Schicht `models/`. | Umbenannt in `model-list.ts`. |
| 9 | Pfade, die an der Ordnertiefe hingen: `new URL("../…", import.meta.url)` für `workflow-plugins/` und `package.json`. | Nach dem Verschieben korrigiert; die Tests von Plugin-Erkennung und Update-Prüfung decken sie ab. |

### Neue Services

| Modul | Services |
| --- | --- |
| git | `GitService` |
| permissions | `PermissionSettingsService`, `PermissionGate` |
| sandbox | `SandboxService` |
| files | `FileReadService`, `FileWriteService`, `FileIndexService`, `FolderService`, `FileManagerService`; DOCX-Vorschau als Service plus View |
| notify | `PushNotifier`, Endpunktprüfung (`push-endpoints`), Abschluss-Push (`completion-push`) |
| chat | `ChatService`, Modellwahl (`model-list`), Bash-Ausgabe |
| sessions | `SessionListService`, `SessionDetailService`, `SessionExportService`, `SessionForkService`, `SessionManageService`, Auto-Titel |
| subagents | `ProfileService` |
| remote | `RemoteService`, `RemoteWorkspace` |
| workflows | `WorkflowActions`, `ExecutionActions`, `CredentialActions`, `EditorSupport`, `BuilderSessions`, `WorkflowAdmin`, `ProjectFolders`, `Evaluations`, `OAuth2SignIn` |
| settings | `GeneralSettings`, `ModelSettingsService`, `ModelsConfigService`, `SkillsService`, `PluginsService`, `ProjectTrust`, `ProviderAccounts`, `McpSettings`, `McpConnections` |

## Nachweis

- Typecheck, Lint und Zeilenbudget sind nach jedem Commit grün.
- Architekturprüfung grün; die Baseline wurde nach jedem Modul gesenkt.
- `npm test`: 1 239 Tests, 0 Fehler. 136 Tests sind übersprungen, weil hier weder `pi` noch `bwrap`
  installiert ist; das war vorher genauso.
- Die Routentests prüfen weiter dieselben Antworten, Status und Texte. Angepasst wurden nur
  Importpfade, interne Typen (`MaintenanceError` → `ServiceError`) und der Test zu Befund 6.
- `npm run test:slow` lief hier nicht, weil `pi` fehlt.

## Offen

### Web-UI (T11.1d, Plan in TASKS.md)

| Befund | Zahl |
| --- | --- |
| Direkte `fetch`-Aufrufe in Komponenten und Hooks, nicht in `lib/api/` | 140 in 41 Dateien; die meisten in `useAgentSession.ts` (17), `SessionSidebar.tsx` (13), `ModelsConfig.tsx` (11), `FileViewer.tsx` (9) |
| Dateien über 2 000 Zeilen: mehrere Zuständigkeiten in einer Datei | 7: `ChatInput.tsx` 3 708, `useAgentSession.ts` 3 635, `SessionSidebar.tsx` 3 609, `AppShell.tsx` 3 042, `ModelsConfig.tsx` 2 730, `MessageView.tsx` 2 447, `FileViewer.tsx` 2 352 |
| Flaches `lib/` | 152 Dateien ohne Tests; nur `i18n/` und `workflows/` sind Unterordner |

Diese Dateien stammen aus Pi Web und sind durch 1 956 Browser-Tests abgesichert. Die Schritte 1 und
2 (`lib/api/` anlegen, Aufrufe umziehen) sind mechanisch. Das Aufteilen der großen Dateien
(Schritt 3) ist der größte Brocken.

### Kleinere Punkte

- `modules/chat/src/views/dev-page.ts` ist laut Kommentar „Throwaway: the copied UI replaces it in
  Phase 2“. Die Seite ist nur mit `P2W_DEV=1` erreichbar. Zu entscheiden: entfernen oder als
  Diagnose-Seite behalten und den Kommentar anpassen.
- 20 Dateien in `packages/workflows`, `packages/workflow-sdk` und `packages/shared` (`mcp-import-*`, `mcp-secrets`) stehen über dem
  Zeilenbudget in `tools/loc-baseline.json`. Die größten sind `engine/runner.ts` (1 064) und
  `mcp-import-core.ts` (1 226). Sie sind Pakete und keine Module, also fachlich geschlossen, aber
  zu lang zum Lesen. Ein Kandidat für T11.3 („Zeilenbudget pro Modul“).
- Die großen Services in `settings` (`enabled-models.ts` 363, `auth/usage-normalize.ts` 370) und
  `chat` (`session-adapter.ts` 400, `chat-service.ts` 395) liegen knapp unter dem Budget. Wächst
  einer davon, sollte er geteilt werden statt das Budget zu erhöhen.

## Zur Entscheidung

1. Kommt T11.1d (Web-UI) vor T11.2 (Paketierung), oder nach der Umstellung T11.4? Empfehlung:
   Schritte 1 und 2 jetzt, denn sie sind risikoarm und leeren die Baseline. Schritt 3 danach, Datei
   für Datei.
2. `dev-page`: entfernen oder behalten?
