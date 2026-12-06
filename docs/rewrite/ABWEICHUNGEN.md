# Abweichungen

Alle Abweichungen des Neuaufbaus (Pi2Web) vom Plan, von der Task-Beschreibung oder vom Verhalten von Pi Web, an einer Stelle. Grundlage: [PLAN.md](PLAN.md), [TASKS.md](TASKS.md).

**Regeln (Vorgabe des Nutzers, 2026-12-04):**
- Jede Task trägt ihre Abweichungen **hier** ein, im selben Commit wie die Task. Die Task in TASKS.md verweist nur noch auf ihren Abschnitt; Entscheidungen mit Sicherheitsbezug stehen zusätzlich in PLAN §8.
- Jede Abweichung hat eine feste Kennung (`T<x.y>/<n>`) und einen Status. Nummern werden nicht neu vergeben, auch wenn ein Eintrag erledigt ist.
- Ganz zum Schluss (vor T11.4) gehen Nutzer und Agent die Liste gemeinsam durch; jede offene Abweichung wird dann bestätigt, geändert oder zurückgenommen.

**Status:**
- **offen**: zur Bestätigung durch den Nutzer.
- **bestätigt (Datum)**: der Nutzer hat zugestimmt.
- **entschieden (Datum)**: der Nutzer hat es so vorgegeben.
- **erledigt (Task)**: durch eine spätere Task aufgehoben; bleibt zur Nachverfolgung stehen.
- **keine Abweichung (Datum)**: bei der Durchsicht als gleiches Verhalten erkannt; zählt wie bestätigt.

Stand der Übernahme: 2026-12-04, aus TASKS.md (T1.6 bis T9.3) und PLAN §5. Bis dahin standen die Abweichungen nur verstreut bei den Tasks.

## Übersicht

| Task | offen | bestätigt / entschieden | erledigt |
| --- | --- | --- | --- |
| T1.6 |  | 1 |  |
| T2.1 |  | 1 |  |
| T3.2 |  | 1 |  |
| T3.3 |  | 1 |  |
| T3.5 |  |  | 1 |
| T4.2 |  | 1 | 1 |
| T4.3 |  |  | 5 |
| T4.4 | 1 |  |  |
| T5.1 |  | 2 |  |
| T5.2 | 1 |  |  |
| T5.3 |  | 1 |  |
| T5.4 | 1 | 2 |  |
| T6.1 | 1 |  | 4 |
| T6.2 |  |  | 5 |
| T6.3 |  |  | 2 |
| T6.4 | 1 |  | 2 |
| T6.5 | 1 |  | 6 |
| T6.6 |  | 1 | 2 |
| T7.2 |  |  | 1 |
| T7.3 | 4 |  | 7 |
| T7.4 | 4 |  | 3 |
| T8.1 | 1 |  | 7 |
| T9.1 | 6 |  | 3 |
| T9.2 | 7 | 1 | 2 |
| T9.3 | 3 |  | 7 |
| T9.4 | 5 | 2 | 2 |
| T9.5 | 6 |  | 5 |
| T9.6 | 6 |  |  |
| T10.1 | 9 | 1 | 2 |
| T10.2 | 4 |  |  |
| T11.1 | 3 | 1 | 3 |
| T12.0 | 5 | 2 |  |
| T12.1 | 5 |  | 2 |
| T12.2 | 9 |  | 1 |
| T12.3 | 8 |  | 3 |
| T12.4 | 12 |  | 1 |
| T12.5 | 10 |  |  |
| T12.6 | 10 |  | 2 |
| T12.7 | 10 |  | 2 |
| T12.8 | 6 |  | 1 |
| T14.1 | 3 |  |  |
| T14.2 | 1 |  |  |
| T14.3 | 2 |  |  |
| T14.4 | 3 | 1 |  |
| T14.5 | 6 |  |  |
| T14.6 | 7 | 1 |  |
| T14.7 | 9 |  |  |
| T14.9 | 4 |  |  |
| T14.10 | 4 |  |  |
| T14.11 | 3 |  |  |
| **Summe** | **181** | **20** | **82** |

---

## Phase 1

### T1.6 Messen und Go/No-Go
- **T1.6/1** · entschieden (2026-12-01) · `ctx.ui.custom()` geht über RPC nicht (pi gibt `undefined` zurück); Pi Web zeigte solche TUI-Komponenten als Text mit Tastatureingabe. Architektur bleibt, die Lücke ist dokumentiert; Vorschlag an pi: `pi2web/docs/proposals/rpc-custom-ui.md` (reicht der Nutzer ein).

## Phase 2

### T2.1 Vite-Gerüst und Übernahme
- **T2.1/1** · bestätigt (2026-12-01, PLAN §3) · Zeilenbudget: Die übernommenen UI-Dateien über 400 Zeilen stehen in `tools/loc-baseline.json` und dürfen nur schrumpfen, statt aufgeteilt zu werden. Neue Dateien: höchstens 400. (Für die Engine-Dateien siehe T9.1/9.)

## Phase 3

### T3.2 Slash-Befehle
- **T3.2/1** · bestätigt (2026-12-01) · Keine Argument-Vervollständigung für Extension-Befehle: pi gibt `getArgumentCompletions` weder über RPC noch über die Extension-API heraus, also auch nicht über die Bridge. Der Server antwortet „keine Vorschläge“; Befehle mit Argumenten funktionieren. Vorschlag an pi: `pi2web/docs/proposals/rpc-argument-completions.md`.

### T3.3 Extension-Dialoge
- **T3.3/1** · bestätigt (2026-12-01, PLAN §8 E7) · Ein Dialog in `session_start` lässt den Start sofort mit Begründung scheitern (pi 1.7 liest stdin erst danach, eine Antwort beendet pi); Dialoge mit `timeout` werden abgewartet. Fehlerbericht: `pi2web/docs/proposals/rpc-session-start-dialogs.md`.

### T3.5 Modelle (über RPC nicht erreichbar)
- **T3.5/1** · erledigt (T14.3) · Eingebaute Provider erschienen mit ihrer ID statt pi's Anzeigenamen (über RPC nicht erreichbar); seit T14.3 kommen die Namen über die Bridge (`auth.providerNames`), siehe T6.1/1. Projekt-`settings.json` und pi's Modell-Ladefehler liest Pi2Web aus den Dateien (nur vertraute Ordner), den System-Prompt über die Bridge (T7.1).

## Phase 4

### T4.2 Sessions umbenennen, Titel
- **T4.2/1** · entschieden (2026-12-01) · Der Menüpunkt „Titel erzeugen“ und `/api/sessions/:id/auto-name` entfallen. Jede neue Session bekommt beim Start einen Titel aus ihrer ersten Nachricht (Einmal-pi `--mode json -p --no-session`, ohne Tools, Skills, Kontextdateien und MCP, Extensions an), mit dem Titel-Modell der Einstellung (`/api/sessions/title-settings`, Standard: Modell der Session). Ein vom Nutzer vergebener Name gilt immer.
- **T4.2/2** · erledigt (T4.3) · Eine Session mit gelöschtem Ordner ließ sich nicht umbenennen (409, pi öffnet sie nicht; Pi Web schrieb den Namen selbst). Weg seit T4.3: erst in einen anderen Ordner forken, dann umbenennen.

### T4.3 Fork und Clone
- **T4.3/1** · erledigt (T14.4) · Fork ab Nachricht und `/clone` während eines Laufs wurden abgelehnt (pi's Fork bricht den Lauf ab). Seit T14.4 kopiert pi's `SessionManager` den Zweig in der Bridge des Kontrollprozesses; der Lauf geht weiter (siehe T14.4/1).
- **T4.3/2** · erledigt (T14.4) · Der Sidebar-Fork kopierte mit `pi --fork` die ganze Datei mit allen Zweigen; seit T14.4 nur den Zweig, auf dem pi steht.
- **T4.3/3** · erledigt (T14.4) · `/clone` ging nur auf dem Zweig, auf dem pi steht; seit T14.4 auf dem Zweig, den die Seite zeigt.
- **T4.3/4** · erledigt (T7.2) · „Edit from here“ und Weiterschreiben eines anderen Zweigs waren bis T7.2 aus.
- **T4.3/5** · erledigt (T7.3) · Side-Chats (`{ side: true }`) antworteten bis T7.3 mit 501.

### T4.4 Export
- **T4.4/1** · offen · Schärfer als die Task: Der Export bekommt zusätzlich `default-src 'none'` (nur Inline-Skripte und -Styles, `data:`/`blob:` für Bilder, Schriften, Medien), `base-uri`/`form-action 'none'`. Entfernte Bilder im Transkript laden im Export nicht.

## Phase 5

### T5.1 Datei-API
- **T5.1/1** · entschieden (2026-12-01) · S7: vereinfachte Freigabeliste. Wurzeln sind die Ordner der Sessions mit ihren Projekten, die Ordner laufender pi-Prozesse und gewählte Ordner.
- **T5.1/2** · entschieden (2026-12-01) · DOCX-Vorschau mit mammoth 1.13.0 (Pi Webs Version); die Vorschau lädt und führt nichts aus.

### T5.2 Git und Worktrees
- **T5.2/1** · offen · Die Änderungsansicht zeigt Änderungen in Submodulen nicht mehr (`--ignore-submodules=all`); ein Filter, den nur das Repo selbst definiert (nicht git-lfs aus der eigenen Konfiguration), wird nicht angewandt.

### T5.3 Terminal
- **T5.3/1** · entschieden (2026-12-01) · Das Terminal entfällt.

### T5.4 Projektwahl, Dateimanager, Projekt-Vertrauen
- **T5.4/1** · offen · `cwd/validate` lehnt relative Pfade ab, statt sie gegen den Serverordner aufzulösen; `~` geht weiter.
- **T5.4/2** · entschieden (2026-12-01) · Pi2Web liest und schreibt pi's `trust.json` selbst (pi's Format und Lock); pi-CLI und Web teilen sich die Entscheidungen.
- **T5.4/3** · entschieden (2026-12-01) · MCP-Liste im Trust-Dialog vorerst einfach aus `.pi/mcp.json` (Namen, Transport, was ein Wert ausführt oder liest); T6.5 ersetzt sie durch die volle Auswertung.

## Phase 6

### T6.1 Modelle, models.json, Katalog
- **T6.1/1** · erledigt (T14.3) · Eingebaute Provider hießen in den Listen mit ihrer ID (pi's Anzeigenamen sind über RPC nicht erreichbar). Seit T14.3 fragt `/api/models` pi's Anzeigenamen über die Bridge des antwortenden Prozesses; ohne Bridge gelten die `name`s aus models.json.
- **T6.1/2** · erledigt (T14.3) · Nach dem Speichern von models.json oder einem Katalog-Refresh sahen offene Sessions die Änderung erst nach `/reload`. Seit T14.3 liest jedes lokale pi sie sofort neu (Bridge `models.reload`, pi's `ModelRegistry.refresh`), auch nach einem Login.
- **T6.1/3** · erledigt (T14.3) · Der Katalog-Refresh holte immer alle Provider (pi's Befehl kennt keinen einzelnen). Seit T14.3 läuft er im Kontrollprozess über die Bridge (`models.fetch`) und holt nur den gewählten Provider.
- **T6.1/4** · erledigt (T14.3) · Der Modelltest meldete keinen HTTP-Status (pi gibt ihn nicht aus). Seit T14.3 lädt der Test-pi eine kleine Extension, die pi's `after_provider_response` mitschreibt; Provider aus Extensions testet er weiterhin nicht (wie Pi Web).
- **T6.1/5** · offen · Discovery folgt keiner Weiterleitung (der Schlüssel ginge mit).

### T6.2 Anmeldung bei Providern
- **T6.2/1** · erledigt (T14.3) · Provider, die weder Modelle hatten noch von einer Extension registriert waren (z. B. ein dynamischer Katalog, der vor dem Login leer ist), fehlten in der Liste. Seit T14.3 nennt pi's `ModelRuntime` alle Provider, die es kennt.
- **T6.2/2** · erledigt (T14.3) · Der Login las pi's Menschentext. Seit T14.3 führt die Bridge pi's eigenen Login über `ModelRuntime` (SDK-Export) aus und schickt jeden Schritt als Ereignis; `login-output.ts` ist entfallen.
- **T6.2/3** · erledigt (T14.3) · llama.cpp ließ sich hier nicht einrichten. Seit T14.3 beantwortet der Server pi's Fragen des llama.cpp-Logins mit Serveradresse und optionalem Schlüssel; pi prüft den Server selbst.
- **T6.2/4** · erledigt (T14.3) · Der Gerätecode kam ohne Intervall und Ablaufzeit (pi druckt sie nicht); pi's Ereignis trägt beides.
- **T6.2/5** · erledigt (T14.3) · Brauchte `script` auf dem Server; der Login läuft ohne Terminal.

### T6.3 Skills
- **T6.3/1** · erledigt (T14.5) · `diagnostics` blieb leer (RPC meldet pi's Ladefehler von Skills nicht). Seit T14.5 lädt die Bridge die Skills mit pi's `loadSkills()` über die Pfade aus pi's Resolver, Paket-Skills eingeschlossen; Ladefehler und nicht installierte Pakete stehen in `diagnostics`.
- **T6.3/2** · erledigt (T14.5) · Kein Fallback auf `npx skills find` und kein git-Fallback bei einem GitHub-Rate-Limit. Seit T14.5 sucht der Server über die gepinnte CLI, wenn skills.sh nicht antwortet, und holt bei 401/403/429 den Tree-Hash über das gehärtete git (PLAN §8 E58).

### T6.4 Plugins (Pakete)
- **T6.4/1** · erledigt (T14.5) · Die Zählung folgt pi's Paketformat, ist aber nicht pi's Resolver: Globs über Node (`path.matchesGlob`, `fs.globSync`) statt minimatch, `.gitignore`/`.ignore` in Paketordnern unbeachtet, höchstens 20 000 Verzeichniseinträge je Paket. Nur die Anzeige konnte in Randfällen abweichen. Seit T14.5 kommen Pakete, Zählung und Ressourcen aus pi's `DefaultPackageManager.resolve()` in der Bridge.
- **T6.4/2** · offen · Aktualisieren eines Pakets nach Quelle aktualisiert es in beiden Scopes, wenn es dort gleich heißt (pi's Verhalten).
- **T6.4/3** · erledigt (T9.2) · Workflow-Knoten in Paketen (`workflowNodes`) kamen erst mit T9.2.

### T6.5 Settings › MCP
- **T6.5/1** · erledigt (T14.5) · `hostInactive` fehlte. Seit T14.5 fragt die Übersicht die offenen lokalen Sessions nach ihrem `/mcp`; kommt er nicht von pi's eingebauter Extension, meldet die Seite den Besitzer (siehe T14.5/3).
- **T6.5/2** · erledigt (T14.5) · Code modes Sandbox-Status war immer „nicht geprüft“; die Zeile ist seit T14.5 ausgeblendet, solange nichts geprüft ist.
- **T6.5/3** · erledigt (T14.5) · Der Test nannte Tools ohne Beschreibung und `readOnly`. Seit T14.5 verbindet pi's eigene MCP-Verbindung (T14.5/1) und liefert beides; `serverInfo` bleibt unerreichbar (T14.5/2).
- **T6.5/4** · erledigt (T14.5) · Die Variable, die nie in einen Eintrag darf, ist `P2W_PASSWORD` statt `PI_WEB_PASSWORD`; einen Betreiber-Schalter `PI_WEB_DISABLE_MCP` gibt es nicht. Seit T14.5 nennen auch die Kommentare `P2W_PASSWORD` und Pi2Web.
- **T6.5/5** · offen · Keine Warteschlange für Tests mit `!command`, höchstens 4 gleichzeitig.
- **T6.5/6** · erledigt (T14.5) · Beim Test lag pi's Sperre für den Token-Refresh im temporären Agent-Ordner. Seit T14.5 testet pi im echten Agent-Ordner, unter pi's eigener Sperre.
- **T6.5/7** · erledigt (T14.5) · Die Built-in-Schalter (`-builtin:mcp` usw.) wurden mit Node-Globs gelesen; seit T14.5 entscheidet pi's Resolver (siehe T14.5/4).

### T6.6 Allgemeine Einstellungen, Proxy, Update-Prüfung
- **T6.6/1** · erledigt (T14.2) · `httpProxy` wirkt wie in pi auf pi's eigene HTTP-Clients; Pi2Webs eigene Anfragen (models.dev, skills.sh, npm, GitHub) nehmen den Proxy aus der Server-Umgebung (Pi Web setzte ihn auch für den eigenen Prozess). Seit T14.2 startet Pi2Web mit einem http(s)-Proxy aus der Einstellung noch einmal mit Node's Proxy-Unterstützung (`NODE_USE_ENV_PROXY`) und `HTTP(S)_PROXY`, Loopback direkt; eine Änderung gilt nach einem Neustart (Hinweis in Settings). Ein SOCKS-Proxy bleibt pi's eigener (T14.2/1).
- **T6.6/2** · entschieden (2026-12-06) · Der npm-Name `pi2web` gehört einem anderen Projekt; die Update-Prüfung fragt erst, wenn das Paket veröffentlicht ist. **Der Paketname muss vor T11.2 entschieden werden.** Entschieden: Pi2Web wird nicht als npm-Paket veröffentlicht, sondern als Git-Repository verteilt; die Update-Prüfung ist entfernt (T14.2).
- **T6.6/3** · erledigt (T14.5) · Live-Hinweise rechnen ab dem, was die Datei beim Start des Prozesses hielt; Cache-Warming-Einträge, die pi während eines Laufs schreibt, zählten erst im Verlauf. Seit T14.5 zählen sie live über `entry_appended`.

## Phase 7

### T7.2 Tree-Navigation
- **T7.2/1** · erledigt (T14.4) · Ohne Zusammenfassung des verlassenen Zweigs. Seit T14.4 bietet der Zweig-Navigator einen Schalter dafür (siehe T14.4/3).

### T7.3 Side-Chats und Subagents
- **T7.3/1** · erledigt (T14.4) · Die Side-Chat-Kopie enthielt alle Zweige der Datei (`--fork`); seit T14.4 nur den Zweig, auf dem der Elternteil steht.
- **T7.3/2** · erledigt (T7.4) · Werkzeug-Pins des Eltern-pi zählten bis T7.4 nicht; jetzt spiegeln die aktiven Werkzeuge seinen Pin, ein Side-Chat eines Chat-only-Elternteils ist Chat only.
- **T7.3/3** · offen · T7.3 kam in zwei Commits (Side-Chats, dann Subagents).
- **T7.3/4** · erledigt (T14.6) · Subagents, bis T14.6 nicht portiert: Worktree-Isolation, `input_files`, Code mode in Children, Eingrenzen per `ext:`-Selektor und per `skills:`/`extensions:`-Liste (samt Vorladen benannter Skills), `max_turns`, `inherit_context`. Seit T14.6 wirken alle diese Felder (siehe T14.6/1–8); nur `persist_session` bleibt ungenutzt (T14.6/3).
- **T7.3/5** · erledigt (T14.6) · Ein Bericht an einen laufenden Eltern-pi kam als pi-Follow-up nach dessen Lauf. Seit T14.6 steuert die Bridge des Elternteils ihn bei der nächsten sauberen Runden-Grenze (`turn_end`) hinein; nach einem Fehler, Abbruch, mit wartenden Nachrichten oder am Rundenlimit wartet er bis `agent_settled` und kommt dann als Follow-up.
- **T7.3/6** · offen · Ein Child läuft mit der Vertrauensentscheidung seines Ordners; Projekt-Profile nur in vertrauten Ordnern.
- **T7.3/7** · offen · Die Kandidaten im „not found“-Text kommen aus der Session-Liste.
- **T7.3/8** · erledigt (T14.6) · Eine Aufgabe, die mit `/` begann, bekam das Präfix `Task: `. Seit T14.6 erreicht der Auftrag das Kind wörtlich über `pi.sendUserMessage`, das weder Befehle noch Vorlagen auswertet (Remote-Aufgaben siehe T14.6/8).
- **T7.3/9** · erledigt (T14.6) · Die Behandlung einer Alt-Extension `pi-subagents` fehlte. Seit T14.6 warnt eine Session, die sie lädt, beim Start und bittet, sie zu deinstallieren (T14.6/6).
- **T7.3/10** · offen · `/api/subagents/:id` (GET Zustand, POST steer/abort) entfällt; der Child-Chat nutzt `/api/agent/:id`.
- **T7.3/11** · erledigt (T14.6) · Der Ergebnistext hatte keine `context_edit`-Projektion; seit T14.6 liest die Bridge des Kindes die Nachrichten des Laufs wie pi sie projiziert (`runMessages`).

### T7.4 Werkzeug-Freigabe und Presets
- **T7.4/1** · erledigt (T14.7) · Die Freigabe-Regeln galten global für alle Projekte. Seit T14.7 kann eine Regel ein Projekt nennen und gilt dann nur dort (siehe T14.7/1).
- **T7.4/2** · offen · Pfadregeln gelten nur für pi's Dateiwerkzeuge; was `bash` liest oder schreibt, sehen nur Befehlsregeln (Grenzen erst mit der Sandbox, T8.1).
- **T7.4/3** · erledigt (T14.7) · „In dieser Session erlauben“ galt, bis der Server neu startete. Seit T14.7 gilt es für die ganze Chat-Session, auch über Neustarts, weiter nur für genau diesen Befehl oder Pfad (siehe T14.7/2).
- **T7.4/4** · offen · T7.4 kam in zwei Commits (Regeln, dann Presets).
- **T7.4/5** · erledigt (T14.7) · In Chat only gibt es kein Modell, das nur eine Extension anbietet (pi startet ohne Extensions); bis T14.7 erreichte den Benutzer nur pi's „Model not found“. Seit T14.7 sagt die Meldung wie in Pi Web (#804), warum (siehe T14.7/3).
- **T7.4/6** · offen · Die PowerShell-Fälle der Presets entfallen (nur Linux/macOS).
- **T7.4/7** · offen · `PI_CODEMODE_MAX_WORKERS` bekommt keinen eigenen Pi2Web-Standard mehr; es gilt pi's.

## Phase 8

### T8.1 Session-Sandbox
- **T8.1/1** · erledigt (T14.7) · Werkzeuge anderer Extensions und von pi gestartete MCP-Server laufen außerhalb der Sandbox. Seit T14.7 fragt eine Sandbox-Session vor jedem solchen Aufruf; ein Schalter in Settings › Sandbox lässt sie ohne Nachfrage laufen (siehe T14.7/5). Dass sie außerhalb laufen, bleibt (MCP-Server in der Sandbox sind nicht lösbar).
- **T8.1/2** · erledigt (T8.1 Teil 2b) · Sandbox nur pro Session statt pro Projekt; jetzt gibt es die Vorgabe pro Projekt.
- **T8.1/3** · erledigt (T14.7) · Außerhalb der Home bleibt das System lesbar (`/etc`, `/opt`, `/srv`, `/mnt`); Werkzeuge in der Home (`~/.local/bin`, nvm, cargo) fehlen in der Sandbox. Seit T14.7 sind `/mnt`, `/media` und `/srv` (macOS `/Volumes`) verborgen; Settings › Sandbox schlägt die Werkzeug-Ordner der Home zum Lesen vor, und ein freigegebener Pfad darf ein Muster sein (siehe T14.7/6). `/etc` und `/opt` bleiben lesbar.
- **T8.1/4** · offen · macOS: Profil erzeugt und per Unit-Test geprüft, auf einem Mac noch nicht gelaufen.
- **T8.1/8** · erledigt (T14.7) · Eine Schreib-Freigabe für die Home oder einen Ordner mit Startdateien lässt Befehle Dateien ändern, die später außerhalb der Sandbox laufen; eine Freigabe von `/run` oder einem Ordner mit Docker-Socket öffnet den Weg hinaus. Seit T14.7 bleiben Startdateien, Schlüssel und Werkzeug-Ordner in jeder Schreib-Freigabe nur lesbar und Socket-Ordner in jeder Freigabe verborgen; Settings › Sandbox gibt einzelne frei (siehe T14.7/7).
- **T8.1/9** · erledigt (T14.7) · Die Liste freigegebener Ordner gilt global mit optionalem Projekt, nicht pro Session. Seit T14.7 kann eine Session zusätzlich eigene Ordner freigeben (Sandbox-Menü im Composer › „Ordner dieser Session“, siehe T14.7/8).
- **T8.1/10** · erledigt (T14.7) · Ordner werden eingetippt, nicht ausgewählt. Seit T14.7 hat jede Ordnerzeile in Settings › Sandbox und in den Ordnern einer Session „Durchsuchen…“ mit dem Ordner-Dialog.
- **T8.1/11** · erledigt (T14.1) · Die Projekt-Vorgabe wendet der Browser an, nicht der Server: ein anderer Client, der `/api/agent/new` ohne `sandbox` ruft, startet ohne Sandbox.

(T8.1/5–7 waren in TASKS.md nie vergeben.)

## Phase 9: Workflows

### T9.1 Engine
- **T9.1/1** · offen · Der Git-Node führt bei `commit`/`checkout` keine Git-Hooks und keine Filter des Repos mehr aus (Härtung S5).
- **T9.1/2** · erledigt (T14.8) · Die „geschriebenen Dateien“ eines Agent-Laufs erkennen `write`, `edit` und MCP-Varianten, nicht mehr `apply_patch`. Seit T14.8 zählt auch `apply_patch` (die vom Chat bekannte Regel: `appliedFiles` ohne Löschungen, nach einem gemeldeten Fehler nichts, sonst Vorschau, sonst Patch-Dokument; Operation `write` wie in Pi Web). Werkzeugnamen und Patch-Regel liegen in `@pi2web/shared` (`tool-names`, `apply-patch-paths`) und gelten für Chat und Agent-Node gleich.
- **T9.1/3** · offen · Umgebungsvariablen heißen `P2W_*` statt `PI_WEB_*` (`PI_WEB_PASSWORD` → `P2W_PASSWORD`, `PI_WEB_HOSTNAME` → `P2W_HOST`, sonst gleiches Suffix).
- **T9.1/4** · offen · Die Warnung „ungeschützt erreichbar“ richtet sich nach `P2W_AUTH=none` und `P2W_HOST` statt nach `PI_WEB_PASSWORD`.
- **T9.1/5** · offen · Den Workflow-Datenordner wählt der Server, nicht mehr pi's Agent-Ordner (siehe T9.2/1).
- **T9.1/6** · offen · Schemafehler einer Workflow-Datei haben andere Texte (Zod statt typebox; Code `schema`, Pfad vorn, höchstens 20).
- **T9.1/7** · erledigt (T9.2–T9.6) · Verschoben: Builder und Ressourcen-Snapshot (erledigt in T9.3), Next-Handler (T9.2) und Proxy-Test (erledigt in T9.4), Workflow-SDK-Paket (erledigt in T9.5), `client/` und Editor-Tests (erledigt in T9.6), Integrationstests mit pi (T9.3/T9.5, in T9.6 mit pi 1.7.0 gelaufen, siehe T9.5/10).
- **T9.1/8** · erledigt (T9.4) · Formular- und Chat-Trigger zählen nicht als unvertraute Auslöser (wie Pi Web). Seit T9.4 sind sie öffentliche Quellen: Agenten dahinter arbeiten standardmäßig nur lesend (siehe T9.4/4).
- **T9.1/9** · offen · Zeilenbudget der übernommenen Engine-Dateien über die Baseline statt Aufteilen (wie T2.1/1 bei der UI).

### T9.2 Workflow-API
- **T9.2/1** · offen · Workflow-Daten (`workflows.db`, `workflows/`, `workflow-data/`, `workflows.key`, Lock) liegen in Pi2Webs Zustandsordner (`P2W_STATE_DIR`, Standard `~/.pi/pi2web`) statt in pi's Agent-Ordner; Pi-Web-Daten lassen sich bei gestopptem Server dorthin kopieren.
- **T9.2/2** · erledigt (T14.8) · `POST /api/workflows/:id/versions/:versionId/restore` entfällt (die UI stellt über `PUT … source: "restore"` wieder her). Seit T14.8 ist die Route wieder da: `{ versionId }` ist die aktuelle Version (409 `version_conflict` sonst), die frühere wird als neue Version mit `source: "restore"` gespeichert, `active` bleibt.
- **T9.2/3** · erledigt (T9.5, Push in T10.1) · Der Host hat jetzt den Pi-Session-Node, das Löschen der Agent-Sessions beim Prunen, die CLI-Sessions für den Session-Trigger und die Plugin-Suche samt gebündelter `workflow-plugins`; seit T10.1 auch den Push (`host.notify`).
- **T9.2/4** · offen · Health erkennt die Anmeldung am Cookie oder an Basic-Zugangsdaten; der Header `x-pi-web-authenticated` des Proxys entfällt.
- **T9.2/5** · offen · Vertrauen, Agent-Profile und Subagent-Schalter liest die Engine synchron und ohne Lock; eine unlesbare Datei gilt als „nicht vertraut“ bzw. „keine Profile“.
- **T9.2/6** · offen · Unbekannte Fehler antworten „Internal error“ (500) statt mit ihrer Meldung; ungültige Felder „Invalid field: x“ (400); ein Body ohne JSON-Content-Type 415. Eigene Meldungen behalten nur Engine-Fehler und die bekannten Ablehnungen (Import, `$vars`, Profilspeichern, Backup).
- **T9.2/7** · offen · Ordner, die der Client nennt, gelten nur im Datei-Scope: Projekt-Agentenprofil speichern (Pi Web prüfte nicht), Profile und Skills für einen Ordner (sonst Home), Projekt-`mcp.json` (sonst nur die globale).
- **T9.2/8** · offen · `PI_WEB_DISABLE_WORKFLOWS`/`PI_WEB_WORKFLOWS=0` heißt jetzt `P2W_WORKFLOWS=0`: der Dienst startet mit dem Server, aber ohne Trigger (Zeitpläne, Webhooks, Formulare, Session- und Datei-Ereignisse). Die Kommandozeile hat kein `--agent-dir` mehr.
- **T9.2/9** · offen · Der Event-Stream hält die Verbindung mit SSE-Kommentaren alle 15 s statt `{ type: "heartbeat" }` alle 30 s.
- **T9.2/10** · keine Abweichung (2026-12-06) · Ladefehler von Plugins (`registryErrors`) gehen wie in Pi Web an angemeldete Nutzer.

### T9.3 Agent-Node und „Build with pi“ über RPC
- **T9.3/1** · erledigt (T14.8) · Builder- und Sub-Workflow-Werkzeuge registriert die Bridge, Definitionen und Ausführung liegen im Server; die Builder-Session lädt keine anderen Extensions. Seit T14.8 lädt sie die Extensions wie Pi Web (PLAN §8 E65): ihre Modelle (auch im Modellwähler des Builder-Panels), ihre Befehle und Hooks wirken; ihre Werkzeuge bleiben außen vor, weil pi nur die Werkzeuge auf `--tools` registriert. Test: `src/workflow-builder-extensions.integration.test.ts`. Vorschläge, nicht umgesetzt: freigegebene Extension-Werkzeuge, die nur lesen (Websuche, Doku), als Einstellung für den Builder; Prompt-Vorlagen der Person als Befehle im Builder.
- **T9.3/2** · offen · Die Rückfrage vor einem echten Builder-Testlauf stellt die Bridge über pi's `confirm`-Dialog; ausgeführt wird nur mit einem Einmal-Token, gebunden an den pi-Prozess (24 h gültig, höchstens 4 offen); ohne UI gilt „Nein“.
- **T9.3/3** · erledigt (T14.8) · Ressourcen-Snapshot eines Agent-Laufs: Codemode, `ext:`-Selektoren und Skills/Extensions nach Namen werden nicht unterstützt; die Werkzeugliste behält nur Built-ins (fail closed). Seit T14.8 startet ein Workflow-Agent mit seinem Snapshot wie ein Subagent (`workflowRunLaunch` folgt `subagentLaunch`): Code mode (`builtin:codemode`, aus, wenn die Einstellungen ihn abschalten), Skills nach Namen (ihr Text im Prompt statt pis Katalog), Extensions nach Namen (über pis Resolver im Ordner des Agents, bei jedem Start) und `ext:`-Selektoren (Pi Webs `extensionToolSelectors`; alle Extension-Werkzeuge laden, die Bridge lässt nur die gewährten aktiv). Werkzeuge einer Extension nach bloßem Namen in `tools` bleiben weiter außen vor (wie bei Subagents, T7.3/4).
- **T9.3/4** · erledigt (T14.1) · Die MCP-Serverauswahl wird über `mcp__<server>__*` in pi's Allow-List durchgesetzt; ist keiner der gewählten Server gültig, startet pi mit `--no-mcp`. Mit „alle Extension-Werkzeuge“ (`allExtensionTools`) lässt sie sich nicht durchsetzen.
- **T9.3/5** · offen · Ein Side-Eintrag gewinnt über andere Beziehungs-Einträge: eine Side-Chat-Kopie einer Agent-Session bleibt ein Side-Chat.
- **T9.3/6** · erledigt (T14.8) · Agent- und Builder-Sessions stehen in der Sidebar und zählen gegen das Prozesslimit (Pi Web: im Server-Prozess über das SDK). Seit T14.8 haben die Prozesse der Agent-Nodes ein eigenes Limit (Workflows › Settings › Agent-Prozesse, Standard 5, `maxAgentProcesses`): Sie zählen nicht mehr gegen `P2W_MAX_PROCESSES` und werden für einen Chat nicht beendet. Ist das Limit erreicht, beendet ein Start erst eine untätige Agent-Session (nach ihrem Lauf offen gehalten, auf keiner Seite, ohne laufende Subagents), sonst wartet er bis zum Zeitlimit des Nodes; die Wartezeit zählt zum Zeitlimit, danach `agent_timeout`. Builder-Sessions und von Hand geöffnete Workflow-Sessions zählen weiter wie Chats. Nebenbei behoben: Scheiterte der Start einer gemerkten (persistenten) Session, löschte der Treiber ihre Datei.
- **T9.3/7** · erledigt (T14.3) · `models_list` des Builders lieferte keine Preise. pi's Modelle tragen `cost` auch über RPC; seit T14.3 nennt die Liste Dollar je Million Ein- und Ausgabe-Tokens, wo pi sie kennt.
- **T9.3/8** · offen · Werkzeugfehler: Engine-Meldungen als „Error: …“, alles andere „The tool failed.“ statt `String(error)`; `/pi2web-bridge` als Builder-Nachricht 400, eine von pi abgelehnte Nachricht 502.
- **T9.3/9** · erledigt (T9.5) · Pi-Session-Node (`host.sessions`) und Löschen der Agent-Sessions beim Prunen (`host.deleteSessions`) sind über eine Übergabe aus dem Sessions-Modul verdrahtet (siehe T9.5/5 und T9.5/6).
- **T9.3/10** · erledigt (T14.8) · Nicht gegen das echte pi übernommen: Golden-Prompt-Wiedergabe A3b.1 (aufgezeichnete Modellantworten) und aus A3.1/A3.2 alles außer „Sub-Workflow als Werkzeug“ (Subagents mit eigenen Modellen, Structured-Output-Korrektur, Fallback-Modell, persistente Session, Worktree, Budget, `forkTemplate`); deren Engine-Logik decken die Unit-Tests aus T9.1 ab. Seit T14.8 laufen alle gegen das echte pi: A3b.1 mit Pi Webs aufgezeichneten Schritten (`src/workflow-builder-golden.integration.test.ts`), A3.1/A3.2 in `src/workflow-agent-a3*.integration.test.ts`. Der MCP-Server im A3.1-Test ist `exposure: "direct"`: pi's MCP bietet sonst nur `tool_search` an, nicht seine Werkzeuge.

### T9.4 Öffentlicher Listener (W1, W2)
- **T9.4/1** · erledigt (T14.8) · Der öffentliche Listener läuft, sobald er konfiguriert ist (Standard: 127.0.0.1:31416), nicht erst, wenn ein Workflow mit Webhook, Formular oder Chat aktiv ist (PLAN §3 sah das vor). Grund: ein Portkonflikt beim Aktivieren würde Webhooks still brechen; so fällt er beim Start auf. Seit T14.8 ist der Standard-Port `P2W_PORT + 1` (bei `P2W_PORT=0` ebenfalls 0); über 65535 bricht der Start mit einer Meldung ab.
- **T9.4/2** · offen · Webhook-, Formular-, Chat- und Resume-Routen gibt es auf dem Admin-Port nicht mehr (Pi Web: gleicher Origin wie die UI). Neue Variablen `P2W_PUBLIC_HOST`, `P2W_PUBLIC_PORT`; `P2W_PUBLIC_URL` und die Workflow-Einstellung „public URL“ meinen jetzt die Adresse des öffentlichen Listeners. Ohne beides nennen Links die Adresse des Listeners (bei `0.0.0.0` den Hostnamen, mit dem die Admin-Seite geöffnet wurde), nicht mehr den Host der Anfrage.
- **T9.4/3** · offen · Die OAuth2-Redirect-URI und der Ausführungslink in Fehler-Workflows nutzen den Admin-Origin (der Callback und die Ausführung liegen hinter dem Login), nicht die öffentliche URL.
- **T9.4/4** · entschieden (2026-12-06), erweitert in T14.1 · Als öffentliche Quelle zählen Webhook-, Formular-, Chat- und Plugin-Trigger (Node-Typen mit `webhook`-Definition), ein Wait mit Resume per Webhook und eine Formularseite (außer „completion“). Agent-Nodes, die von dort erreichbar sind, arbeiten standardmäßig nur lesend (Pi Web: alle eingestellten Werkzeuge). Eine Freigabe (Approval-Node) zählt nicht, ihre Daten sind nur die Entscheidung.
- **T9.4/5** · offen · Nur lesend heißt: Werkzeuge ∩ {read, grep, find, ls}, ohne Extensions, MCP, Codemode, Subagents und Sub-Workflow-Werkzeuge. Bestimmt aus dem Graphen, nicht aus dem Modus: ein manueller Lauf desselben Workflows ist ebenso begrenzt. Der neue Node-Parameter „Tools with public data“ (`publicInputAccess`, Standard „Read-only“) hebt es mit „As configured (unsafe)“ auf; ein Ausdruck zählt nie als Freigabe. Eine persistente Session, die mit mehr Rechten geöffnet wurde, wird im begrenzten Lauf nicht fortgesetzt, auch mit `keepSessionOnConfigChange`.
- **T9.4/6** · entschieden (2026-12-06), erweitert in T14.1 · Datei- und Session-Trigger begrenzen nicht, sie warnen weiter nur im Editor (wie Pi Web); die Warnung nennt jetzt „outside data“ bzw. bei öffentlichen Quellen „public data“.
- **T9.4/7** · erledigt (T14.8) · Mit `P2W_PUBLIC_PORT=off` bleiben Webhook-, Formular- und Chat-Links leer und die Aktivierung wird nicht abgelehnt; beim Start erscheint nur eine Warnung. Seit T14.8 nennt der Editor in einem Hinweis die Nodes, deren öffentlicher Link leer bleibt (Webhook-, Formular-, Chat- und Plugin-Trigger, Wait per Webhook, Formularseite, Freigabe); die Aktivierung lehnt weiter nicht ab.
- **T9.4/8** · offen · Der öffentliche Listener entfernt den Cookie-Header jeder Anfrage (ein Workflow sieht keine Cookies mehr) und setzt auf Antworten ohne eigene Richtlinie eine CSP-Sandbox, `nosniff`, `no-referrer` und `no-store`; alles andere als die öffentlichen Routen ist ein schlichtes 404.
- **T9.4/9** · offen · Ist der öffentliche Port belegt, bricht der Start mit Exit 1 ab; gleicher Port wie `P2W_PORT` ist ein Konfigurationsfehler.

### T9.5 Trigger, Plugins, OAuth2
- **T9.5/1** · offen · Die gebündelten Plugins (HTTP, E-Mail, GitHub, Telegram) liegen in `pi2web/workflow-plugins/` (kopiert aus `workflow-plugins/`, das für Pi Web bestehen bleibt), damit nichts außerhalb von `pi2web/` zur Laufzeit oder in Tests gebraucht wird. Ihre Tests (9) laufen aus dem Quellbaum und stehen im Testskript.
- **T9.5/2** · offen · Das SDK (`packages/workflow-sdk`) kommt aus dem alten Projekt und heißt `@pi2web/workflow-sdk` (vorher `@agentic-pi-web/workflow-sdk`). Seine Kompatibilitätsprüfung (`test/compat.ts`) vergleicht jetzt mit den Typen von `packages/workflows` statt mit dem alten `lib/workflows`. Importe tragen `.ts`, und die Parameter-Property von `WaitSignal` ist ausgeschrieben (`erasableSyntaxOnly`). Die Datei `types.ts` (528 Zeilen) steht mit ihrer übernommenen Länge in `tools/loc-baseline.json`.
- **T9.5/3** · erledigt (T14.9) · **W4, zur Entscheidung:** Plugin-Pakete aus Settings › Plugins (nur Geltungsbereich global, nicht deaktiviert, nicht fehlend) laufen im Serverprozess, nicht in einem eigenen Prozess. Die Installation durch den Nutzer gilt als ausdrückliche Vertrauensentscheidung, wie pi seine Pakete behandelt. Projekt-Pakete lädt die Engine nicht (sie fragt keine Projekt-Vertrauensentscheidung ab). Ein Prozess je Plugin hätte eine eigene Protokollschicht gebraucht; das ist nicht umgesetzt. Seit T14.9 laufen alle Workflow-Plugins (auch die gebündelten) in einem eigenen Prozess (`packages/workflows/src/plugins/process/`, PLAN §8 E66); Projekt-Pakete lädt die Engine weiter nicht.
- **T9.5/4** · erledigt (T14.5) · Hot-Reload ist kein automatisches Nachladen: Die Plugins laden beim Start und auf Anfrage (`POST /api/workflows/plugins`). Installieren oder Entfernen in Settings › Plugins stößt keinen Neuladevorgang an. Laufende Ausführungen behalten ihre Registry; Workflows mit geänderten Plugin-Typen werden neu aktiviert oder schlagen mit Platzhaltern fehl (wie geplant). Seit T14.5 lädt ein erfolgreiches Installieren, Aktualisieren oder Entfernen in Settings › Plugins die Workflow-Plugins neu.
- **T9.5/5** · erledigt (T14.8) · Der Pi-Session-Node: Das Transkript als Markdown schreibt ein eigener Konverter (`session-markdown.ts`). Er nimmt den aktiven Zweig, nur Nutzer- und Assistententext, Werkzeugaufrufe nur mit dem Namen; Werkzeugergebnisse, Denken und Bilder fehlen. Ohne „vollständig“ stehen nur die letzten 200 Nachrichten da, die Antwort nennt die Zahl der ausgelassenen. Umbenennen, Anheften und Archivieren laufen über dieselben Operationen wie die Oberfläche, Export als HTML über pi wie im Export-Endpunkt. Seit T14.8 gibt es nur noch einen Konverter (`@pi2web/session-files/markdown`, aus Pi Web): getTranscript schreibt das Transkript wie ein `#`-Verweis (300 Nachrichten / 40 000 Zeichen, Anfang und Ende in ganzen Runden), exportMarkdown wie Pi Web mit 10 000 Nachrichten / 10 000 000 Zeichen. Das Format ist das Pi Webs (`User:` / `Assistant:`, Antworten ohne Werkzeugaufrufe).
- **T9.5/6** · offen · Ablehnungen des Sessions-Moduls, die für den Nutzer geschrieben sind (z. B. ein Sessionordner, den es nicht mehr gibt), kommen als Engine-Fehler `session_failed` mit diesem Text an. Alle anderen Fehler bleiben intern (`Internal error`). Eine nicht vorhandene Session ist `not_found`.
- **T9.5/7** · offen · „Server-Session“ für den Session-Trigger heißt: seit dem Start dieses Serverprozesses geöffnet oder gerade laufend. Eine Session, die ein früherer Lauf geöffnet hatte und die danach nur noch in pi's CLI weitergeschrieben wird, zählt als CLI-Session. Die Liste liegt im Speicher und überlebt keinen Neustart.
- **T9.5/8** · offen (Rückmeldung an den Editor erledigt in T9.6, siehe T9.6/2) · Der Callback der OAuth2-Anmeldung antwortete mit einem kurzen Klartext; seit T9.6 ist es eine kleine Seite, die dem Credential-Dialog das Ergebnis meldet. Beide Routen (`/workflows/oauth2/auth`, `/workflows/oauth2/callback`) liegen auf dem Admin-Origin hinter dem Login, nicht unter `/api`. Die Sitzung kommt beim Rücksprung vom Anbieter mit (Cookie `SameSite=Lax`). Die offenen Anmeldungen liegen im Speicher, zehn Minuten gültig, je Zustand einmal verwendbar (wie zuvor).
- **T9.5/9** · erledigt (T14.8) · Fehlerantworten des Callbacks nennen nie den Text des Anbieters: Ein Fehler wie `access_denied` oder eine abgelehnte Token-Anfrage kommt als feste Meldung an. Das Token steht verschlüsselt im Credential-Datensatz (als `oauthTokenData`), die API zeigt es nicht an. Seit T14.8 nennt die Meldung den Fehlercode, wenn RFC 6749 ihn auflistet (z. B. „The provider did not grant access. (access_denied)“, „… did not issue a token. (invalid_grant)“); andere Codes, `error_description` und `error_uri` erscheinen weiter nicht.
- **T9.5/10** · erledigt (T9.6) · Mit pi 1.7.0 (wie in der CI) laufen in diesem Container alle echten pi-Integrations- und E2E-Tests, grün. Ursprünglich: Die echten pi-Integrationstests laufen in diesem Container nicht: kein `pi` ist installiert, die Tests überspringen sich dann selbst (122 in `pi2web`). Der Pi-Session-Node ist gegen einen Fake-Host und gegen eine echte Session-Datei getestet, nicht gegen pi. Der Fake-pi kennt dafür jetzt `set_session_name`.
- **T9.5/11** · offen · Neue Abhängigkeiten in `pi2web/package.json`: `jiti`, `nodemailer` (10.6.0) und `postal-mime` (4.2.1), wie in der Wurzel. ESLint behandelt die `.js` der Plugins und der SDK-Beispiele als Node-Code (Globals), wie die Tests.

### T9.6 Workflow-UI und E2E
- **T9.6/1** · offen · Die Workflow-E2E-Skripte von Pi Web (P1 `editor`, P2 `triggers`, P3a `agents`, P3b `builder`, P4 `flow-data`, P6 `extras`) liegen in `pi2web/e2e/workflows/` mit denselben Szenarien und Prüfungen. Angepasst: Anmeldung über die Start-URL und authentifizierte API-Aufrufe (`support.mjs`); Webhooks, Formulare und Chats über den öffentlichen Listener (W1), der Formular-Besucher ohne Anmeldung; `waitForFunction` wird aus Node abgefragt (die CSP der Seite verbietet dessen `eval`); statt Pi Webs Faux-Provider-Extension antwortet das Mock-Modell unter den Namen `e2e-faux/steady` und `quick`, das Skript des Builders spielt seine Antwortfunktion. Sie und die Resilienz-Szenarien dauern Minuten und laufen darum nicht in `npm test` (60 s je Datei), sondern in `npm run test:slow` (`pi2web/e2e/*.test.ts`), das `npm run check` mit aufruft; die Browser-Skripte nur, wenn Playwright installiert und die Web-App gebaut ist. Die CI installiert kein Playwright (T11.3).
- **T9.6/2** · offen (Fehlercode erledigt in T14.8, siehe T9.5/9) · OAuth2-Anmeldung: Die letzte Seite des Popups meldet das Ergebnis über einen `BroadcastChannel` des Origins statt per `window.opener.postMessage` wie Pi Web. Grund: Pi2Webs Seiten senden `Cross-Origin-Opener-Policy: same-origin`, das Popup verliert seinen Opener beim Anbieter. Das Inline-Skript ist fest und per CSP-Hash erlaubt (`default-src 'none'`), das Ergebnis steht in Datenattributen; der Dialog nimmt nur Meldungen zu seinem Credential an. Fehlertexte des Anbieters erscheinen nicht (Pi Web zeigte „The service refused: …“). Auch Fehler beim Start der Anmeldung (`/auth`) kommen als solche Seite.
- **T9.6/3** · offen · Nicht übernommen: der 24-Stunden-Soak (`resilience/soak.mjs`) und `builder-golden-live.mjs` (echtes Modell, monatlich); beide liefen auch in Pi Web in keiner Testsuite. Die Resilienz-Szenarien 1–7 laufen wie in Pi Web gegen den Workflow-Dienst in eigenen Prozessen (`e2e/workflows-resilience.test.ts`), nicht gegen den ganzen Server.
- **T9.6/4** · offen · Zwei Fehler aus Pi Web behoben, die das schnellere Produktions-Build sichtbar machte: (a) Nach Tab, Ausrücken oder einer Vervollständigung im Code-Editor setzte Pi Web die Einfügemarke erst im nächsten Animation-Frame; schnelles Tippen landete davor (aus `// done` wurde `/ done/`). Jetzt gilt die Auswahl direkt nach dem Rendern des neuen Werts (wie schon in `ExpressionInput`). (b) „Debug in editor“ aus dem Executions-Tab desselben Workflows pinnte nichts, weil der Editor über seine Tabs gemountet bleibt und die Übergabe nur beim Mounten las; jetzt beim Wechsel auf den Editor-Tab.
- **T9.6/5** · offen · Texte der Workflow-Oberfläche (alle vier Sprachen) nennen Pi2Webs Namen: `P2W_PUBLIC_URL`, `P2W_ENCRYPTION_KEY`, `pi2web workflows backup|rotate-key`; die Warnung „ungeschützt erreichbar“ nennt `P2W_AUTH=none` statt `PI_WEB_PASSWORD` (vgl. T9.1/3, T9.1/4).
- **T9.6/6** · offen · Neu, ohne Gegenstück in Pi Web: `e2e/workflows/plugins.mjs` (P7) prüft die vier gebündelten Plugins in Workflows › Settings, Reload, ihre Nodes im Node Creator und die OAuth2-Anmeldung im echten Browser gegen einen Fake-Anbieter auf einem anderen Origin.

## Phase 10

### T10.1 Push, PWA, Ton, Debug-Panel
- **T10.1/1** · offen · Web Push ohne das Paket `web-push`: `modules/notify` verschlüsselt (RFC 8291, aes128gcm) und signiert (RFC 8292, VAPID ES256) mit `node:crypto`, geprüft gegen den Testvektor des RFC. Gesendet wird parallel an alle Browser, ohne Weiterleitungen, mit 10 s Zeitlimit; Header `TTL: 2419200` und `Urgency: high` wie Pi Web.
- **T10.1/2** · entschieden (2026-12-06) · Schlüssel und Abos liegen in Pi2Webs Zustandsordner (`push.json`, 0600) statt in `~/.pi/agent/web-push.json`; Pi Webs Datei wird nicht übernommen, die Browser abonnieren beim nächsten Laden der Seite neu. Eine unlesbare oder kaputte Datei ergibt einen neuen Schlüssel (Warnung im Log), andere Lesefehler brechen ab. Keine Datenmigration von Pi Web (Entscheidung zur Entkopplung).
- **T10.1/3** · offen · S12: `POST /api/push/subscribe` nimmt nur Endpunkte bekannter Push-Dienste an (FCM, Mozilla, Apple, `*.notify.windows.com`) und Hosts aus der neuen Variable `P2W_PUSH_HOSTS`; nur https, ohne Port und Zugangsdaten, URL ≤ 2048 Zeichen. Die Browser-Schlüssel werden geprüft. Höchstens 20 Abos, das älteste fällt weg. Abgelehnt wird mit 400 und kurzem Text. Pi Web nahm jeden Endpunkt und beliebig viele Abos an.
- **T10.1/4** · offen · Das VAPID-Subject ist Pi2Webs npm-Seite (`https://www.npmjs.com/package/pi2web`) statt Pi Webs GitHub-Seite; überschreibbar mit `P2W_PUSH_SUBJECT` (statt `PI_WEB_PUSH_SUBJECT`), das beim Start geprüft wird (`mailto:` mit Domain oder https).
- **T10.1/5** · offen · Die Nachricht passt immer in einen Record (≤ 3993 Byte): Titel auf 200, Text auf 1000 Zeichen gekürzt, danach der Text weiter halbiert. Pi Web kürzte nicht, eine zu lange Workflow-Meldung scheiterte.
- **T10.1/6** · offen · Der Push kommt vom Server beim pi-Event `agent_settled`, mit Pi Webs Regeln (nicht nach Abbruch, nicht für Side-Chats und Subagents, nicht solange ein Subagent der Session läuft). Neu ausgenommen: Sessions von Workflow-Agent-Nodes und von „Build with pi“; Pi Web meldete auch sie. Grund: Workflows melden sich über ihren eigenen Benachrichtigungs-Node, sonst käme je Agent-Node ein Push.
- **T10.1/7** · offen · Lauf-Ende-Events im Chat-Stream (`prompt_done`, `agent_settled`) tragen jetzt `subagentsActive: true`, solange ein Subagent der Session läuft (seit T3.1 fehlte das). Damit warten Ton und Seiten-Benachrichtigung wie in Pi Web auf das Ende der ganzen Aufgabe. Dokumentiert in `pi2web/docs/event-adapter.md`.
- **T10.1/8** · offen · Debug-Panel: Felder, für die RPC kein Gegenstück hat, sind leer: Provider-Liveness (`providers: []`), MCP (`null`, pi hostet MCP selbst), wartende Subagent-Meldungen (`[]`, sie gehen als pi-Follow-up), `pendingPrompts`, `mutatingCommands`, `customUis` (0), `waitingForMcp`, `forcedByStop`, `stale` (false). „Extensions“ zeigt die Bridge (none ohne Bridge und für Chat only, bound, binding, failed).
- **T10.1/9** · offen · Debug-Panel: Die Client-Adresse eines Streams kommt vom Socket, nicht aus `X-Forwarded-For` (Pi2Web hat keinen Proxy davor). Gezählt werden Chat-Streams und Datei-Watches; die Event-Streams der Workflow-Ausführungen und der Provider-Anmeldung nicht, Terminals gibt es nicht mehr.
- **T10.1/10** · erledigt (T14.4) · Debug-Panel: `replacement` hieß „fork“ für jede kopierte Session. Seit T14.4 heißt es „fork“ oder „clone“, solange eine Kopie entsteht; der Rest des Eintrags steht jetzt unter T14.4/4.
- **T10.1/11** · erledigt (T14.4) · Debug-Panel: Die Start-Historie vergaß die am längsten nicht gestartete Session, auch wenn ihr pi noch lief. Seit T14.4 vergisst sie nur Sessions, deren pi beendet ist.
- **T10.1/12** · offen · PWA und Ton brauchten keine Änderung: Manifest, Service Worker (`sw.js`, Push-Anzeige mit Tag), Offline-Seite und Abschlusston kommen aus T1.6/T2.1 und lesen das Payload-Format von Pi Web (`title`, `body`, `url`, `tag`), das `modules/notify` unverändert sendet. Die Browser-Prüfung des Debug-Panels (`src/debug.e2e.test.ts`) läuft mit Headless-Chromium; dessen Client-Name ist nach Pi Webs Regel nur „Linux“.

### T10.2 Sprachen
- **T10.2/1** · offen · Alle Texte nennen Pi2Web statt Pi Web, in allen vier Sprachen (deutsch „Pi2Web-Server“ statt „Pi-Web-Server“), auch Texte, die nur in Pi Webs Funktionen vorkommen und in Pi2Web nie erscheinen (sie bleiben, weil die übernommenen Komponenten ihre Schlüssel nennen). Ebenso der Hinweis, mit dem ein Subagent-Bericht beim Modell ankommt („delivered by Pi2Web“); ältere Sessions behalten ihren Text.
- **T10.2/2** · offen · Neu formuliert, weil sie Pi Web beschrieben: `mcp.unavailable.operator-disabled` nennt nicht mehr `PI_WEB_DISABLE_MCP` („MCP ist aus: Es ist dort abgeschaltet, wo Pi2Web läuft.“; Pi2Web sendet diesen Grund nie, pi hostet MCP selbst); `models.refreshCatalogHint` spricht von der installierten pi-Version statt der, „mit der pi-web ausgeliefert wird“ (Pi2Web bringt kein pi mit); `models.catalogOffline` nennt Pi2Web.
- **T10.2/3** · offen · `workflows.builder.conflictMessage` bleibt in allen Sprachen Englisch, wie in Pi Web: Der Text geht als Anweisung an das Builder-Modell (mit Werkzeugnamen), nicht an den Nutzer.
- **T10.2/4** · offen · Grenzen des Schlüssel-Tests: Er erkennt Schlüssel, die als Literal im Client-Code stehen, und Präfixe von Vorlagen-Schlüsseln, nicht jeden einzelnen Wert eines Vorlagen-Schlüssels (z. B. jeden `mcp.reason.*`, den der Server senden kann); dafür prüfen die Komponententests die angezeigten Texte. Literale in einem Schlüssel-Namensraum, die keine Schlüssel sind (`mcp.json`, `skills.sh`, `codemode.mode` …), stehen in einer Ausnahmeliste. Fehlermeldungen des Servers bleiben wie in Pi Web Englisch.

## Phase 11: Release

### T11.1 Sicherheits-Review
- **T11.1/1** · entschieden (2026-12-06) · **Zur Entscheidung:** S10 ist nicht zuzuordnen. REVIEW.md liegt nicht im Repository; PLAN §4 fasst S9–S13 mit vier Regeln zusammen, die Code-Kommentare nennen S9 (Schlüssel mit Rotation), S11 (kurze Fehler), S12 (Push) und S13 (Umgebung). S10 ist deshalb nicht geprüft. Bitte den Inhalt von S10 nennen. Entschieden: S10 entfällt; threat-model.md vermerkt es als nicht zuordenbar.
- **T11.1/2** · offen · S4: Bilder von fremden Servern lädt die Seite gar nicht (CSP `img-src 'self' data: blob:`), auch nicht auf Klick. Der Plan sah „Remote-Bilder nur auf Klick“ vor; ein Laden auf Klick gibt es nicht.
- **T11.1/3** · erledigt (T14.10) · **W3, zur Entscheidung:** Der Code-Node führt JavaScript weiter in einem Worker-Thread des Servers mit `vm`-Kontext aus, nicht in einem eigenen Prozess. Der `vm`-Kontext ist keine Sicherheitsgrenze: Über den Konstruktor einer Host-Funktion erreicht Code `fs` mit den Rechten des Server-Nutzers (Test in `code-actions.test.mjs`). Umgesetzt ist die zweite Möglichkeit aus PLAN §4, die Kennzeichnung: Beide Felder sagen jetzt wie bei Python „JavaScript runs with the files and network of the Pi2Web user“. Code kommt nur vom Admin. Alternative: ein Kindprozess mit Node's Berechtigungsmodell (kein Lesen des Zustandsordners). Seit T14.10 läuft der Code-Node (JavaScript und Python) in einem eigenen Prozess in der OS-Sandbox (PLAN §8 E67).
- **T11.1/4** · offen · `pi2web-runner pair` und `start` verweigern den Start als root, außer mit `P2W_RUNNER_ALLOW_ROOT=1` (wie die Installationsskripte). Bisher lief der Runner auch als root, und die Wartungsskripte überspringen ihre eigene root-Prüfung, wenn der Runner sie startet.
- **T11.1/5** · offen · **Zur Entscheidung:** `npm audit` meldet 5 niedrige Befunde, alle aus KaTeX vor 0.18.2 (über `rehype-katex`, `remark-math`, `mermaid`; GHSA-238p-pmpm-9mq7: eine schon bestehende Prototype Pollution kann `trust` umgehen). Pi2Web lässt `trust` aus. Die Behebung braucht Major-Versionen (KaTeX 0.19, Mermaid 12.4); vorgeschlagen nach der Umstellung.
- **T11.1/6** · erledigt (T14.11) · Die „Rate-Limits pro Gerät“ (threat-model-remote §5.4) sind Obergrenzen für Gleichzeitiges (Sessions, wartende Anfragen, 8 Modellaufrufe), dazu Verbindungen pro Adresse und ein Handshake-Timeout vor der Geräteprüfung. Ein Limit pro Zeiteinheit gibt es nicht. Seit T14.11 gibt es zusätzlich ein Budget pro Gerät und Monat für die Modelle des Orchestrators (T12.6/3, T14.11/2).
- **T11.1/7** · erledigt (T14.1) · Die Einladung (mit dem Einmal-Code) steht als Argument von `pi2web-runner pair` und `install-runner.sh` in der Prozessliste des PCs, solange die Kopplung läuft (höchstens 10 Minuten). Wer sie dort liest und zuerst koppelt, verbraucht die Einladung; der Admin sieht Name, Adresse und einen Prüfcode, der nicht zu dem auf dem Bildschirm des PCs passt, und der echte Runner meldet einen Fehler.

## Phase 12: Remote-Runner

### T12.0 Vorarbeit
- **T12.0/1** · entschieden (2026-12-04, F1) · Transport ohne WebSocket: TLS 1.3 mit mTLS über `node:tls` und eine eigene Längen-Rahmung (JSON, Zod), statt „WebSocket über TLS 1.3“ (PLAN §7.3). Grund: Node hat keinen WebSocket-Server, sein Client kann kein Client-Zertifikat vorlegen; WebSocket hieße `ws` auf beiden Seiten und brächte nur einen HTTP-Parser vor die Authentisierung. Frage F1.
- **T12.0/2** · offen · Eine TLS-Verbindung pro Kanal (Kontrolle, je Session, je Dateiübertragung), jede mit mTLS, statt Kanäle in einer Verbindung zu bündeln: TCP gibt jedem Kanal eigenen Rückstau.
- **T12.0/3** · offen · Eigener Kopplungs-Listener, der nur läuft, solange eine Einladung offen ist. PLAN §7.4.4 lässt den einen Listener auch Kopplungsanfragen annehmen; so lehnt der Haupt-Listener ohne Gerätezertifikat schon im Handshake ab (OpenSSL, `rejectUnauthorized: true`), wie es die Abnahme von T12.2 verlangt.
- **T12.0/4** · offen · Der Runner heftet den öffentlichen Schlüssel des Listeners an (SHA-256 der SPKI, Server-Zertifikat selbst signiert), nicht nur den Fingerprint der CA (PLAN §7.4.2); die CA signiert nur Gerätezertifikate. Schlüsselwechsel des Listeners wird über den Kontrollkanal angekündigt.
- **T12.0/5** · offen · Keine Zertifikatsanfrage (CSR): Der Runner sendet seinen öffentlichen Schlüssel und eine Signatur über den TLS-Exporter-Wert der Kopplungsverbindung. Zertifikate schreibt ein eigener DER-Schreiber (Ed25519), ohne Abhängigkeit.
- **T12.0/6** · offen · Widerruf über die Geräteliste: Nach dem Handshake sucht der Server den Fingerprint des Zertifikats unter den gespeicherten Zertifikaten der aktiven Geräte (das aktuelle und, bis es abläuft, das vorige), statt eine Sperrliste (CRL) zu führen. Ein widerrufenes Gerät verliert alle Einträge, offene Verbindungen werden getrennt. Gerätezertifikate gelten 30 Tage und werden nach zwei Dritteln über den Kontrollkanal erneuert (PLAN §8 E45).
- **T12.0/7** · entschieden (2026-12-04, F3) · WireGuard-Schlüssel des Remote-PCs entstehen auf dem Remote-PC, nur öffentliche Schlüssel werden getauscht (PLAN §7.5: der Orchestrator erzeugt sie für beide Seiten). Frage F3.

### T12.1 Protokoll
- **T12.1/1** · erledigt (F1, 2026-12-04) · Rahmung nach dem Vorschlag zu F1 (4 Byte Länge, dann UTF-8-JSON), als F1 noch offen war; F1 fiel auf reines TLS, `frame.ts` bleibt. Fällt die Wahl auf WebSocket, entfällt nur `frame.ts`; Nachrichten, Grenzen und Sequenzen bleiben gleich (ein Frame ist dann eine WebSocket-Nachricht).
- **T12.1/2** · offen · Der Orchestrator spricht zuerst: Beide Seiten senden ein `hello`, erst der Orchestrator (nachdem er das Gerät geprüft hat), dann der Runner mit dem gewünschten Kanal; danach `welcome` oder `refuse`. Das Bedrohungsmodell sah ein `hello` des Runners vor und ließ den Runner bis zum `welcome` schweigen; so kann auch der Runner einen Orchestrator mit fremder Version klar ablehnen, und er sendet trotzdem nichts, bevor sein Zertifikat geprüft ist. `threat-model-remote.md` §5.1 angepasst.
- **T12.1/3** · offen · Sequenznummern und Bestätigungen nur auf Session- und Transferkanal, nicht auf dem Kontrollkanal (Bedrohungsmodell: „per channel“). Dort sind Anfragen über ihre ID idempotent (der Runner antwortet auf eine wiederholte ID mit derselben Antwort), und nach dem Wiederverbinden kommt der Zustand als vollständiger Status statt als Wiederholung.
- **T12.1/4** · erledigt (T12.3–T12.7) · Der Kontrollkanal kennt erst drei Methoden (`status.get`, `session.start`, `session.stop`). Dateien, Git, Session-Listen, Modelle, Wartung und WireGuard kommen mit ihren Tasks (T12.3–T12.7) als Nebenversion; ein Runner beantwortet eine unbekannte Methode mit `unsupported_method` statt mit einem Protokollfehler. Für Wartung (F2) und WireGuard (F3) gibt es bewusst noch keine Nachrichten.
- **T12.1/5** · offen · Alle Objekte sind strikt (unbekannte Felder werden abgelehnt), nur der pi-Datensatz in `rpc.frame` wird bis auf `type` unverändert durchgereicht. Neue Felder einer Nebenversion sendet eine Seite nur, wenn die ausgehandelte Nebenversion (die kleinere beider) sie kennt.
- **T12.1/6** · offen · Rahmengrenzen: Kontrollkanal 1 MiB, Session 64 MiB, Transfer 2 MiB (Stücke von 1 MiB), vor dem `welcome` 16 KiB. Ein pi-Datensatz über 64 MiB kommt als `dropped` (Größe) beim Orchestrator an; lokal liest Pi2Web Zeilen bis 256 MiB. Grund: Ein gekoppeltes, aber übernommenes Gerät soll den Orchestrator nicht mit 256-MiB-Frames belasten können.
- **T12.1/7** · offen · Der Wiederholungspuffer pro Strom hält 64 MiB im Speicher; was darüber hinaus fehlt, meldet der Sender mit `resync`, und der Orchestrator lädt das Transkript aus der Session-Datei nach (PLAN §7.9). Einen Puffer auf der Festplatte gibt es nicht: Startet der Runner neu, enden seine Läufe mit ihren pi-Prozessen, und die Session geht aus ihrer Datei weiter. Ein abgebrochener Transfer wird nicht fortgesetzt, sondern neu begonnen.

### T12.2 Kopplung und Sicherheit
- **T12.2/1** · erledigt (T12.4) · Die Oberfläche von Settings › Remote (Schalter, Einladung mit QR-Code, Prüfcode bestätigen, Geräteliste) kommt mit T12.4. T12.2 liefert die Routen, die gespeicherte Einstellung und die Einladung als Text; den QR-Code zeichnet die Web-App aus diesem Text. Umgesetzt ohne QR-Code (T12.4/9).
- **T12.2/2** · offen · Ein gesperrtes Gerät scheitert nicht im TLS-Handshake selbst (dafür bräuchte es eine CRL), sondern unmittelbar danach an der Geräteliste: Der Orchestrator schließt die Verbindung, bevor er ein Byte liest oder schreibt. Für den Runner sieht das aus wie eine Ablehnung im Handshake (in TLS 1.3 meldet auch OpenSSL ein abgelehntes Client-Zertifikat erst nach dem Handshake des Clients). Nicht eingeladen, abgelaufen, TLS 1.2: Ablehnung durch OpenSSL im Handshake.
- **T12.2/3** · offen · Einladungen liegen nur im Speicher; ein Neustart des Orchestrators macht offene Einladungen ungültig. Ein falscher Code zählt gegen alle offenen Einladungen, weil er keiner zuzuordnen ist; nach fünf ist jede ungültig. Ein richtiger Code mit falschem Besitznachweis macht die Einladung ebenfalls ungültig.
- **T12.2/4** · offen · Der Runner vertraut dem Listener nur über den angehefteten Schlüssel: `rejectUnauthorized: false` und eine eigene Prüfung des Schlüssels, bevor er etwas sendet. OpenSSL prüft dabei weiter die Handshake-Signatur, also den Besitz des angehefteten Schlüssels, nur keine Kette. Das Listener-Zertifikat ist selbst signiert und 20 Jahre gültig; seine Laufzeit spielt für Runner keine Rolle. Ein Schlüsselwechsel läuft in zwei Schritten über `listener.pins`; ein Runner nimmt neue Pins nur an, wenn der Schlüssel der laufenden Verbindung darin bleibt.
- **T12.2/5** · offen · Erlaubte Adressen des Listeners: nur IP-Literale aus 10/8, 172.16/12, 192.168/16, 100.64/10 (Tailscale/Headscale), fc00::/7 und Loopback (SSH-Tunnel, Tests). `0.0.0.0`, `::`, öffentliche und link-lokale Adressen sowie Namen werden abgelehnt, ohne Möglichkeit zur Bestätigung (das Bedrohungsmodell ließ „0.0.0.0 nach ausdrücklicher Bestätigung“ zu).
- **T12.2/6** · offen · Eigener Kopplungsport (31418) neben dem Remote-Port (31417), beide in Settings › Remote änderbar; der Kopplungsport ist nur offen, solange eine Einladung offen ist (T12.0/3).
- **T12.2/7** · offen · Erneuerung des Gerätezertifikats geht vom Orchestrator aus, in zwei Kontrollmethoden (`device.key`: neuer Schlüssel mit Nachweis über diese Verbindung; `device.certificate`), als Nebenversion 1.1. Das alte Zertifikat bleibt bis zu seinem Ablauf gültig, ältere fallen aus der Geräteliste. Den automatischen Ablauf nach zwei Dritteln der Laufzeit stößt der Kontrollkanal des Runners an (T12.3).
- **T12.2/8** · offen · Öffnet ein Gerät einen zweiten Kontrollkanal, ersetzt er den ersten (`bye` mit `replaced`), statt mit `busy` abgelehnt zu werden: Meist ist der alte eine Verbindung, die das Netz stumm verloren hat. Session- und Transferkanäle lehnt der Orchestrator bis T12.3 mit `unknown_session`/`unknown_transfer` ab.
- **T12.2/9** · offen · Der Prüfcode hat 8 Ziffern (`1234 5678`), abgeleitet aus Listener-Schlüssel, Geräteschlüssel und TLS-Exporter der Kopplungsverbindung. Der Orchestrator schickt ihn nicht; jede Seite berechnet ihn selbst.
- **T12.2/10** · offen · Schlüssel und Zertifikate entstehen erst, wenn der Orchestrator-Modus zum ersten Mal eingeschaltet wird, in `<state>/remote/`. Nach dem Ausschalten bleiben Geräteliste und Audit lesbar, und Geräte lassen sich weiter sperren. Der Runner führt sein Audit in seinem Konfigurationsordner; den Befehl `pi2web-runner` (pair, unpair …) baut T12.3.

### T12.3 Runner
- **T12.3/1** · offen · Code verschoben, damit der Runner nicht vom Server-Paket abhängt: `BridgeHost` nach `@pi2web/bridge/host`, die Regeln der Werkzeug-Freigabe (Abgleich, Shell-Zerlegung, Regeldatei) nach `packages/permissions`, die Prüfung des pi-Programms nach `@pi2web/pi-rpc`. Nur Umzüge; das Verhalten des Servers bleibt gleich.
- **T12.3/2** · erledigt (T14.7) · „Volle Rechte nur nach Freischaltung pro Gerät“ schaltet man nur auf dem Remote-PC frei: beim Koppeln (`--no-sandbox`, `--no-approvals`) oder später in `settings.json` im Runner-Ordner (gilt ab dem nächsten Session-Start). Der Orchestrator hat dafür weder Route noch Methode. Grund wie bei F2: Ein übernommener Orchestrator (A3) soll die Rechte eines Geräts nicht erhöhen können. T12.4 zeigt die Einstellungen in Settings › Remote nur an. Seit T14.7 schalten `pi2web-runner sandbox on|off` und `approvals on|off` beides auf dem PC um (die Sandbox ab dem nächsten Session-Start, die Freigaben sofort); der Orchestrator hat weiter keinen Weg dazu.
- **T12.3/3** · offen · Werkzeug-Freigabe auf dem Remote-PC nach den Regeln in der eigenen `tool-permissions.json` des Runners (gleicher Code und gleiche Standardregeln wie auf dem Server: Nachfrage vor Befehlen, die Arbeit zerstören), nicht nach den Regeln des Orchestrators. Ein nachgefragter Aufruf ist pi's Auswahldialog und geht wie jeder Dialog an den Orchestrator; „merken“ gilt nur für diesen Lauf der Session. Die Regeln lassen sich noch nicht vom Orchestrator aus bearbeiten.
- **T12.3/4** · erledigt (T14.7) · Sandbox-Zwang über die Umgebungsvariable `P2W_BRIDGE_SANDBOX=required` an die Bridge. Ein `pi2web:sandbox`-Eintrag der Session kann die Sandbox dann nicht ausschalten, nur das Netz wählen (ohne Eintrag: Netz an, wie auf dem Server). Die Sandbox-Freigabeliste (E37) gibt es auf dem Remote-PC nicht: Eine Session sieht nur ihren Projektordner; der Runner-Ordner (Schlüssel, Audit) ist für sie verborgen. Ohne startbare Sandbox (kein bubblewrap) laufen die Werkzeuge nicht, statt ohne Sandbox zu laufen. Seit T14.7 hat der Runner eine eigene Freigabeliste, nur auf dem PC setzbar (`pi2web-runner sandbox folders add <pfad> [--write]`, `runner.json` › `sandboxFolders`), und den Schalter für Werkzeuge außerhalb der Sandbox (`sandbox outside-tools`); Änderungen erreichen laufende Sessions (siehe T14.7/9).
- **T12.3/5** · offen · Der Runner reicht pi's Befehle nur nach einer Liste durch (Session-Arbeit, Lesen, Queue- und Retry-Einstellungen). Er lehnt unbekannte Befehle ab, außerdem `switch_session`, `export_html`, `new_session` mit `parentSession` (Pfade außerhalb der Session) und IDs mit dem Präfix `p2w-runner-` (seine eigenen). Die Antwort sieht aus wie ein Fehler von pi. Eine andere Session öffnet der Orchestrator mit `session.start`. Ein Befehl einer neueren pi-Version kommt erst durch, wenn er in der Liste steht.
- **T12.3/6** · offen · Kein Wiederholungspuffer auf der Festplatte (T12.1/7 kündigte ihn für T12.3 an): Ein Lauf überlebt seinen Runner nicht, denn Stoppen oder Neustarten des Runners beendet seine pi-Prozesse (ganze Prozessgruppe). Was der Orchestrator dann noch nicht bestätigt hatte, steht in pi's Session-Datei auf dem Remote-PC; nach einem Neustart nimmt `session.start` mit der ID die Session wieder auf.
- **T12.3/7** · offen · Ein Session-Kanal trägt einen Lauf, also einen pi-Prozess. Endet pi, ist `exit` das letzte nummerierte Frame. Der Orchestrator vergisst den Strom, sobald `exit` ankommt, der Runner, sobald es bestätigt ist. Fortsetzen mit derselben ID beginnt einen neuen Strom ab 1. Solange das `exit` des alten Laufs unbestätigt ist, antwortet der Runner mit `busy`. Einen Lauf, den der Orchestrator nicht kennt (er hat neu gestartet), setzt er ab dem `received` des Runners fort.
- **T12.3/8** · offen · Anfragen des Orchestrators warten ohne Zeitlimit, solange das Gerät getrennt ist, und gehen nach dem Wiederverbinden mit derselben ID erneut hinaus (PLAN §7.9). Höchstens 256 warten; danach scheitert die älteste. Die automatische Erneuerung des Gerätezertifikats (T12.2/7) gehört dagegen zu einer Verbindung, weil ihr Nachweis an diese gebunden ist: Bricht die Verbindung ab, endet sie, und die nächste Verbindung beginnt neu. Stoppt der Orchestrator, scheitern alle wartenden Anfragen.
- **T12.3/9** · offen · Der Befehl hat mehr als die genannten fünf Unterbefehle: `resume` (Gegenstück zu `pause`), `folders [add|remove]`, `service systemd|launchd` (gibt die ausgefüllte Vorlage aus) und `help`. `pair` verlangt mindestens einen `--folder`. Die Vorlagen sind Dienste des Nutzers (systemd `--user`, launchd LaunchAgent), keine Systemdienste. Windows wird noch nicht unterstützt (lokale Steuerung über einen Unix-Socket, Dienstvorlagen nur für Linux und macOS).
- **T12.3/10** · offen · Höchstens 8 gleichzeitige Läufe pro Remote-PC (`maxSessions` in `settings.json`), darüber `busy`. Ein Dialog beim Start einer Session (`session_start`) lässt den Start scheitern wie lokal (E7). Danach warten Dialoge ohne Zeitlimit, auch über einen Verbindungsabbruch.
- **T12.3/11** · erledigt (T12.7) · Der Schalter „Wartung aus der Ferne“ (F2) stand in `settings.json` (ab Werk aus) und hatte bis T12.7 keine Wirkung; seitdem siehe T12.7/11.

### T12.4 Remote im Orchestrator-UI
- **T12.4/1** · offen · Namensräume für Remote-Daten: Session-ID `remote.<Gerät>.<Session>` und Ordner `/@remote/<Gerät>/<Pfad>` (in `@pi2web/shared/remote-ids`), statt `<Gerät>:<Session>` aus dem Bedrohungsmodell. Beide passen durch die vorhandenen Schemas für IDs und Pfade, und keine lokale Session und kein lokaler Pfad kann so aussehen. Die Routen des Remote-Moduls stehen vorn und reichen lokale IDs und Pfade unverändert weiter.
- **T12.4/2** · offen · „Gruppiert nach PC“ heißt: Jeder Ordner eines PCs ist eine eigene Gruppe der Sidebar, deren Kopf den Namen des PCs trägt (offline gedimmt). Eine eigene Ebene „PC“ über den Ordnern gibt es nicht.
- **T12.4/3** · offen · Dateien und Git des Remote-PCs nur lesend: Dateibaum, Datei lesen, Download bis 64 MiB, Git-Status und Diff. Hochladen, neuer Ordner, Verschieben und Löschen antworten 409. Es gibt keine Live-Beobachtung, keine HTML-Vorschau, keine Worktrees und einen leeren @-Index. Das Projekt einer Remote-Session ist ihr erlaubter Ordner auf dem PC.
- **T12.4/4** · offen · Lesen geht über Methoden des Kontrollkanals (Protokoll 1.2: `sessions.list`, `session.read`, `files.list`, `files.text`, `files.bytes`, `git.status`, `git.diff`), in Stücken bis 512 KiB, nicht über den Transferkanal. Der Runner prüft jeden Pfad gegen seine erlaubten Ordner (reale Pfade).
- **T12.4/5** · erledigt (T14.11) · Rechte und Ordner eines PCs zeigt die Oberfläche nur an (Settings › Remote, Sandbox-Anzeige im Composer). `set_sandbox`, `get_tools` und `set_tools` antworten bei Remote-Sessions mit 409. Die Werkzeugauswahl gilt nur beim Start. Ist auf dem PC die Sandbox Pflicht, zeigt der Composer „an, mit Netz“. Seit T14.11 gehen `get_tools`, `set_tools`, `get_sandbox` und `set_sandbox` über die Kontrollmethoden `session.tools.*` und `session.sandbox.*` (Protokoll 1.5) an das pi der Session auf dem PC; der PC behält seine Regeln (T14.11/3).
- **T12.4/6** · offen · Für Remote-Sessions gibt es nicht: Fork, Klonen, `navigate_tree`, Side-Chat, HTML-Export, Löschen (409 mit Hinweis auf den PC), Fork aus der Sidebar und #-Verweise. Umbenennen geht; eine geschlossene Session wird dafür auf dem PC fortgesetzt.
- **T12.4/7** · offen · Modelle: Vor dem Start zeigt die Auswahl die Modelle des Orchestrators. Danach stellt `set_model` über RPC das Modell auf dem PC um; pi auf dem PC entscheidet, ob es verfügbar ist. Eigene Zugangsdaten pro Gerät kommen mit T12.6.
- **T12.4/8** · offen · Verbindungsabbruch: Die Session bleibt offen und ist in der Sidebar als getrennt markiert (`remoteDisconnectedSessionIds`). Solange sie getrennt ist, schließt der Idle-Timer sie nicht. Stoppt der Orchestrator, laufen die Remote-Läufe weiter. Ein `resync` des Stroms wird nur als Problem gemeldet; das Transkript kommt beim nächsten Öffnen aus der Session-Datei des PCs.
- **T12.4/9** · offen · Einladungen ohne QR-Code (T12.2/1): Settings › Remote zeigt den fertigen Befehl `printf '%s\n' '<Einladung>' | pi2web-runner pair --folder <Ordner>` mit Kopier-Knopf (die Einladung über stdin, T11.1/7). Ein QR-Code bräuchte eine Abhängigkeit, und der Runner läuft meist auf einem PC ohne Kamera.
- **T12.4/10** · offen · Benachrichtigungen laufen wie bei lokalen Sessions über `agent_settled` des Servers. Für den Verlust der Verbindung gibt es keine eigene Benachrichtigung, nur die Markierung in der Sidebar.
- **T12.4/11** · offen · Die Ordnerauswahl zeigt pro verbundenem PC einen Knopf. Die oberste Ebene eines PCs sind seine erlaubten Ordner.
- **T12.4/12** · offen · Übernahme nach einem Neustart des Orchestrators: Einen Lauf, den der Runner noch hat, öffnet der Orchestrator nach 1 s selbst, damit ein Ende ohne Zuschauer trotzdem benachrichtigt. Befehls-IDs bekommen pro Client ein Präfix, damit die Antwort an einen früheren Client nicht beim neuen landet. Die Antwort auf einen Dialog behält pi's ID. Fortsetzen direkt nach dem Schließen wiederholt `session.start`, solange der Runner `busy` antwortet (20 × 250 ms).
- **T12.4/13** · offen · Die Session-Liste eines PCs wird pro Gerät 3 s zwischengespeichert und nach dem Ende eines Laufs oder einer Umbenennung neu gelesen. Ein getrennter PC zeigt seine letzte Liste. Die Session-Suche (`/api/sessions/search`) umfasst Remote-Sessions nicht.

### T12.5 Delegation
- **T12.5/1** · offen · `remote_task` hat die Argumente `pc`, `folder` (frei, wenn der PC nur einen Ordner hat), `prompt` und `description` und läuft nur im Vordergrund: kein Hintergrundmodus, kein `wait_timeout`, keine Werkzeuge zum Nachfragen oder Steuern wie bei Subagents. Gesteuert und beantwortet wird die Remote-Session in der Oberfläche (Sidebar unter dem PC, Knopf „im Tab öffnen“ an der Werkzeugkarte). Der Aufruf wartet ohne eigene Frist (praktisch: Node-Timer, rund 24 Tage).
- **T12.5/2** · offen · Das Tool bekommen nur eigene Sessions dieser Maschine, solange der Orchestrator-Modus an ist und ein PC gekoppelt ist. Subagents, Side-Chats, Workflow-Agents (dafür gibt es den Node), Builder und Remote-Sessions bekommen es nicht. Die Liste der PCs und Ordner in der Beschreibung ist die vom Start der Session; ein später gekoppelter PC geht trotzdem, die Ablehnung nennt die aktuellen.
- **T12.5/3** · offen · Ein PC, der gerade nicht verbunden ist, bekommt keine neue Aufgabe: Der Aufruf endet sofort mit einer Meldung. Gewartet wird über Unterbrechungen eines laufenden Auftrags, nicht auf einen PC, der noch nicht da ist (PLAN §7.9: neue Aufgaben erst nach dem Wiederverbinden).
- **T12.5/4** · offen · Stopp: Ist der PC erreichbar, bekommt er 10 s, den Lauf zu beenden; danach antwortet der Aufruf trotzdem. Ist er weg, antwortet der Aufruf sofort („the stop reaches it when it reconnects“), und der Abbruch geht nach dem Wiederverbinden hinaus. Die Remote-Session bleibt in beiden Fällen bestehen.
- **T12.5/5** · offen · Ein Neustart des Orchestrators beendet die delegierende Session wie jede lokale; ihr Aufruf geht verloren. Der Lauf auf dem PC geht weiter und wird übernommen (T12.4/12); sein Ergebnis steht in der Remote-Session, die delegierende Session erfährt es nicht. Nachberichtet wird über Verbindungsabbrüche, nicht über einen Neustart.
- **T12.5/6** · offen · Der Node „Remote agent“ hat PC, Ordner, Prompt, Modell (`provider/modelId` frei eingegeben, ein Modell des PCs), Denkstufe, Session-Name (sonst der Name des Nodes), „With public data“ und die Markierung von Ausdrücken als Daten. Profile, Sub-Nodes, Werkzeugauswahl, Systemprompt, Session-Modi und Anhänge des Pi Agent gibt es nicht: Das bestimmt der PC. Pro Item eine Aufgabe, nacheinander; die Session erscheint im Editor wie die eines Agent-Nodes.
- **T12.5/7** · offen · Öffentliche Daten: Der Pi Agent fällt dahinter auf „nur lesen“ zurück, der Remote agent läuft gar nicht, solange „With public data“ nicht auf „Run (unsafe)“ steht (Prüfung: Fehler `public_input_to_remote_agent`, Lauf: `public_input_refused`). Einen Rückfall gibt es nicht, weil die Werkzeuge auf dem PC dessen Einstellungen folgen. Daten aus Datei- und Session-Triggern lösen eine Warnung aus, eine Instanz ohne Passwort lehnt die Aktivierung ab (PLAN §8 E50).
- **T12.5/8** · offen · Die Standardregeln der Werkzeug-Freigabe erlauben `remote_task`. Wer jede Delegation bestätigen will, legt die Regel `remote_task: ask` an. Auf dem PC gelten dessen Sandbox und Freigaben.
- **T12.5/9** · offen · Die Antwort ist die Auswertung der Assistenten-Nachrichten des Laufs nach derselben Regel wie bei Subagents (nach `@pi2web/shared/run-outcome` verschoben). Die Remote-Session heißt wie die `description` bzw. der Node. Seit T14.6 bucht `remote_task` die Nutzung des Laufs auf dem PC mit pi's `appendUsage` in der delegierenden Session (`kind: "remote-task"`); der Workflow-Node „Remote agent“ hat keine Session dafür, und der Agents-Streifen zeigt delegierte Aufgaben nicht. Kosten pro Gerät kommen mit T12.6.
- **T12.5/10** · offen · Audit im Orchestrator: `task.delegated` und `task.ended` mit Session-ID, delegierender Session und Status, ohne den Text der Aufgabe.

### T12.6 Modelle und Netz
- **T12.6/1** · offen · Der Modell-Proxy ist kein HTTP-Endpunkt, sondern ein eigener Kanal `model` (Protokoll 1.3, eine TLS-Verbindung pro Anfrage, vom Runner geöffnet). Die Anfrage läuft im pi des Kontrollprozesses auf dem Orchestrator (`modelRegistry.streamSimple`), das den Schlüssel selbst auflöst. Auf dem PC registriert die Bridge die angebotenen Provider unter ihren eigenen IDs mit einer eigenen Stream-Funktion; Modell-IDs lauten dort wie auf dem Orchestrator.
- **T12.6/2** · offen · Pro Gerät gibt es zwei Stufen: „Eigene Logins“ (ab Werk) oder „Die dieses Orchestrators“. Eine Mischung pro Provider gibt es nicht. Angeboten werden alle verfügbaren Modelle des Orchestrators (Provider mit Login, ohne den `enabledModels`-Bereich), ohne Auswahl pro Gerät.
- **T12.6/3** · erledigt (T14.11) · Kosten: Die Nutzung der letzten Nachricht jeder Anfrage (Preise des Orchestrators) wird pro Gerät und Monat gezählt (`model-usage.json`, Monat in UTC). Die Karte des PCs zeigt den laufenden Monat. Ein Budget oder Limit pro Monat gibt es nicht; die Grenze sind 8 gleichzeitige Anfragen pro Gerät. Seit T14.11 lässt sich pro PC ein Budget pro Monat setzen (Settings › Remote, Feld „Budget pro Monat“, leer für keins). Ist es erreicht, lehnt der Orchestrator weitere Modellanfragen des PCs ab, bis der nächste Monat beginnt oder das Budget steigt (T14.11/2).
- **T12.6/4** · offen · Ein Runner vor Protokoll 1.3 bekommt im Modus „Orchestrator“ keine neue Session (409 mit „Update the runner …“), statt still auf eigene Logins zurückzufallen. Ebenso 409, wenn der Orchestrator kein Modell mit Login hat.
- **T12.6/5** · offen · Umschalten wirkt ab der nächsten Anfrage: Laufende Sessions behalten die registrierten Provider, ihre nächste Anfrage wird mit `not_allowed` abgelehnt („This PC uses its own logins …“). Eine neue Session startet mit dem Standardmodell des Orchestrators, wenn es angeboten ist, sonst mit dem ersten.
- **T12.6/6** · offen · Fortsetzen: pi stellt beim Start das Modell der Session wieder her, bevor die Provider des Orchestrators registriert sind. Die Bridge holt das danach nach (letzter `model_change`, sonst Modell der letzten Antwort, dazu die Denkstufe). Dabei schreibt pi einen neuen `model_change` in die Session.
- **T12.6/7** · offen · Verbindungsabbruch: Eine Anfrage wird nicht fortgesetzt. pi auf dem PC bekommt einen Fehler „Connection lost …“ und wiederholt ihn wie einen Netzfehler des Providers. Ohne Verbindung wartet eine Anfrage auf die nächste (PLAN §7.9).
- **T12.6/8** · offen · WireGuard ohne QR-Code (wie T12.4/9) und ohne fertige Datei für den PC: Der Orchestrator gibt eine Einrichtungszeile `p2w-wg:…` mit öffentlichen Werten aus, `pi2web-runner wireguard setup` schreibt daraus die Datei des PCs mit dessen eigenem Schlüssel (F3). Neu dafür: `pi2web-runner wireguard key|setup`.
- **T12.6/9** · erledigt (T14.11) · Ein Tunnel pro Orchestrator, nur IPv4 (privates Netz /16 bis /29, Vorgabe `10.77.0.0/24`), Endpunkt von Hand eingetragen. Die Datei des Orchestrators (`p2w0.conf` mit seinem privaten Schlüssel) gibt es nur als Download; angezeigt wird nur der öffentliche Schlüssel. Eine Anleitung für Router und Headscale/Tailscale steht nur knapp in der Doku. Seit T14.11 steht die Anleitung in `pi2web/docs/remote-tunnel.md`: Portweiterleitung, DynDNS, Firewall, Start beim Booten, Fehlersuche (CGNAT/DS-Lite, überlappende Netze) und Tailscale/Headscale statt Pi2Webs WireGuard mit einer ACL nur für die Ports des Orchestrators.
- **T12.6/10** · offen · „Pro Gerät“ heißt pro Peer: Ein Peer entsteht aus dem öffentlichen Schlüssel des PCs, auch vor der Kopplung (ein PC außerhalb des LANs koppelt über den Tunnel). Er wird dem Gerät zugeordnet, das sich von seiner Tunneladresse verbindet.
- **T12.6/11** · offen · Remote- und Kopplungs-Listener binden die Tunneladresse zusätzlich, auf denselben Ports. Ist der Tunnel noch nicht oben, wird es alle 30 s erneut versucht. Ein- und Ausschalten von WireGuard bindet bzw. löst nur diese Adresse, LAN-Verbindungen bleiben.
- **T12.6/12** · offen · Nach `wireguard setup` versucht der Runner die Tunneladresse zuerst, dann die LAN-Adressen aus der Kopplung. Abweichend von „LAN zuerst“ für diesen einen PC, damit ein PC außerhalb nicht erst auf die LAN-Adresse wartet.

### T12.7 pi und Runner pflegen
- **T12.7/1** · offen · Die Version des Runners ist die Paketversion plus die ersten 8 Zeichen eines Hashes über den Inhalt (`0.0.0+1a2b3c4d`). So hat jeder Stand eine eigene Version, ohne dass jemand eine Nummer pflegt; ein Update erkennt „schon installiert“ am gleichen Inhalt.
- **T12.7/2** · offen · Die Skripte sind allgemein, nicht pro Gerät: `install-runner.sh` enthält keine Einladung, sie wird als Argument übergeben (`sh install-runner.sh '<Einladung>' --folder <Ordner>`). So bleibt die Prüfsumme für alle PCs gleich und kein Geheimnis steckt in einer heruntergeladenen Datei.
- **T12.7/3** · erledigt (T14.11) · Die Skripte installieren Node.js nicht, sie prüfen nur die Version (≥ 22.19). Der Runner liegt mit seinen Paketen und `zod` als tar.gz im Skript (rund 600 KB) und wird mit Node entpackt und geprüft, nicht mit `curl`. Seit T14.11 nennt `install-runner.sh` ohne passendes Node den Weg je System (Homebrew, NodeSource oder nvm bei apt, dnf, pacman, apk, zypper, sonst nvm oder nodejs.org); installiert wird Node weiter nicht.
- **T12.7/4** · offen · `update-pi.sh` prüft die SHA-256 nur für pi's npm-Paket. Seine Abhängigkeiten löst npm beim Installieren auf, wie bei `npm install -g` (R28). Installiert wird mit `--ignore-scripts`. Die Prüfsumme holt der Orchestrator einmal pro Version mit `npm pack` und merkt sie sich in einer Datei.
- **T12.7/5** · offen · `update-pi.sh` ersetzt nur ein pi, das mit dem `npm` des PCs global installiert wurde; ein anderes (z. B. aus einem Paketmanager) nur mit `--force` von Hand.
- **T12.7/6** · offen · Der Runner aktualisiert sich selbst nur als installierte Kopie (`install-runner.sh`) unter einem Dienst (systemd/launchd setzen `P2W_RUNNER_SERVICE`). Ein von Hand gestarteter Runner lehnt `update-runner` mit `not_allowed` ab; die Karte bietet dann das Skript zum Herunterladen.
- **T12.7/7** · erledigt (T14.11) · Updates werden mit `busy` abgelehnt, solange eine Session auf dem PC läuft, statt sie abzubrechen oder auf ihr Ende zu warten. `pi install`/`update`/`remove` laufen auch neben Sessions; neue Pakete wirken ab der nächsten Session. Seit T14.11 wartet ein Update bis zu 4 Minuten, bis keine Session mehr arbeitet (läuft, startet oder auf eine Antwort wartet); solange startet keine neue. Danach beendet der Runner die untätigen Sessions (sie laufen beim nächsten Prompt weiter) und führt das Skript aus. Arbeiten nach 4 Minuten noch Sessions, lehnt er mit `busy` ab. Das Skript holt er vor dem Warten (der Transfer gilt 5 Minuten).
- **T12.7/8** · offen · Probelauf: Der neue Runner gilt als bestätigt, sobald er einen Orchestrator erreicht (ungekoppelt oder pausiert: sobald er läuft). Endet er vorher oder nach 2 Minuten ohne Bestätigung, startet der Dienst die alte Version, und der Status meldet `failedUpdate`. Ein Neustart nach dem Update geht über Exit-Code 75 und `Restart=on-failure` bzw. `KeepAlive`.
- **T12.7/9** · offen · Paketquellen für `pi install` sind nur `npm:`, `git:`, `https://`, `ssh://`, `git@` und absolute Pfade, nie relative (pi löste sie im Ordner des Runners auf) und nie mit `-` am Anfang. Es geht nur um globale Pakete; `-l` (Projekt) gibt es aus der Ferne nicht. Ausgabe: die letzten 64 KiB, ohne ANSI, höchstens 10 Minuten.
- **T12.7/10** · offen · Die Skripte laufen nicht als root (Abbruch), außer vom Runner selbst (`--from-runner`) oder mit `P2W_RUNNER_ALLOW_ROOT=1` (für Container und Tests).
- **T12.7/11** · offen · Der Schalter „Wartung aus der Ferne“ wird nur mit `pi2web-runner maintenance on|off` gesetzt; der laufende Runner erfährt es über den lokalen Socket (neuer lokaler Befehl `settings`) und meldet den Status neu. `folders add|remove` melden sich jetzt ebenso. Damit ist T12.3/11 erledigt.
- **T12.7/12** · offen · Die Karte eines PCs zeigt die Versionen von Runner und pi gegen die des Orchestrators. Sie ersetzen die bisherige Zeile „Versionen“; die Plattform steht neben der Version des Runners. Ist der PC nicht auf dem Stand, bietet die Karte „Aktualisieren“ (Wartung an, installierte Kopie) oder das passende Skript zum Herunterladen.

### T12.8 E2E Remote
- **T12.8/1** · erledigt (T14.11) · Remote-Sessions bekommen keinen automatischen Titel. Der E2E-Test fand den Fehler: Der Orchestrator startete den einmaligen Titel-Lauf mit einem lokalen pi im Ordner des PCs (`/@remote/…`), den es hier nicht gibt, und mit dem Modell des PCs. Jede Remote-Session schrieb deshalb „pi could not be started“ ins Log. Delegierte Sessions heißen weiter nach ihrer Aufgabe, alle lassen sich umbenennen. Den Titel mit einem Modell des Orchestrators zu erzeugen, hätte für einen PC mit eigenen Logins dessen Text an einen anderen Anbieter geschickt; das bleibt zur Entscheidung offen. Seit T14.11 bekommt eine Remote-Session ihren Titel auf dem PC: Der Orchestrator schickt die erste Nachricht mit `session.title` (Protokoll 1.5), das pi der Session fragt sein eigenes Modell über pi's Modell-Registry, ohne Werkzeuge und ohne Eintrag in der Session. Der Text geht so an keinen anderen Anbieter als die Session selbst (T14.11/1, PLAN E68).
- **T12.8/2** · offen · Beim Koppeln steht die Adresse, über die der PC den Orchestrator erreicht hat, danach an erster Stelle. Erweitert T12.6/12 auf einen PC, der erst den Tunnel einrichtet und dann koppelt: vorher stand dort die LAN-Adresse zuerst, und jeder Verbindungsaufbau wartete bis zu 10 s auf sie. Im LAN ändert sich nichts, dort antwortet die erste Adresse.
- **T12.8/3** · offen · Settings › Remote › WireGuard bietet `p2w0.conf` auch bei laufendem Tunnel zum Herunterladen an, mit dem Befehl zum Übernehmen (`wg syncconf p2w0 <(wg-quick strip ./p2w0.conf)`). Vorher verschwand der Download, sobald der Tunnel lief; ein zweiter PC bekam dann keinen Tunnel, weil die Datei des Orchestrators jeden PC nennen muss. Texte in 4 Sprachen.
- **T12.8/4** · offen · Umgebung des E2E-Tests: Docker mit zwei privilegierten Ubuntu-24.04-Containern. Node.js und pi kommen schreibgeschützt vom Testrechner, der Orchestrator hat zusätzlich das Repo; auf den PC kommt der Runner nur über `install-runner.sh`. WireGuard läuft im Userspace (`wireguard-go`), weil der Kernel einer CI- oder Cloud-Maschine das Modul oft nicht hat. Das Image wird mit dem Netz des Rechners gebaut (apt). Ohne Docker oder pi wird der Test übersprungen.
- **T12.8/5** · offen · Abbruch im E2E-Test: Dem PC wird das Netz genommen (`docker network disconnect`, im WireGuard-Fall das Netz unter dem Tunnel). Der unterbrochene Lauf nutzt das eigene Modell des PCs, ein zweites Mock-Modell auf dem PC. Mit den Modellen des Orchestrators könnte der Lauf während der Trennung nicht weiterlaufen (T12.6: „Connection lost“); die prüft der Test getrennt davon bei bestehender Verbindung.
- **T12.8/6** · offen · Nach dem Wiederverbinden kann die Markierung „getrennt, läuft weiter“ noch 1–2 s stehen bleiben: Der Kanal der Session ist schon zurück, der Kontrollkanal noch nicht, denn jeder verbindet sich mit eigenem Backoff neu. Ergebnisse kommen in der Zeit schon an. Bleibt so; der Test wartet, bis die Markierung verschwindet.
- **T12.8/7** · offen · Der Orchestrator im E2E-Test beendet untätige Sessions nach 15 s (`P2W_IDLE_TIMEOUT_MS`), nicht nach 10 Minuten. Sonst müsste das Update (abgelehnt, solange Sessions laufen, T12.7/7) so lange warten.

## Phase 14: Umsetzung der Durchsicht

### T14.1 Sicherheitsfixes

- **T14.1/1** · offen · Die MCP-Auswahl des Agent-Nodes lädt pi's MCP mit nur den gewählten Servern über `createMcpExtension({ loadConfig })`, einen SDK-Export. pi exportiert `loadMcpConfig` nicht; die Bridge lädt es aus `getPackageDir()/dist/extensions/mcp/config.js`. Fehlt die Datei (spätere pi-Version), startet die Session ohne MCP (fail closed) und meldet das auf stderr; ein Test gegen echtes pi prüft den Weg.
- **T14.1/2** · offen · Außer IMAP und Telegram setzt auch der GitHub-Trigger `publicInput`: Issues, Kommentare und Pull Requests schreiben Fremde. Agenten dahinter arbeiten standardmäßig nur lesend.
- **T14.1/3** · offen · Projekt-Vorgabe der Sandbox: Die Seite schickt ihre Wahl jetzt immer mit, sobald sie die Vorgabe des Projekts kennt, auch „aus“; vorher nur „an“. Ohne Wahl (anderer Client, oder die Seite konnte die Einstellungen nicht lesen) wendet der Server die Vorgabe an. Ist `sandbox.json` unlesbar, startet die Session mit Sandbox und Netz.

### T14.2 Mindestversionen und Verteilung

- **T14.2/1** · offen · Den Proxy aus pi's `httpProxy` nutzt Pi2Web über einen zweiten Start seiner selbst: Node liest `NODE_USE_ENV_PROXY` nur beim Start eines Prozesses. Der erste Prozess reicht dann nur Signale weiter und gibt den Exit-Code des zweiten zurück. Node unterstützt nur http(s)-Proxys; ein SOCKS-Proxy in der Einstellung gilt weiter nur für pi.

### T14.3 Modelle und Login über pi's SDK

- **T14.3/1** · offen · Einen API-Key speichert der Server über pi's API-Key-Login: Er wählt die Methode „API key“, gibt den Schlüssel in pi's verdeckte Frage und llama.cpp's Serveradresse in die Textfrage. Fragt ein Provider mehr (eine Extension mit eigenem Formular), meldet die Seite das mit dem Befehl für ein Terminal; Pi Web schrieb den Schlüssel selbst nach auth.json.
- **T14.3/2** · offen · `POST /api/models/refresh` verlangt einen JSON-Body (`{}` für alle Provider, `{ provider }` für einen); ein leerer Body wird mit 400 abgewiesen.

### T14.4 Sessions

- **T14.4/1** · entschieden (2026-12-06) · Fork ab Nachricht, `/clone`, der Sidebar-Fork und Side-Chats kopieren über pi's `SessionManager` in der Bridge des Kontrollprozesses, nicht über pi's Fork der laufenden Session: `session_before_fork`-Hooks anderer Extensions laufen dabei nicht, und die Session wechselt nicht zur Kopie; die Seite öffnet sie.
- **T14.4/2** · offen · Ein Fork ab der ersten Nachricht legt die Datei der Kopie sofort an (Kopfzeile und die Einträge davor, etwa der Modellwechsel); pi schriebe sie erst mit ihrer ersten Nachricht. Bleibt die Kopie unbenutzt, steht sie als leere Session in der Liste.
- **T14.4/3** · offen · Die Zusammenfassung beim Zweigwechsel ist ein Schalter im Zweig-Navigator, pro Browser gespeichert und standardmäßig aus; pi's `/tree` fragt jedes Mal und bietet eigene Anweisungen für die Zusammenfassung an, Pi2Web nicht.
- **T14.4/4** · offen · Debug-Panel: Der letzte Befehl zählt nur, was die Session ändert; reine Status-Lesebefehle (`get_state`, `get_session_stats`, `get_messages` …), die Seiten und das Panel abfragen, zählen nicht (aus T10.1/10).

### T14.5 Skills, Plugins, MCP

- **T14.5/1** · offen · Der MCP-Test läuft nicht als kurzer pi-Prozess mit `getAllTools()` (so entschieden), sondern in der Bridge des Kontrollprozesses mit pi's eigener `McpServerConnection` (pi's Transporte, OAuth-Speicher, Provider-Tokens), wie `pi mcp list` einen Server verbindet: Ein eigener pi-Prozess je Test brächte keine weiteren Angaben, kostet aber einen Start. pi exportiert die MCP-Laufzeit nicht; sie wird wie der Konfigurationslader aus pi's Paket gelesen. Fehlt sie, scheitert der Test mit diesem Grund.
- **T14.5/2** · offen · `serverInfo` bleibt unerreichbar: pi's Verbindung behält es nicht.
- **T14.5/3** · offen · `hostInactive` kennt nur, was offene lokale Sessions melden (`get_commands`, je 2 s); ohne offene Session gibt es keine Angabe. Sessions im Ordner des Panels gehen vor, sonst die zuletzt gestartete.
- **T14.5/4** · offen · Ist pi's Resolver nicht erreichbar (Bridge fehlt, Fehler), zeigt Settings › MCP die Built-in-Schalter als unbekannt und meldet MCP als „internals-unavailable“; Subagents starten dann ohne MCP und Tool-Suche (fail closed).
- **T14.5/5** · offen · Ein nicht installiertes Paket erkennt Pi2Web daran, dass pi's `listConfiguredPackages()` keinen `installedPath` nennt (pi installiert beim Auflisten nichts nach); seine Skills fehlen dann mit einem Hinweis.
- **T14.5/6** · offen · Findet die CLI-Suche (`npx skills find`) nichts Lesbares, antwortet `/api/skills/search` mit 502 „skills.sh could not be reached“ statt einer leeren Liste.

### T14.6 Subagents

- **T14.6/1** · offen · `max_turns` hält die Bridge des Kindes ein: Nach der letzten erlaubten Runde steuert sie, wenn der Lauf weitergeht, eine Abschluss-Anweisung ein (`pi-web:subagent-turn-limit`); jeden Werkzeugaufruf danach blockiert sie mit pi's `terminate`, sodass pi den Lauf nach diesem Stapel beendet. Ein Lauf, der so endet, heißt `failed` („reached its turn limit (N) without completing the task“), auch mit einem Text in der letzten Antwort.
- **T14.6/2** · offen · Die Nutzung eines Kindes steht zweimal in pi's Dateien: in der Session des Kindes und als `usage`-Eintrag (`kind: "subagent"`) im Elternteil. pi's Session-Summen zählen sie je Session einmal; wer über alle Sessions summiert, zählt sie doppelt. Ein Kind, dessen Elternteil nicht mehr läuft, bucht nichts (bei einem Bericht startet der Elternteil wieder und bucht dann).
- **T14.6/3** · offen · `persist_session` wird gelesen und gespeichert, wirkt aber nicht: Jedes Kind ist eine eigene, dauerhafte Session.
- **T14.6/4** · offen · `inherit_context`: Im `replace`-Modus (nicht Chat-only) folgt der geerbte Kontext dem Profil-Prompt; Pi Web hängte ihn nur an den angehängten Prompt.
- **T14.6/5** · offen · Ein `skills:`-Skill, dessen Datei größer als 256 KB ist, wird nur genannt, nicht eingefügt (Pi Web: ohne Grenze).
- **T14.6/6** · entschieden (2026-12-06) · Eine Alt-Extension `pi-subagents` blendet Pi2Web nicht aus wie Pi Web, sondern warnt: Eine Session mit den eingebauten Subagent-Werkzeugen, deren Ordner sie lädt (pi's Resolver; Paketname mit oder ohne Scope, Ordner- oder Dateiname), zeigt beim Start einen Hinweis mit dem Weg zur Deinstallation. Die Prüfung gilt je Ordner eine Minute; Kinder und Side-Chats prüfen nicht.
- **T14.6/7** · offen · Die `.git`-Freigabe der Sandbox gilt für jede lokale Session in einem verknüpften Worktree, nicht nur für isolierte Subagents (auch für Worktrees aus der Auswahl): Ohne sie kann git dort in der Sandbox nicht committen. Darin sind Hooks und Config so schreibbar wie im `.git` des Projekts selbst.
- **T14.6/8** · offen · Remote-Aufgaben (`remote_task`, T12.5) bekommen weiter das Präfix `Task: `, wenn sie mit `/` beginnen: Auf dem PC übergibt der Runner sie per RPC-`prompt`, nicht über die Bridge des Kindes.

### T14.7 Freigaben und Sandbox

- **T14.7/1** · offen · Eine Regel mit Projekt gilt im Projektordner, darunter und in verknüpften Worktrees des Projekts (git's Haupt-Checkout des Worktrees liegt im Projekt), wörtlich und über Links verglichen. Das Projekt ist ein Ordnerpfad im Textfeld der Regel, wie bei den Sandbox-Ordnern; eine Auswahl der bekannten Projekte gibt es nicht.
- **T14.7/2** · offen · „In dieser Session erlauben“ steht je Session in `<state>/session-permissions/<id>.json`, jeder Aufruf als SHA-256 von Werkzeug und Befehl bzw. Pfad: Die Datei nennt keinen Befehl, die Liste lässt sich nicht ansehen oder einzeln zurücknehmen. Kopien (Fork, Side-Chat, Subagent) erben keine Freigabe. Dateien gelöschter Sessions räumt der Server (und der Runner) beim Start ab, nicht beim Löschen. Der Runner hält es in seinem eigenen Ordner genauso.
- **T14.7/3** · offen · Chat only und ein Extension-Modell: Wählt man es (neue Session, Modellwechsel), sagt die Ablehnung, dass eine Extension es anbietet, wenn eine Session des Ordners mit Extensions oder der Kontrollprozess es kennt; sonst bleibt pi's „Model not found“. Wechselt eine Session mit so einem Modell nach Chat only, lehnt Pi2Web das nicht ab: pi nimmt sein Standardmodell, und die Session meldet beim Start, welches Modell fehlt und welches sie stattdessen nutzt. Diese Meldung kommt auch, wenn das Modell aus models.json gelöscht wurde (ohne Extensions nicht zu unterscheiden).
- **T14.7/4** · offen · T14.7 kommt in mehreren Commits (Freigabe-Regeln, Werkzeuge außerhalb der Sandbox, Sandbox-Pfade und -Ordner, Runner).
- **T14.7/5** · offen · Außerhalb der Sandbox zählen Werkzeuge anderer Extensions und MCP (pi's `mcp`-Werkzeug und `mcp__…`); pi's eigene Built-ins (Code mode, Tool-Suche) und Pi2Webs eigene Werkzeuge (Subagents, Workflows, `remote_task`) nicht, Code-mode-Aufrufe werden einzeln geprüft. Die Nachfrage kommt auch, wenn eine Regel erlaubt oder die Freigabe-Regeln aus sind; Verbieten-Regeln gehen vor. „In dieser Session erlauben“ gibt so ein Werkzeug für die Session frei (es hat keinen Befehl oder Pfad). Auf einem Remote-PC setzt man das mit `pi2web-runner sandbox outside-tools ask|allow` (Vorgabe: fragen); sind seine Freigaben aus, wird nicht gefragt.
- **T14.7/6** · offen · Muster in Settings › Sandbox: `*` und `?` innerhalb eines Pfadteils, kein `**`, der erste Teil ausgeschrieben (`/*/…` abgelehnt); wie in einer Shell trifft ein Muster einen Eintrag mit Punkt nur, wenn sein Teil mit Punkt beginnt. Der Server löst sie bei jedem Einrichten der Sandbox auf seinem Rechner auf, höchstens 50 Treffer je Muster und 100 Ordner insgesamt; ein Remote-Prozess bekommt nur die ausgeschriebenen Pfade. Die Vorschläge sind eine feste Liste von Werkzeug-Ordnern (nvm, Volta, fnm, Bun, Deno, Cargo, rustup, Go, pyenv, `~/.local/bin`, pnpm, SDKMAN), soweit vorhanden, ohne `~/.gitconfig` und `~/.npmrc` (können Tokens enthalten): Git in der Sandbox kennt den Benutzernamen nur, wenn man `~/.gitconfig` selbst freigibt.
- **T14.7/7** · offen · Heikle Orte (`packages/sandbox/src/sensitive.ts`): Shell- und Sitzungs-Startdateien, `~/.gitconfig`, `~/.npmrc`, `~/.ssh`, `~/.gnupg`, Autostart, systemd-Units, `~/.local/bin`, Desktop-Einträge (macOS auch `~/Library/LaunchAgents`) bleiben in jeder Schreib-Freigabe nur lesbar, auch wenn es sie noch nicht gibt. Unter Linux wird dafür der Ordner, der eine fehlende Datei enthalten würde, auf oberster Ebene schreibgeschützt (seine Einträge behalten die Freigabe; bei mehr als 500 Einträgen der ganze Ordner): In einer beschreibbar freigegebenen Home lassen sich direkt in der Home keine neuen Dateien anlegen. macOS sperrt nur die Pfade selbst. Socket-Ordner (`/run`, `/var/run`, `~/.docker`) bleiben in jeder Freigabe verborgen, die sie enthält; eine Freigabe innerhalb eines Socket-Ordners (etwa `/run/user/1000/bus`) bleibt erreichbar, die UI warnt dort weiter. Freigeben geht per Schalter je vorhandenem Ort oder per Pfad oder Muster (`writableSensitive`); die Seite listet nur vorhandene Orte.
- **T14.7/8** · offen · Die eigenen Ordner einer Session stehen mit ihrer Sandbox-Wahl im Session-Eintrag `pi2web:sandbox` (höchstens 20, ausgeschriebene absolute Pfade, keine Muster); sie gelten nur für diese Session, zusätzlich zu Settings › Sandbox, unter denselben Regeln (geschützte Ordner, heikle Orte). Für einen Ordner in beiden zählt der Zugriff der Session. Ein Ein- oder Ausschalten lässt sie stehen, `folders: []` nimmt sie zurück. Kopien (Fork, Side-Chat, Subagent) erben sie mit dem Eintrag, soweit pi ihn mitkopiert. Auf einem Remote-PC gibt es sie nicht (`set_sandbox` bleibt dort 409).
- **T14.7/9** · offen · Die Freigabeliste des Runners kennt keine Muster, keine Projekt-Zuordnung und keine Freigabe heikler Orte (`writableSensitive`); sie gilt für alle Sessions des PCs. Settings › Remote zeigt sie nicht an. Der Runner prüft eingetragene Pfade beim Hinzufügen (vorhanden, über Links aufgelöst); eine von Hand in `runner.json` geschriebene Liste prüft das Schema (absolute Pfade, höchstens 100), eine unlesbare Datei lässt die Sandbox nicht starten.

### T14.9 Plugin-Prozess

- **T14.9/1** · offen · Ein Prozess für alle Workflow-Plugins, auch die gebündelten, nicht einer je Plugin: Ein Absturz beendet die laufenden Nodes aller Plugins. Der Prozess trennt Fehler (Absturz, Endlosschleife, Speicher), er ist keine Sandbox: Er läuft als derselbe Benutzer mit denselben Dateien und demselben Netz, nur ohne Pi2Webs eigene Variablen (`P2W_*`, `PI_WEB_*`) in der Umgebung, wie ein Workflow-Befehl (S13).
- **T14.9/2** · offen · Was die Engine synchron fragt (berechnete Ports und Ausgangsnamen, Webhook-Pfad, -Methoden und -Antwortmodus, `migrate`, `nextRunAt`), ist ein synchroner Aufruf mit 2 s Frist, je Parameter gemerkt (bis 500 Antworten je Typ): Eine Funktion, die für dieselben Parameter anders antwortet, behält ihre erste Antwort. Überschreitet sie die Frist, gelten keine Ports bzw. der Aufruf schlägt fehl, und der Prozess startet neu.
- **T14.9/3** · offen · Statische Daten und Node-Kontext sieht der Plugin-Code als Kopie; der Server übernimmt sie, wenn die Node endet (bei einem Trigger beim Auslösen, bei `setState` und beim Deaktivieren). Stürzt der Prozess dazwischen ab, sind die Änderungen seitdem verloren. Laufende Nodes schlagen mit „The plugin process stopped“ fehl; der Prozess startet nach 1 s wieder (bei wiederholten Abstürzen bis 30 s), lädt die Plugins neu und aktiviert die aktiven Workflows mit Plugin-Typen wieder. Ein Wächter pingt alle 5 s, wer 10 s nicht antwortet, wird beendet. Der Fehlercode eines Plugin-Fehlers bleibt wie vorher nur bei einem `WorkflowError` erhalten.
- **T14.9/4** · offen · Die Test-Fixture `hello-plugin` (Ticker) löst jetzt über `ctx.schedule` aus statt mit einem globalen Zähler; ein Auslösen während `activate()` startet weiterhin nichts. `loader.test.mjs` zählt die ausgelösten Ausführungen.

### T14.10 Code-Node in der OS-Sandbox

- **T14.10/1** · offen · JavaScript läuft je Lauf in einem eigenen Node-Prozess statt in einem Pool von Worker-Threads (auch „Sort“ mit eigener Vergleichsfunktion): Jeder Lauf kostet den Start von Node und der Sandbox (hier rund 50–100 ms). Der Speicher ist über `--max-old-space-size=256` begrenzt, die junge Generation nicht mehr eigens. Der `vm`-Kontext bleibt für n8n's Globale (`$input`, `$()` …), die Grenze ist der Prozess.
- **T14.10/2** · offen · Netz nur mit dem neuen Schalter „Network access“ der Node (Vorgabe aus, wie ein neues Projekt mit Sandbox). Bestehende Code-Nodes, die das Netz brauchten (etwa Python mit `urllib`), müssen ihn einschalten. Ohne Sandbox-Programm wirkt der Schalter nicht.
- **T14.10/3** · offen · Was die Sandbox zeigt: das System nur lesend; ein leerer, eigener Temp-Ordner je Lauf als Arbeitsordner und einziger beschreibbarer Ort; nur lesend die Installation des Interpreters (zwei Ebenen über dem Programm, über Links aufgelöst), die Paketordner von luxon und jmespath und mit `P2W_WORKFLOW_JS_ALLOW` der Modulordner (`P2W_WORKFLOW_JS_MODULES_DIR`, sonst der Arbeitsordner des Servers). Verborgen: Homes, pi's Ordner, Pi2Webs Zustands- und Datenbankordner, Temp-Ordner, `/run`. Die Freigaben aus Settings › Sandbox gelten nicht. Die Umgebung ist die eines Sandbox-Befehls (PATH, HOME, Sprache; Proxy-Variablen nur mit Netz).
- **T14.10/4** · offen · Ohne Sandbox-Programm (Windows, kein bubblewrap, oder es startet nicht, etwa in Docker ohne User-Namespaces) läuft der Code ohne Sandbox in einem eigenen Prozess mit der Umgebung eines Workflow-Befehls (ohne `P2W_*`) und einem leeren Temp-Ordner; die Node zeigt dann einen Hinweis (Warnung). Ob die Sandbox startet, prüft der Server einmal je Prozess. Dieser Weg hat keinen automatischen Test (die Testmaschine hat bubblewrap); er war mit abgeschalteter Sandbox von Hand geprüft, der W3-Test schlägt dann fehl.

### T14.11 Remote

- **T14.11/1** · offen · Der automatische Titel einer Remote-Session entsteht auf dem PC mit dem Modell der laufenden Session (`session.title`, Protokoll 1.5), nicht mit dem eingestellten Titelmodell des Orchestrators (Settings › Sessions): Ein PC mit eigenen Logins zahlt den Titel bei seinem Anbieter, ein PC mit den Modellen des Orchestrators über den Modell-Proxy (zählt zur Nutzung und zum Budget des PCs). Ein Runner vor 1.5 gibt keinen Titel (Warnung im Log, die Session bleibt unbenannt); der Titel wird höchstens 110 s abgewartet.
- **T14.11/2** · offen · Das Monatsbudget gilt in der Preiseinheit von pi's Modell-Liste (USD) und für den Kalendermonat in UTC. Geprüft wird bei jeder neuen Modellanfrage: Ein laufender Aufruf läuft zu Ende, gleichzeitige Aufrufe (bis 8) können das Budget um ihre Kosten überschreiten. Die Ablehnung (`not_allowed`) nennt das Budget und wird von pi nicht wiederholt. Das Budget bleibt stehen, wenn der PC zurück auf eigene Logins geht, und verschwindet beim Widerruf. Das Feld erscheint im Modus „Modelle des Orchestrators“ oder wenn ein Budget gesetzt ist; Änderungen stehen im Audit-Log (`device.budget`).
- **T14.11/3** · offen · Werkzeuge und Sandbox einer Remote-Session: Umschalten geht nur bei laufender Session und nicht während eines Laufs. „Nur Chat“ (keine Werkzeuge) ist auf dem PC ein leerer Werkzeug-Pin, kein Neustart ohne Extensions, Skills und MCP wie hier. Eigene Sandbox-Ordner einer Session und „als Projektvorgabe speichern“ gibt es für Remote-Sessions nicht; die Ordner kommen aus der Freigabeliste des PCs (E48), das Menü blendet beides aus. Eine neue Remote-Session startet mit der Vorgabe des PCs, die Wahl im Composer gilt erst danach. Ein Runner vor 1.5 zeigt weiter nur an, was der PC verlangt, und ändert nichts (409 mit Hinweis auf das Update). Jede Änderung steht im Audit-Log des PCs (`session.tools`, `session.sandbox`).
