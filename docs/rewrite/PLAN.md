# Plan: Neuaufbau auf dem System-pi, mit der bestehenden UI

Stand 2026-12-01. Arbeitsdokument. Die Projektdoku des neuen Projekts wird englisch.

Zugehörige Dokumente:
- REVIEW.md (nicht im Repo, beim Nutzer): Befunde, die der Neuaufbau beheben muss (S1–S13, W1–W4, B1–B10).
- [TASKS.md](TASKS.md): die Schritte, nacheinander abzuarbeiten.

## 1. Ziel

**Name:** **Pi2Web (P2W)**. npm-Paket und Befehl `pi2web`, Umgebungsvariablen mit Präfix `P2W_`.

**Ort:** Das neue Projekt entsteht in diesem Repo im Unterordner **`pi2web/`**. Der alte Code in der Wurzel bleibt bis zur Umstellung (T11.4) unverändert daneben und dient als Quelle zum Kopieren und als Referenz. `pi2web/` hat eigene `package.json`, eigenes Lockfile, eigene Checks und einen eigenen CI-Workflow. Die Wurzel-Werkzeuge ignorieren `pi2web/`.

**Übernehmen:**
- Die fertige UI aus diesem Repo: Pi-Web-Oberfläche, Design-Layer und Workflow-Editor.
- Das Workflow-System aus Branch `ccr-bc3c3c42-ecjjxh`, plus den Design-Fix `d7ed4dc` aus `ccr-c0092c00-tk27m9`.

**Ersetzen:** den Server darunter.

| Heute | Neu |
| --- | --- |
| Next.js (App Router, API-Routen, `proxy.ts`) | **Hono** auf **Node.js 22** (`@hono/node-server`), **Zod** an jeder Grenze |
| Next-Seiten | **Vite + React** SPA, dieselben Komponenten |
| pi-SDK 1.7.0 im Webserver-Prozess | **System-`pi`** als Kindprozess `pi --mode rpc` pro Session |
| Zugriffe auf pi-Interna (`lib/pi-sdk-internals.ts`) | pi's CLI-Befehle (`pi auth`, `pi install`, `pi mcp`, `pi --export`) und dokumentierte Dateien |
| Pi-Web-Extras im Serverprozess (Subagents, Side-Chats) | **Bridge**: eine mitgelieferte pi-Extension, nur öffentliche Extension-API |

Plattformen: Linux und macOS.

**Positionierung:** die sichere, nachprüfbare Kommandozentrale für pi, mit Workflows. Neue Unterscheidungsmerkmale gegenüber den anderen Web-UIs für pi:

1. Prozess-Isolation pro Session.
2. Optionale OS-Sandbox pro Session (bubblewrap unter Linux, `sandbox-exec` unter macOS).
3. Freigabe-Regeln für Werkzeugaufrufe: erlauben, nachfragen oder verbieten.
4. Sicher ab Werk (Token-Login, fail closed).
5. Ein Zeilenbudget pro Modul, das die CI prüft.

## 2. Leitprinzip: Der API-Vertrag bleibt

Die UI ruft heute etwa 116 `/api/*`-Routen auf, davon 46 für Workflows. Pfade und JSON-Formen bleiben gleich, damit die Komponenten fast unverändert übernommen werden können. Für jede Route gilt:

- Sie wird in Hono nachgebaut, mit einem Zod-Schema für Eingabe und Antwort.
- Dahinter steht statt des In-Prozess-SDK der RPC-Client, die pi-CLI oder ein Dateizugriff.
- Was sich ändern muss (z. B. Sicherheitsfixes), wird in `pi2web/docs/api-contract.md` notiert.

Auch das Event-Format bleibt: Das SSE-Stream-Format (`/api/agent/[id]/events`) sind pi's Session-Events, und `pi --mode rpc` liefert dieselben Events (`docs/json.md` im pi-Paket). `hooks/useAgentSession.ts` sollte daher weitgehend unverändert laufen. Das prüft Task T3.1 als Erstes.

Gering ist der Anpassungsbedarf in der UI:
- Nur 9 Client-Dateien importieren `next/*` (`link`, `navigation`, `dynamic`, `image`, `font`).
- Vier Dateien importieren aus pi: drei nur Typen, dazu `parseStreamingJson`.

## 3. Architektur

```
pi2web/
  packages/
    pi-rpc/       JSONL-Client für `pi --mode rpc` (keine Abhängigkeiten außer zod)
    server/       Hono-App: Auth, Sicherheit, SSE, Prozessverwaltung, Modul-Registry
    shared/       reine Funktionen für Browser und Server (Anzeige-Regeln, Formate); kein `node:*`, kein Netz, keine Geheimnisse
    session-files/ pi's Session-Dateien lesen (Node), für die Module chat und sessions; nur lesen, nie schreiben
    web/          Vite-SPA: übernommene Komponenten, Hooks, CSS, Design, i18n
    bridge/       pi-Extension: Tree-Navigation, Subagents, Side-Chats, Tool-Freigabe, Workflow-Tools
  modules/        Server-Seite je Bereich, jedes mit routes.ts, service.ts, schemas.ts, Tests
    chat/  sessions/  files/  git/  settings/  notify/  workflows/
```

**Laufzeitbild:**

```
Browser ──HTTPS/HTTP──> Hono (127.0.0.1:30141, Token/Passwort)
                          ├─ pro Session: pi --mode rpc --session <datei> [--extension bridge] [Sandbox]
                          ├─ Kontrollprozess: pi --mode rpc --no-session (Modell-Liste, Befehle)
                          └─ Bridge-Kanal: Unix-Socket + Geheimnis pro Prozess (Extension ↔ Server)
Internet ──> Öffentlicher Listener (eigener Port, nur wenn Workflows mit Webhook/Form/Chat aktiv)
```

**Technische Festlegungen (T0.2):**
- Node führt die TypeScript-Quellen direkt aus (Type Stripping, Node ≥ 22.19). Deshalb nur „erasable“ Syntax (`erasableSyntaxOnly`), relative Importe mit `.ts`-Endung, kein Build-Schritt in der Entwicklung. Für das npm-Paket baut T11.2 nach `dist/` (Node strippt keine Typen in `node_modules`).
- Tests: `node:test`, als `*.test.ts` neben dem Code.
- Werkzeuge: TypeScript 6.0 (typescript-eslint unterstützt 7.x noch nicht), ESLint 10 mit typescript-eslint `strict`.

**Regeln für jeden Code:**
- **Alles liegt in `pi2web/`** (Vorgabe des Nutzers, 2026-12-01). Aus dem alten Code wird nur kopiert; nichts außerhalb von `pi2web/` wird zur Laufzeit, beim Bauen oder in Tests verwendet. Geprüft, indem `pi2web/` allein an einen anderen Ort kopiert, installiert, gebaut und getestet wird. Außerhalb liegen nur der CI-Workflow (GitHub liest ihn nur aus der Repo-Wurzel) und diese Planungsdokumente.
- **Eine TypeScript-Version für alle Pakete, die neueste** (derzeit 6.0.3). Übernommene Tests werden angepasst, nicht der Compiler.
- **So wenige Abhängigkeiten wie möglich.** Jede steht mit Begründung in `pi2web/docs/dependencies.md`; was wenige Zeilen eigener Code leisten, bekommt kein Paket.
- Dateien höchstens ~400 Zeilen. Übernommene längere UI-Dateien stehen in `tools/loc-baseline.json` und dürfen nur schrumpfen (bestätigt 2026-12-01).
- Module importieren einander nicht, nur `packages/*`. Was zwei Module brauchen, kommt in ein Paket (entschieden 2026-12-01, siehe §8 E1).
- **Entkopplung von Pi Web:** Pi2Web übernimmt nur einzelne Teile; was übernommen wird, gehört danach Pi2Web und wird nicht mit Pi Web synchron gehalten.
- Jede Route mit Zod-Schema.
- Kein `String(error)` an den Client.
- Kurze Kommentare (das Warum).

## 4. Sicherheit (Pflicht in jeder Phase)

| Befund | Umsetzung im Neuaufbau |
| --- | --- |
| S1, S2 | Zufallstoken als Standard, Passwort optional, kein Netzwerk-Bind ohne Auth, Docker fail closed |
| S3 | Export und fremde HTML-Dokumente immer mit `Content-Security-Policy: sandbox` |
| S4 | Seiten-CSP für die SPA; Remote-Bilder nur auf Klick |
| S5 | Git immer gehärtet (`core.fsmonitor=false`, `hooksPath=/dev/null`, `--no-ext-diff --no-textconv`; dazu Filtertreiber des Repos, umgesetzt in T5.2, §8 E19) |
| S6 | pi und Extensions nur in Kindprozessen; das Server-Geheimnis ist ein eigener Zufallsschlüssel, nicht das Passwort |
| S7 | Datei-Freigaben ehrlich dokumentiert, Code vereinfacht (umgesetzt in T5.1, §8 E18) |
| S8 | Exakte Versionen, Lockfile, Actions per SHA, Dependabot, `skills@<version>` mit `--` |
| S9–S13 | Server-Schlüssel mit Rotation, kurze Fehlertexte, Push-Endpunkte begrenzt, bereinigte Umgebung für Kindprozesse |
| W1, W2 | Öffentlicher Listener getrennt; Agent-Nodes hinter öffentlichen Triggern standardmäßig Read-only/Chat-only |
| W3, W4 | Code-Node und fremde Workflow-Plugins in eigenen Prozessen oder klar als vertrauenswürdig markiert |

**Sicherheitsprüfung jeder Entscheidung (Vorgabe des Nutzers, 2026-12-01).** Jede Architektur- und Entwurfsentscheidung wird vor der Umsetzung sicherheitskritisch hinterfragt und mit ihrer Prüfung in §8 eingetragen: Welche Vertrauensgrenze berührt sie, welche Eingaben kommen von wem, was passiert bei bösartiger, kaputter oder riesiger Eingabe, was bei einem Fehler (fail closed?), welche Rechte bekommt wer. Gilt besonders für die Orchestrator-Bedienung (§6), die volle Kontrolle über Agenten gibt.

## 5. Bekannte Lücken und Risiken (in Phase 1 prüfen)

| Thema | Risiko | Weg |
| --- | --- | --- |
| Speicher pro Session-Prozess | Viele offene Sessions | Messen (T1.6), Idle-Abschaltung, Limit |
| `navigate_tree` fehlt im RPC | „Edit from here“ | Bridge-Befehl über `ctx.navigateTree()`, per Prototyp bestätigt (T1.6). Umgesetzt (T7.2, §8 E31). |
| `ctx.ui.custom()` in RPC nicht unterstützt | Pi Web zeigt solche TUI-Komponenten heute als Text mit Tastatureingabe; mit RPC fehlen sie | Gemessen in T1.6: echte Lücke. Vorschlag an pi (Entwurf: `pi2web/docs/proposals/rpc-custom-ui.md`), bis dahin dokumentieren. Entschieden 2026-12-01: Architektur bleibt |
| Speicher pro Session | ~100 MB je offener Session (T1.6) | Idle-Abschaltung 10 min, Limit 20, LRU-Verdrängung |
| OAuth-Login über `pi auth` | Gerätecode/URL aus der CLI lesen | Geprüft in T6.2 (2026-12-02): `pi auth login` braucht ein Terminal (Pseudo-Terminal über `script` geht), eine Provider-Liste mit Namen und Login-Art fehlt in CLI und RPC. **Entschieden:** T6.2 nach T7.1, Liste über die Bridge (`ctx.modelRegistry`); Vorschlag an pi: `pi2web/docs/proposals/cli-auth-json.md` Umgesetzt (T6.2, §8 E30). |
| MCP-Sign-in, -Test, Code-Mode-Status | Heute über SDK-Interna | `pi mcp …`-Befehle; Lücken als Feature-Requests an pi |
| Workflow-Agent und Builder nutzen In-Prozess-Extensions | Rückkanal zum Server | Bridge-Kanal (T7.1) |
| Session-Liste ohne SDK | Format-Drift | Eigener Leser nach `docs/session-format.md`, Test gegen echte pi-Dateien |
| Argument-Vervollständigung von Extension-Befehlen | pi gibt `getArgumentCompletions` weder über RPC noch über die Extension-API heraus; auch die Bridge kommt nicht heran | **Bestätigte Abweichung (2026-12-01):** bis pi es anbietet keine Vorschläge, Befehle mit Argumenten funktionieren. Vorschlag an pi: `pi2web/docs/proposals/rpc-argument-completions.md` |
| Dialog in `session_start` (pi 1.7) | pi liest stdin erst nach `session_start`; eine Antwort beendet pi | **Bestätigt (2026-12-01):** Start scheitert sofort mit Begründung, Dialoge mit `timeout` werden abgewartet. Fehlerbericht: `pi2web/docs/proposals/rpc-session-start-dialogs.md` |
| Über RPC nicht erreichbar (T3.5) | Provider-Anzeigenamen, Projekt-`settings.json`, pi's Modell-Ladefehler, System-Prompt | T6.1: Projekt-Einstellungen (nur vertraute Ordner) und Ladefehler aus den Dateien, Namen aus models.json; die Namen eingebauter Provider bleiben IDs (offen zur Bestätigung). System-Prompt: über die Bridge (`ctx.getSystemPrompt()`, umgesetzt in T7.1) |
| Fork und Clone über RPC (T4.3) | pi's `fork`/`clone` schalten den Prozess auf die Kopie um und brechen einen laufenden Lauf ab; RPC kann pi's Blatt nicht bewegen; Side-Chats brauchen die Bridge | **Abweichungen, offen zur Bestätigung (2026-12-01):** Fork ab Nachricht und `/clone` während eines Laufs abgelehnt (Pi Web ließ den Lauf weiterlaufen); der Sidebar-Fork kopiert mit `pi --fork` die ganze Datei samt aller Zweige statt nur des aktuellen; `/clone` nur auf dem Zweig, auf dem pi steht; „Edit from here“ und das Weiterschreiben eines anderen Zweigs bis T7.2 aus (Zweige ansehen und von dort forken geht; mit T7.2 freigeschaltet); Side-Chat (`{ side: true }`) erst mit T7.3 (umgesetzt, §8 E32) |
| Cookies gelten für alle Ports eines Hosts | Ein vom Agenten gestarteter Dev-Server auf `localhost:3000` bekommt das Session-Cookie, wenn der Browser ihn aufruft | Ohne Sandbox ohnehin gleiche Rechte; mit Sandbox (T8.1) Netzwerk-Isolation, sonst wäre das ein Ausbruch |

## 6. Funktionsabdeckung (nichts geht verloren)

| Funktion heute | Task |
| --- | --- |
| Chat, Streaming, Steer/Follow-up, Abort, Queue-Modi, `!`-Bash, Bilder, `@`/`#` | T3.1, T3.4 |
| Slash-Befehle inkl. `/compact` (immer sichtbar), Extension-Befehle mit Argumenten (Vervollständigung erst, wenn pi sie anbietet, §5) | T3.2 |
| Extension-Dialoge, Widgets, Statuszeile | T3.3 |
| Modell/Reasoning, Kontext und Kosten | T3.5 |
| Transkript-Rendering (Markdown, Mermaid, KaTeX, SVG, Tool-Karten, Code-Mode-Ansicht) | T2.1 (übernommen) |
| Session-Liste, Suche, Pins, Archiv, Projekte, Umbenennen, Löschen; Auto-Name wird automatischer Titel beim Start (Entscheidung 2026-12-01) | T4.1, T4.2 |
| Fork, Clone, Baum, Branch-Navigator, Edit-from-here | T4.3, T7.2 |
| Export | T4.4 |
| Dateibaum, Vorschauen, Upload (auch Ordner), Neu/Umbenennen/Verschieben/Löschen, Live-Refresh | T5.1 |
| Git-Status/-Diff, Worktrees | T5.2 |
| Terminal | entfällt (Entscheidung 2026-12-01) |
| Projektwahl, Projekt-Trust, Im Dateimanager öffnen | T5.4 |
| Modelle, models.json-Editor, Kataloge, Modell-Test | T6.1 |
| API-Keys, OAuth-Login, Provider-Nutzung | T6.2 |
| Skills, Plugins, Updates | T6.3, T6.4 |
| MCP (Formulare, Import, Test, Sign-in, Exposure, Code mode) | T6.5 |
| Proxy, Queue-Modi, Hinweise, Tool-Presets, Chat only, PowerShell entfällt (nur Linux/macOS) | T6.6, T7.4 |
| Subagents, Agents-Streifen, Side-Chats | T7.3 (umgesetzt, §8 E32, E33; Abweichungen in TASKS T7.3) |
| Push, PWA, Ton, Debug-Panel | T10.1 |
| Themes, Design-Layer, Schriften, i18n | T2.1, T10.2 |
| Workflows P0–P7 (Editor, Engine, Trigger, Code, Plugins, Hosted Forms/Chat, Insights, Evaluations, Vorlagen, Build with pi) | T9.1–T9.6 |
| **Neu:** Werkzeug-Freigabe, Session-Sandbox, Token-Login | T7.4 (umgesetzt, §8 E34, E35), T8.1 (umgesetzt, §8 E36, E37), T1.3 |
| **Neu: Orchestrator-Bedienung**, vollständig mit UI; nichts darf fehlen (Vorgabe des Nutzers, 2026-12-01) | Wird parallel im Plan ergänzt; Tasks folgen. Bis dahin hält jede Entscheidung Platz dafür frei: Agenten-Steuerung nur über den Server mit Auth, Freigaben und Protokoll; kein Weg an §4 vorbei |
| **Neu:** Remote-Runner (andere PCs an einen Orchestrator anschließen, §7) | T12.0–T12.8 |

## 7. Remote-Runner: pi auf anderen PCs an einen Pi2Web-Orchestrator anschließen

Stand 2026-12-01. Entwurf, wird mit den Antworten des Nutzers fortgeschrieben (offene Fragen in 7.11).

### 7.1 Ziel

Auf einem anderen PC laufen pi und ein Pi2Web-Paket für pi. Dieser **Remote-PC** schließt sich einem **Orchestrator** an. Jede Pi2Web-Installation kann Orchestrator werden, mit einer Einstellung in den Settings (Standard: aus).

Der Orchestrator kann mit einem angeschlossenen Remote-PC:
1. **Sessions im UI steuern:** Remote-Sessions erscheinen in der Sidebar unter dem Namen des PCs und verhalten sich wie lokale: Chat, Streaming, Abbruch, Steer/Follow-up, Extension-Dialoge, Modellwahl.
2. **Aufgaben delegieren:** Eine Session oder ein Workflow auf dem Orchestrator gibt eine Aufgabe an einen benannten Remote-PC (Tool `remote_task`, Workflow-Node „Remote agent“).
3. **Überwachen und Chats lesen:** laufende und vergangene Sessions des Remote-PCs sehen, durchsuchen und Benachrichtigungen bekommen.
4. **Dateien und Git:** Dateibaum, Vorschauen, Upload, Git-Status/-Diff und Worktrees des Remote-PCs wie bei einem lokalen Projekt. Ein Terminal gibt es nicht (Pi2Web hat keins mehr).

Entschieden mit dem Nutzer (2026-12-01):

| Frage | Entscheidung |
| --- | --- |
| Kopplung pro Remote-PC | **Genau ein Orchestrator.** Keine Mehrfachkopplung; ein neuer Orchestrator erst nach `unpair`. |
| Umfang | **Alles wie lokal** (Sessions, Delegation, Überwachung, Dateibaum, Git), **ohne Terminal.** |
| Plattformen | **Linux und macOS**, kein Windows (wie Pi2Web selbst). |
| Startmodell | **Nur Runner/Daemon.** Auf dem Remote-PC läuft ein Dienst; der Orchestrator startet und beendet dort Sessions. Niemand muss am Remote-PC sitzen. |
| Basis | **Eigenbau**, Ideen aus bestehenden Paketen übernehmen (7.2). Passt zu den Regeln aus Abschnitt 3 (wenige Abhängigkeiten, Zod, alles in `pi2web/`). |
| Verbindung | **Höchste Sicherheit.** Der Remote-PC baut ohne Freigabe des Orchestrators keine Verbindung auf. **LAN zuerst**, WireGuard als Option für Rechner außerhalb des LANs. |
| Kopplung | **Einladung vom Orchestrator** mit Prüfcode, danach mTLS mit Gerätezertifikat (7.4). **Keine automatische Suche im LAN** (kein mDNS): ein Remote-PC kommt nur über eine Einladung hinzu. |
| pi auf dem Remote-PC pflegen | **Ja, über pi's CLI** (7.8). Was pi's CLI nicht abdeckt (pi selbst, Node, der Runner), erzeugt der Orchestrator als Bash-Skript zum Kopieren und Ausführen auf dem Remote-PC. |
| Arbeitsordner | **Liste beim Koppeln:** Auf dem Remote-PC wird eine Liste erlaubter Ordner festgelegt; nur die lokale Konfiguration kann sie ändern (7.4). |
| Sichtbarkeit am Remote-PC | **Status und Protokoll:** `pi2web-runner status` zeigt die laufenden Sessions, das lokale Audit-Protokoll hält alles fest; keine Desktop-Benachrichtigungen. |
| Verbindungsabbruch | **Kein Problem:** Der Runner arbeitet die laufende Aufgabe zu Ende, verbindet sich neu und berichtet dann an den Orchestrator (7.9). |
| Rechte | **Volle Rechte möglich, aber nicht ab Werk:** Werkzeug-Freigaben (T7.4) und Sandbox (T8.1) sind pro Remote-PC einschaltbar und **standardmäßig an**. Volle Rechte (alles, was der Benutzer des Runners darf) schaltet man bewusst pro Gerät ein. |
| LLM-Zugangsdaten | **Pro Remote-PC wählbar:** eigene pi-Logins des Remote-PCs oder Modelle des Orchestrators (7.6). |
| WireGuard | **Vorhandenes WireGuard nutzen:** Pi2Web erzeugt Schlüssel und Konfiguration, den Tunnel baut System-WireGuard. Pi2Web braucht kein root. |

### 7.2 Bestehende Pakete (Recherche 2026-12-01)

Kein offizielles Paket von earendil-works. Die Community-Pakete sind alle MIT-lizenziert, aber jung (Versionen 0.x). Wir übernehmen Ideen, keinen Code als Abhängigkeit.

| Paket | Modell | Was wir übernehmen |
| --- | --- | --- |
| [pi-tower](https://github.com/iamken1204/pi-tower) (npm 0.3.0, 2026-08) | Runner wählt sich per WSS **ausgehend** beim Tower ein, startet pro Session `pi --mode rpc` und leitet die RPC-JSONL-Frames 1:1 durch. Eine interaktive pi-Session nutzt die Runner über die Tools `runner_list`/`runner_task`. Ein geteiltes Token. | **Grundarchitektur:** Kontrollkanal plus ein Datenkanal pro Session, RPC-Frames unverändert durchreichen, Runner per Name adressieren, Delegation als Tool. Nicht übernehmen: geteiltes Token, Tower als dritte Partei. |
| [@mipsel64/pi-remote-control](https://github.com/mipsel64/pi-remote-control) (0.1.10, 2026-10) | Extension hängt eine laufende Session per `/rc` an einen eigenen Server (`prc`) an; Web-UI, Push. | Statusanzeige im Footer, Wiederverbinden mit Backoff, Hinweis „Zugriff wie SSH behandeln“. |
| [bkiu/pi-config](https://github.com/bkiu/pi-config) (`remote-control.ts`) | Extension als ausgehender WS-Client zu einem zentralen Server, Token pro Maschine; spiegelt `ctx.ui.select/confirm/input`, lokale und entfernte Antwort laufen um die Wette. | Dialog-Spiegelung (für uns schon über RPC gelöst, T3.3), Token pro Maschine statt geteiltem Geheimnis. |
| [Xpropel/Pi-Remote](https://github.com/Xpropel/Pi-Remote) | Extension streamt Session-Events an ein Relay; getrennte Zugangsdaten für Extension- und Viewer-Kanal, optional Ed25519-Geräteschlüssel und QR-Pairing. | Getrennte Rollen und Schlüssel je Kanal, Geräteschlüssel, Pfad-Käfig für Dateizugriffe. |
| [agent-remote](https://github.com/lanyi1998/agent-remote) (Go) | Reverse-Modus: Worker auf dem Ziel hält eine ausgehende WebSocket-Verbindung zu einem Gateway; ersetzt `read`/`bash`/`edit`/`write`. | Ausgehender Worker mit Auto-Reconnect, benannte Ziele. Nicht übernehmen: eigene Krypto über einem Token (wir nutzen TLS 1.3 + mTLS). |
| [pi-remote-agent](https://github.com/amanasmuei/pi-remote-agent), [pi-multi-agent-collaboration](https://github.com/DrOlu/pi-multi-agent-collaboration) | Delegation an andere pi-Instanzen (Tailscale bzw. WebSocket mit signierten Umschlägen). | Tool-Form der Delegation (`ask_remote_agent`), Heartbeat. |
| [@liuscraft/pi-remote](https://github.com/LiusCraft/pi-desktop), [remote-pi](https://github.com/jacobaraujo7/remote_pi), [remote-pi-ext](https://github.com/JC1DA/pi-cockpit), [@ifi/pi-remote-tailscale](https://github.com/ifiokjr/oh-pi), [pi-ssh-remote](https://github.com/petrichor20211/pi-ssh-remote) | Remote-PC lauscht (HTTP/SSE, oft ohne TLS), Relay mit Handy-App, Tailscale-Freigabe oder SSH-Arbeitsverzeichnis. | Protokollversion beim Verbinden vergleichen und bei Abweichung klar sagen, welche Seite zu aktualisieren ist (pi-remote). Ein lauschender Port auf dem Remote-PC passt nicht zu „keine Verbindung ohne Freigabe“. |

Die pi.dev-Paketseiten waren aus der Sandbox nicht erreichbar; die Angaben stammen aus den GitHub-READMEs und der npm-Registry. Vor der Umsetzung (T12.0) die Quellen von pi-tower und bkiu/pi-config lesen.

### 7.3 Architektur

Pi2Web startet lokal schon pro Session `pi --mode rpc` mit der Bridge-Extension (Abschnitt 3). Der Remote-Runner macht auf dem Remote-PC genau das und reicht die RPC-Frames über eine gesicherte Verbindung an den Orchestrator. Der Session-Adapter (T3.1) behandelt eine Remote-Session dann wie eine lokale; UI, Event-Format und API-Vertrag bleiben gleich.

```
Orchestrator (Pi2Web, Settings: Orchestrator-Modus an)
  ├─ Admin-UI (127.0.0.1:30141, wie bisher)
  └─ Remote-Listener (eigener Port, TLS 1.3 + mTLS, nur LAN- oder WireGuard-Adresse)
          ▲
          │ ausgehend vom Remote-PC, nur zur gepinnten Orchestrator-Adresse
          │ Kontrollkanal + ein Datenkanal pro Session (RPC-JSONL unverändert)
          │
Remote-PC: pi2web-runner (Dienst, systemd/launchd, normaler Benutzer)
  ├─ pi --mode rpc --session <datei> --extension <bridge>   × N
  ├─ Session-Leser (~/.pi/agent/sessions, nur lesend)
  ├─ Datei- und Git-Dienst (dieselben Funktionen wie lokal, Git gehärtet wie S5)
  ├─ Sandbox und Werkzeug-Freigabe (dieselben wie lokal, ab Werk an)
  └─ lokale Konfiguration: Orchestrator-Pin, Gerätezertifikat, Pausenschalter
```

**Pakete in `pi2web/`:**
- `packages/remote-protocol/`: Nachrichten des Kontroll- und Datenkanals als Zod-Schemas, Protokollversion. Keine Abhängigkeiten außer zod.
- `packages/runner/`: der Dienst auf dem Remote-PC. Nutzt `packages/pi-rpc` und die Bridge. Als npm-Paket mit Befehl `pi2web-runner` (pair, start, status, pause, unpair).
- Das Paket bringt die Bridge als pi-Extension mit und lässt sich mit `pi install npm:<paket>` installieren, damit `pi` auf dem Remote-PC auch ohne Runner einen Befehl `/p2w` (Status, Kopplung anzeigen) hat.
- `modules/remote/`: Server-Seite im Orchestrator: Listener, Geräteliste, Einladungen, Weiterleitung in den Session-Adapter, Tool `remote_task` (über die Bridge der Orchestrator-Sessions), Workflow-Node.

**Folge für frühere Tasks:** Module dürfen einander nicht importieren, nur `packages/*` (Abschnitt 3). Damit der Runner Dateizugriff, gehärtetes Git und den Sandbox-Start wiederverwenden kann, gehört deren Kern in Pakete unter `packages/`, nicht in `modules/files`, `modules/git` oder den Server (vermerkt in T5.1, T5.2, T8.1).

**Transport:** WebSocket über TLS 1.3 (Node `tls`/`https` und die WebSocket-Implementierung von Node 22, falls ausreichend; sonst eine Abhängigkeit mit Begründung in `docs/dependencies.md`). Der Runner verbindet sich immer ausgehend, damit der Remote-PC keinen offenen Port braucht. Heartbeat, Wiederverbinden mit Backoff; Verhalten bei Verbindungsabbruch in 7.9.

### 7.4 Sicherheit und Kopplung

Grundsatz: **Der Runner verbindet sich nur mit einem Orchestrator, der ihn eingeladen und bestätigt hat, und nur über einen Kanal, dessen Schlüssel beide Seiten kennen.**

1. **Orchestrator-CA:** Beim Einschalten des Orchestrator-Modus erzeugt Pi2Web eine eigene CA und ein Server-Zertifikat für den Remote-Listener. Private Schlüssel nur auf dem Orchestrator, Dateirechte 0600.
2. **Einladung:** Der Admin erzeugt in Settings › Remote eine Einladung: Orchestrator-Adresse(n), SHA-256-Fingerprint des CA-Zertifikats, Einmal-Code, Ablauf nach höchstens 10 Minuten. Als Text und QR-Code. Eine Einladung gilt für genau einen PC.
3. **Kopplung:** `pi2web-runner pair <einladung>` erzeugt auf dem Remote-PC ein eigenes Schlüsselpaar (verlässt den PC nie), verbindet sich mit dem gepinnten Fingerprint und sendet eine Zertifikatsanfrage mit dem Einmal-Code. Beide Seiten zeigen einen kurzen **Prüfcode** (aus beiden Schlüsseln abgeleitet). Erst wenn der Admin im Orchestrator bestätigt, signiert die CA ein Gerätezertifikat.
4. **Betrieb:** Jede Verbindung danach mit mTLS (Gerätezertifikat gegen Orchestrator-CA, Server gegen den gepinnten Fingerprint). Keine Passwörter oder geteilten Tokens. Ohne gültiges Gerätezertifikat nimmt der Listener nur Kopplungsanfragen zu offenen Einladungen an.
5. **Widerruf und Rotation:** Geräte einzeln sperren (Sperrliste, offene Verbindungen sofort trennen), Zertifikate mit begrenzter Laufzeit und automatischer Erneuerung über den bestehenden Kanal, CA-Rotation mit Übergangszeit.
6. **Lokale Hoheit:** Auch bei vollen Rechten kann der Benutzer des Remote-PCs jederzeit `pi2web-runner pause` oder `unpair` ausführen; der Runner trennt dann sofort und verbindet sich nicht neu.
7. **Erlaubte Ordner:** Beim Koppeln (und nur in der lokalen Konfiguration änderbar) legt der Remote-PC fest, in welchen Ordnern Sessions starten und welche Ordner Dateibaum und Git zeigen. Der Orchestrator sieht und wählt nur diese. Grenze ehrlich benannt: Das begrenzt, wo gearbeitet wird, nicht was ein Agent mit `bash` erreicht; dafür bräuchte es die Sandbox (T8.1).
8. **Netz:** Der Remote-Listener bindet standardmäßig nur an eine gewählte LAN- oder WireGuard-Adresse, nie an `0.0.0.0` ohne ausdrückliche Bestätigung. Er ist vom Admin-UI und vom öffentlichen Workflow-Listener (T9.4) getrennt und nimmt keine Browser-Cookies an.
9. **Protokoll:** Jede Nachricht wird gegen das Zod-Schema geprüft; Größenlimits und Rate-Limits pro Gerät; Protokollversion beim Verbindungsaufbau.
10. **Audit:** Kopplung, Sessions, Prompts, Tool-Aufrufe und Trennungen werden auf beiden Seiten protokolliert.
11. **Folge der Fernsteuerung:** Wer den Orchestrator übernimmt, steuert alle angeschlossenen PCs, bei Geräten mit vollen Rechten ohne Sandbox und Freigaben. Deshalb gelten für den Orchestrator die strengsten Regeln aus Abschnitt 4 (Token-Login, kein Netzwerk-Bind ohne Auth), und das Bedrohungsmodell (T11.1) bekommt einen eigenen Teil für Remote.

### 7.5 LAN zuerst, WireGuard als Option

- **LAN:** Die Einladung enthält die LAN-Adresse(n) des Orchestrators. Ohne WireGuard funktioniert alles im selben Netz.
- **WireGuard:** Für Remote-PCs außerhalb des LANs erzeugt Pi2Web pro Remote-PC ein WireGuard-Schlüsselpaar und eine fertige Konfiguration (wg-quick-Format, QR-Code) für beide Seiten, dazu eine Anleitung für Router, wg-quick und Headscale/Tailscale. Den Tunnel baut System-WireGuard; Pi2Web braucht dafür kein root. Der Remote-Listener bindet dann zusätzlich an die WireGuard-Adresse.
- mTLS bleibt auch im Tunnel aktiv (doppelte Absicherung).

### 7.6 LLM-Zugangsdaten

Pro Remote-PC in den Settings wählbar:
- **Eigene Logins:** Der Remote-PC nutzt seine eigene `auth.json`. Der Orchestrator überträgt keine Schlüssel.
- **Modelle des Orchestrators:** Der Orchestrator bietet über den gesicherten Kanal einen Modell-Proxy an. Der Runner trägt ihn für seine pi-Prozesse als Provider ein (über `models.json` bzw. Umgebungsvariablen des Kindprozesses). Die echten Schlüssel verlassen den Orchestrator nie; Kosten werden pro Remote-PC erfasst.

### 7.7 Settings im Orchestrator

Bereich **Settings › Remote**:
- Schalter „Orchestrator-Modus“, Adresse und Port des Remote-Listeners.
- Einladungen erzeugen, offene Einladungen widerrufen. Remote-PCs kommen nur so hinzu; es gibt keine Suche im LAN.
- Geräteliste: Name, Status, letzte Verbindung, Zertifikatslaufzeit, Pi- und Runner-Version, Wahl der LLM-Zugangsdaten, Sperren.
- Pro Gerät: Pakete und Extensions (Liste, Installieren, Aktualisieren, Entfernen) und die Skripte aus 7.8 zum Herunterladen.
- WireGuard-Konfiguration pro Gerät erzeugen und anzeigen.

### 7.8 pi und Extensions auf dem Remote-PC pflegen

Entschieden 2026-12-01: ja, solange es wenig Zusatzaufwand ist; sonst Skripte.

- **Über pi's CLI (geringer Aufwand):** Pi2Web verwaltet Pakete lokal ohnehin mit `pi install`, `pi update`, `pi remove` und `pi list` (T6.3, T6.4). Der Runner führt genau diese Befehle auf Anweisung des Orchestrators aus, als sein Benutzer, und schickt Ausgabe und Ergebnis zurück. Nur diese festgelegten Befehle mit per Zod geprüften Argumenten, keine freie Shell über diesen Weg. Laufende Sessions bekommen neue Extensions erst beim nächsten Start (wie lokal).
- **Über Bash-Skripte (was pi's CLI nicht abdeckt):** pi selbst, Node.js und der Runner. Der Orchestrator erzeugt pro Gerät ein Skript (`install-runner.sh`, `update-pi.sh`, `update-runner.sh`) mit festen Versionen und Prüfsummen. Der Benutzer kopiert es auf den Remote-PC und führt es dort aus; das Installationsskript übernimmt auch die Einladung und richtet den Dienst (systemd/launchd) ein. Kein `curl | bash` aus dem Netz.
- **Selbst ausführen:** Der Runner darf diese Skripte auf Anweisung des Orchestrators auch selbst ausführen (entschieden 2026-12-01). Der Orchestrator schickt Skript, feste Version und SHA-256; der Runner prüft die Prüfsumme, führt das Skript aus, startet sich bei einem eigenen Update neu und meldet die neue Version. Schlägt ein Runner-Update fehl, bleibt die alte Version lauffähig (neue Version erst nach erfolgreichem Start aktivieren).

### 7.9 Verbindungsabbruch

Entschieden 2026-12-01: Ein Abbruch ist kein Fehlerfall.

- Der Runner arbeitet die **laufende Aufgabe zu Ende** (der pi-Prozess läuft weiter; seine Session-Datei hält alles fest). Neue Aufgaben nimmt er erst nach dem Wiederverbinden an.
- Er **versucht ständig neu zu verbinden** (Backoff, gedeckelt z. B. bei 60 s), nur zur gepinnten Orchestrator-Adresse.
- Nach dem Wiederverbinden **berichtet er**: Status jeder Session, Ergebnis delegierter Aufgaben, die Events seit der letzten bestätigten Sequenznummer (aus einem Puffer auf der Festplatte, sonst aus der Session-Datei nachgeladen). Der Orchestrator bestätigt, was er übernommen hat.
- Im Orchestrator-UI ist eine getrennte Session als „getrennt, läuft weiter“ markiert; Benachrichtigung, wenn sich der PC mit einem Ergebnis zurückmeldet.
- **Rückfragen einer Extension (Dialoge) ohne Verbindung warten unbegrenzt**, bis der Orchestrator wieder erreichbar ist und jemand antwortet. Setzt die Extension selbst eine Frist (`timeout` in `ctx.ui.*`), gilt diese wie im pi-CLI; der Runner fügt keine eigene hinzu.
- **Werkzeug-Freigaben im Modus „nachfragen“** verhalten sich ohne Verbindung wie Dialoge: Sie warten, bis jemand im Orchestrator antwortet.
- **Eine delegierende Orchestrator-Session wartet weiter**, bis das Ergebnis da ist, auch über lange Unterbrechungen. Sie bleibt „läuft“ und lässt sich wie jede Session abbrechen; ein Abbruch wird dem Remote-PC beim Wiederverbinden zugestellt.

### 7.10 Schritte

Als **Phase 12 (T12.0–T12.8)** in [TASKS.md](TASKS.md). Entschieden 2026-12-01: Remote kommt **ins erste Release**; Phase 12 läuft vor Phase 11, und das Sicherheits-Review T11.1 deckt Remote mit ab.

### 7.11 Offene Fragen an den Nutzer

Werden im Lauf der Umsetzung gestellt und hier mit Datum beantwortet.

Beantwortet (2026-12-01):
- Mehrere Orchestratoren pro Remote-PC? **Nein, genau einer.**
- Dateibaum, Git, Terminal des Remote-PCs? **Dateibaum und Git ja, alles andere auch; das Terminal entfällt ganz** (auch lokal, siehe T5.3).
- Plattformen des Runners? **Linux und macOS, kein Windows.**
- Automatische Suche im LAN (mDNS)? **Nein, nur über Einladung.**
- pi und Extensions auf dem Remote-PC pflegen? **Ja, wenn wenig Zusatzaufwand; sonst Bash-Skripte zum Kopieren und Ausführen** (7.8).
- Verbindungsabbruch? **Runner arbeitet die laufende Aufgabe zu Ende, verbindet sich neu und berichtet dann** (7.9).
- Dialog einer Extension ohne Verbindung? **Unbegrenzt warten** (7.9).
- Delegierte Aufgabe, Remote-PC getrennt? **Die Orchestrator-Session wartet weiter** (7.9).
- Arbeitsordner? **Liste, beim Koppeln festgelegt** (7.4).
- Sichtbarkeit am Remote-PC? **Nur Status-Befehl und Protokoll.**
- Freigaben und Sandbox trotz voller Rechte? **Pro Remote-PC einschaltbar, ab Werk an.**
- Runner führt Update-Skripte selbst aus? **Ja, mit fester Version und Prüfsumme** (7.8).
- Zeitpunkt? **Ins erste Release**, Phase 12 vor Phase 11.

Offen: derzeit nichts. Neue Fragen kommen während der Umsetzung hinzu.

## 8. Entscheidungen mit Sicherheitsprüfung

| Nr. | Entscheidung | Sicherheitsprüfung |
| --- | --- | --- |
| E1 | **Pakete `shared` und `session-files`** statt Kopien oder Modul-Importen (2026-12-01) | `shared` landet im Browser-Bundle: darf kein `node:*`, keine Pfade, keine Geheimnisse enthalten; ein Test im Paket prüft, dass es nichts aus `node:` importiert. `session-files` liest nur Dateien, die pi's Session-Verzeichnis auflistet (Symlink-Ordner wie pi, die legt nur der Nutzer selbst an; mehr Rechte als pi hat Pi2Web damit nicht), sucht Sessions nur über die geprüfte Kopfzeile, begrenzt Kopfzeilen-Lesen (64 KiB), schreibt nie (auch alte v1/v2-Dateien werden nur im Speicher migriert, pi schreibt sie selbst um). Ungültige Zeilen werden übersprungen wie in pi |
| E2 | Queue-Modi über pi's `set_steering_mode`/`set_follow_up_mode` statt eigener Dateischreiber (T3.4) | Keine zweite Schreibstelle für `settings.json`, pi's eigene Sperre; Eingabe per Zod auf zwei Werte begrenzt; kaputte Datei → kurzer Fehler, kein Schreiben |
| E3 | `enabledModels` mit portiertem pi-Resolver (T3.5) | Muster kommen aus der eigenen `settings.json`, werden aber wie fremde Eingabe behandelt: über 200 Zeichen ignoriert, ungültige Zeichenklassen ergeben keinen Treffer statt eines Fehlers, Regex nur aus `[^/]*`, `.*`, `[^/]` und escapten Zeichen |
| E4 | Volle `!`-Ausgabe nur, wenn der `bashExecution`-Eintrag der Session genau diesen Pfad nennt (T3.4) | Pfad muss `<tmpdir>/pi-bash-*.log` sein, geöffnet mit `O_NOFOLLOW`, inline höchstens 5 MB; fremde oder erratene Pfade → 403 |
| E5 | `#`-Referenzen auf dem Server auflösen (T3.4) | Nur Dateien in pi's Session-Verzeichnis, Dateien über 64 MiB werden nicht gelesen, Zitat höchstens 60 000 Zeichen; Token in Code bleiben Text; der Inhalt geht nur an das Modell, das der Nutzer gewählt hat |
| E6 | Bilder vor pi prüfen (T3.4) | Höchstens 10, je ≤ 10 MB, nur striktes Base64 und `image/*`; Body-Limit 32 MiB |
| E7 | Start mit `session_start`-Dialog scheitert sofort (T3.3) | Fail closed: keine halb gestartete Session, kein Hängen; die Meldung nennt den Dialogtitel, nicht mehr |
| E8 | Aktive Zeit inkrementell aus der Session-Datei (T3.5) | Liest nur angehängte Bytes; eine Zeile, die pi noch schreibt, zählt erst ganz; kein wiederholtes Parsen großer Dateien bei jeder Abfrage |
| E9 | Listen-Index im Datenverzeichnis von Pi2Web statt neben pi's Dateien (T4.1) | pi's Verzeichnis bleibt unberührt; der Index enthält nur Listen-Metadaten (Titel, erste Nachricht, Zähler), Datei `0600` im eigenen Zustandsordner, atomar geschrieben (temporäre Datei, `rename`); ein kaputter Index oder eine andere Formatversion ergibt einen vollen Scan; jedes Feld wird wie fremde Eingabe geprüft; ein Eintrag zählt nur für eine Datei, die pi's Verzeichnis gerade auflistet, und nur solange Größe und Zeitstempel stimmen |
| E10 | Laufende Sessions: Datei plus `get_entries` seit deren letztem Eintrag (T4.1) | pi antwortet nur dem eigenen Kindprozess-Kanal; Einträge aus pi werden auf Form geprüft (Objekt mit `type` und `id`), sonst verworfen; kennt pi den letzten Eintrag nicht (fremder Schreiber), wird alles bei pi erfragt statt zu mischen; Zeitlimit 10 s, danach gilt die Datei. Ein Eltern-Verweis im Kopf (`parentSession`) zählt nur, wenn die Liste diese Datei kennt, nie ein beliebiger Pfad |
| E11 | gzip für Liste und Verlauf (T4.1) | Nur JSON, nie Bilder oder SSE; die Antworten enthalten keine Geheimnisse neben angreiferbestimmtem Text (Login per Cookie, nicht im Body), BREACH-artige Angriffe haben damit nichts zu erraten; `Vary: Accept-Encoding` gesetzt |
| E12 | Umbenennen nur über pi (`set_session_name`, pi notfalls kurz gestartet); Löschen und Umschreiben der Fork-Kopfzeilen durch Pi2Web wie in Pi Web (T4.2) | pi hat keinen Löschbefehl, daher die einzige Stelle, an der Pi2Web pi's Dateien ändert. Nur Dateien, die die Liste (oder die geprüfte Kopfzeile) einer ID zuordnet, und nur unter pi's Session-Verzeichnis (Pfad geprüft); IDs per Zod. Erst werden die pi-Prozesse beendet, dann gelöscht. Umschreiben: nur Kopfzeile und der Subagent-Metadateneintrag, atomar (temporäre Datei, `rename`, Rechte bleiben), nie ein Symlink (`O_NOFOLLOW`, `lstat`), nie eine Datei über 256 MiB, nie eine Session, die pi gerade ausführt, und nicht, wenn die Datei seit dem Lesen gewachsen ist. Massenlöschen höchstens 500 IDs und lässt laufende Familien stehen |
| E13 | Automatischer Titel per Einmal-pi (T4.2) | Der Text der ersten Nachricht geht über stdin, nie in die Kommandozeile (für andere Nutzer per `ps` lesbar); Modellnamen nur aus einem engen Zeichensatz und nie mit `-` am Anfang (keine Option für pi). Keine Tools, Skills, Kontextdateien, MCP, keine Session-Datei; Extensions laufen wie bei jeder Session in diesem Ordner (Projekt-Extensions nur mit pi's eigenem Trust). Zeitlimit 90 s, Ausgabe höchstens 4 MiB, ganze Prozessgruppe wird beendet, höchstens 4 gleichzeitig. Die Antwort wird auf eine Zeile ohne Steuerzeichen und 80 Zeichen gekürzt. Fehler nur im Server-Log |
| E14 | Sidebar-Zustand in `session-ui-state.json` im Datenverzeichnis von Pi2Web (T4.2) | `0600`, Ordner `0700`; lesen mit `O_NOFOLLOW`, nur reguläre Datei bis 4 MiB; atomar ersetzt; Sperrdatei (`wx`, veraltet nach 10 s) gegen eine zweite Instanz; eine kaputte Datei wird beiseitegelegt, nie überschrieben; jede Anfrage per Zod, Grenzen wie in Pi Web (IDs, Projektschlüssel, Namen in Anzahl und Bytes); `__proto__` wird nie Schlüssel |
| E15 | Sidebar-Fork per `pi --fork <datei> --session-id <neu>` als eigener pi-Prozess, Name über RPC (T4.3) | Der Quellpfad kommt nur aus pi's Session-Verzeichnis (Suche über die geprüfte Kopfzeile), nie vom Client, und ist absolut (kein Optionsname); die neue ID erzeugt der Server (`randomUUID`); Argumente als Array, keine Shell. Der Name (aus dem Titel, also aus Nutzertext) geht über stdin (`set_session_name`), nie in die Kommandozeile (E13). pi liest die Quelle nur; ihr eigener pi und ihre Extensions werden nicht berührt. Abgelehnt: Subagent- und Side-Chat-Sitzungen (sonst landet die Kopie in einer fremden Familie), leere Sessions, eine Quelle ohne Ordner. `{ cwd }`: nur absolut, nur ein vorhandener Ordner (wie `/api/agent/new`), nur wenn der Ordner der Quelle fehlt (wie pi); der Ordner ist das Arbeitsverzeichnis des Kindprozesses, kein Argument. Fehlertexte kurz, keine Interna |
| E16 | Fork ab Nachricht und `/clone` über pi's RPC auf dem Prozess der Session, der danach unter der ID der Kopie geführt wird (T4.3) | `entryId`/`leafId` per Zod (Zeichensatz, Länge). Abgelehnt, solange die Session arbeitet (kein stiller Abbruch eines Laufs); während pi kopiert, nimmt der Adapter keine Seitenbefehle an, nur Dialogantworten. Die neue ID kommt aus pi's `get_state` und wird geprüft (`SessionIdSchema`); eine ID, die schon ein anderer Prozess führt, wird abgelehnt statt überschrieben; nach einem Fehler fragt der Server pi trotzdem, welche Session es jetzt führt, damit Prozess und ID nie auseinanderlaufen. Die Seiten der Quelle werden getrennt und öffnen deren eigenen pi neu; sie sehen nie Ereignisse der Kopie. Der automatische Titel merkt sich die ID beim Eintreffen der ersten Nachricht und benennt nie die Kopie |
| E17 | Export per `pi --export <datei> <ausgabe>` als Einmal-Prozess, Auslieferung als Sandbox-Dokument (T4.4, S3) | Der Quellpfad kommt nur aus pi's Session-Verzeichnis (geprüfte Kopfzeile), nie vom Client; beide Pfade absolut (keine Option für pi), Argumente als Array, keine Shell. Ausgabe in einem Ordner pro Anfrage (`mkdtemp`, `0700`), der zugleich pi's Arbeitsverzeichnis ist; geöffnet mit `O_NOFOLLOW`, nur reguläre Datei bis 1 GiB, Ordner danach gelöscht. Startet keine Session, keine Extension, kein Modell; Zeitlimit 120 s, ganze Prozessgruppe, höchstens 4 gleichzeitig, stdout höchstens 64 KiB. Die Seite ist pi's Vorlage mit Transkripttext, also fremder Inhalt: `sandbox allow-scripts allow-popups` (opaker Ursprung: kein Cookie, kein Storage, Anfragen an die API sind cross-site und werden vom Request-Guard abgelehnt), `frame-ancestors 'none'` und `X-Frame-Options: DENY` gegen Clickjacking, zusätzlich `default-src 'none'` (nur Inline-Skripte/-Styles, `data:`/`blob:`): kein Abfluss des Transkripts, keine entfernten Bilder. Fehlertexte kurz, pi's stderr wird nicht gelesen |
| E18 | Datei-Zugriff (T5.1, S7): ein Arbeitsbereich statt einer Sicherheitsgrenze, im Paket `packages/files` (auch für den Remote-Runner); entschieden mit dem Nutzer 2026-12-01 | Ehrlich benannt: Wer angemeldet ist, startet pi (und damit bash) in jedem Ordner; die Liste schützt nicht gegen ihn, sondern hält Explorer, Uploads und Schreibzugriffe in den genutzten Projekten, damit ein Link aus einem geklonten Repo (`~/.ssh`, `/`) nichts aus Versehen öffnet. Wurzeln: Ordner der Sessions und ihre Projekte, Ordner laufender pi-Prozesse, gewählte Ordner (`file-roots.json` im Datenverzeichnis, `0600`, atomar, gelesen mit `O_NOFOLLOW`, höchstens 500, nur absolute Pfade ohne `..`; kaputte Datei = leer). Listen und Schreiben: lexikalisch und nach `realpath` in einer Wurzel, Wurzeln bei jeder Anfrage neu aufgelöst; Pfade aus der URL Segment für Segment dekodiert, `..`, `.`, kodierte `/` und NUL abgelehnt. Einzelne Dateien sind auch außerhalb lesbar (Chat-Links), ohne Transkript-Analyse; geöffnet mit `O_NONBLOCK` (eine FIFO hängt nicht), nur reguläre Dateien, über den geprüften Handle gelesen. Schreiben: Eintrag per Name im echten Elternordner (Links werden selbst verschoben/gelöscht), `.git` in jeder Schreibweise und Ordner, die eine Wurzel enthalten, gesperrt; Verschieben ersetzt nie (Prüfung und `rename` ohne `await` dazwischen); Upload-Ordner Segment für Segment mit `lstat`, Links und Dateien auf dem Weg abgelehnt, neue Dateien `wx`, Ersetzen über Staging und `rename`, Rechte bleiben; zusammen höchstens 100 MB, 10 000 Dateien, Body-Limit 116 MiB. Ziel eines Links freigeben nur auf Klick, nur für das angezeigte Ziel, nur für einen Link in einer Wurzel. Auslieferung: `nosniff`, `frame-ancestors 'self'` (plus P2W_FRAME_ANCESTORS) für Dateien, SVG und DOCX-Vorschau zusätzlich `default-src 'none'`; DOCX über mammoth ohne externe Dateien, Bilder als `data:`. Fehlertexte kurz, keine Pfade aus errno. Auf dem Runner (Phase 12) dieselbe Prüfung mit `readOutsideRoots: false` |
| E19 | Git gehärtet über eine einzige Funktion `runGit` im Paket `packages/git` (T5.2, S5; auch für den Remote-Runner) | Ein Repository ist fremde Eingabe: seine `.git/config` kann Befehle nennen, die git von selbst ausführt. Jeder Aufruf: `--no-pager`, `core.fsmonitor=false`, `core.hooksPath=/dev/null`, `gc.auto=0`, `maintenance.auto=false`; Diffs mit `--no-ext-diff --no-textconv`; Status und Diff mit `--ignore-submodules=all` (ein Submodul hat eigene Konfiguration). Filtertreiber, die Konfiguration außerhalb von `system` und `global` (also des Nutzers selbst) nennt, werden für Befehle, die filtern können (status, diff, worktree add/remove), geleert und nicht mehr verlangt (`git config --show-scope` vor dem Aufruf, Lesen führt nichts aus); git-lfs aus der eigenen Konfiguration läuft weiter. Umgebung ohne `GIT_*` (außer `GIT_CONFIG_GLOBAL/SYSTEM/NOSYSTEM`, `GIT_CEILING_DIRECTORIES`) und ohne `P2W_*`, `GIT_TERMINAL_PROMPT=0`, `GIT_OPTIONAL_LOCKS=0`, `LC_ALL=C`. Argumente als Array, Werte nach `--`; Branch-Namen prüft `git check-ref-format --branch`, keiner beginnt mit `-`. Zeitlimits (5 s Sichtbarkeit, 10 s sonst, 5 min Checkout), Ausgabe begrenzt (Diff 1 MiB). Fehlertexte an den Client kurz, git's stderr nur im Server-Log. Der Abnahmetest lässt ein präpariertes Repository durch jede Funktion laufen und prüft, dass keiner der Befehle lief |
| E20 | Projekt-Trust (T5.4): Pi2Web liest und schreibt pi's `trust.json` selbst, mit pi's Format und Lock (entschieden mit dem Nutzer 2026-12-01; über RPC lässt sich Trust nicht setzen, `/trust` ist ein TUI-Befehl). Der Trust-Dialog bekommt eine einfache MCP-Liste aus `.pi/mcp.json` bis T6.5 (entschieden mit dem Nutzer) | Schreiben nur `true` für genau den gewählten Ordner, unter pi's Lock (`trust.json.lock` per `mkdir`, nach 10 s verwaist wie bei proper-lockfile), Schlüssel der echte Pfad; eine kaputte Datei wird nie überschrieben (409 `trust-unreadable`), Werte außer `true`/`false`/`null` gelten als kaputt, höchstens 4 MiB, gelesen mit `O_NONBLOCK`, keine `__proto__`-Schlüssel (Objekte ohne Prototyp). Ordner nur absolut und im Datei-Scope. Abgelehnt, solange eine Session im Ordner arbeitet; danach werden die pi-Prozesse im Ordner beendet und laden beim nächsten Start die Projekt-Ressourcen. Ein Test liest mit pi's eigener `ProjectTrustStore` gegen. MCP-Liste: nur Datei-Lesen, nichts aufgelöst oder ausgeführt; Namen von env und Headern, `!command`-Felder und `${VAR}`-Verweise benannt, nie Werte, Befehl, Argumente oder URL; Datei über Link außerhalb des Scopes, kaputt, über 1 MiB oder über 200 Einträge wird als Problem gemeldet und nicht gelesen. „Im Dateimanager öffnen“ nur bei Loopback-Bind und Loopback-Host, nur Ordner im Scope, Argumente als Array, Umgebung ohne `P2W_*` |
| E21 | pi's Konfigurationsdateien (`settings.json`, `models.json`) schreibt Pi2Web selbst, im Paket `packages/pi-config` (T6.1) | RPC speichert Modell-Defaults und `enabledModels` nicht. Geschrieben wird wie pi: unter pi's Sperre (`<datei>.lock`, gleiche Staleness), Datei neu gelesen, nur die geänderten Schlüssel ersetzt; eine Datei, die nicht lesbar oder kein JSON-Objekt ist, wird nie überschrieben (sonst gingen Inhalte verloren). Lesen mit `O_NONBLOCK`, nur reguläre Dateien bis 4 bzw. 8 MiB. `settings.json` in place wie pi (ein Link bleibt Link), `models.json` atomar mit `0600` durch den Link hindurch (sie kann Schlüssel enthalten), ein Link ins Leere wird abgelehnt. Projekt-Einstellungen gelten nur, wenn pi den Ordner vertraut; der Ordner muss im Datei-Scope liegen. Alle Eingaben per Zod (Referenzen ≤ 512 Zeichen, Listen begrenzt, Reasoning-Stufen nur pi's Werte), `__proto__` wird nie Schlüssel |
| E22 | Modelltest und Discovery-Schlüssel über pi in einem privaten Agent-Ordner (T6.1) | pi hat keine Option für eine andere models.json. Pro Probe `mkdtemp` (`0700`), darin nur der Entwurf (`0600`), Retries aus, und Links auf `auth.json` und `models-store.json` (keine Kopie der Geheimnisse; pi sperrt und schreibt die echte Datei); danach gelöscht. pi läuft im Ordner, ohne Tools, Extensions, Skills, Prompt-Vorlagen, Kontextdateien, MCP, Themes und Session, `--offline`; der Prompt über stdin. Provider- und Modell-ID per Zod, nie mit `-` am Anfang, keine Leer- oder Steuerzeichen; Argumente als Array. Zeitlimit 30 s, ganze Prozessgruppe, Ausgabe begrenzt, stderr höchstens 16 KiB und nur die erste Zeile (300 Zeichen) geht an die Seite. Der aufgelöste Schlüssel bleibt im Speicher des Servers für genau eine Anfrage, wird nie geloggt oder zurückgegeben |
| E23 | Ausgehende Anfragen für Settings › Modelle: models.dev und die Modell-Liste eines Providers (T6.1) | Nur auf Klick des angemeldeten Nutzers, nie im Hintergrund. Antworten werden begrenzt gelesen (models.dev 32 MiB, Modell-Liste 8 MiB), Zeitlimit 20 s. models.dev ohne Weiterleitung, eine Stunde zwischengespeichert, Fehler nur im Server-Log. Discovery: nur `http:`/`https:`, **keine Weiterleitungen** (`x-api-key` u. a. würden mitgehen, nur `Authorization` fällt fetch weg), der Schlüssel geht nur an die URL, die der Nutzer eingetragen hat oder die pi für den Provider kennt. Die Fehlermeldung des Providers (≤ 500 Zeichen) geht an die Seite, wie in Pi Web |
| E24 | Skill-Liste über einen kurzlebigen pi im Ordner, Schalter nur für gelistete Dateien (T6.3) | pi entscheidet, welche Skills geladen werden (Trust inklusive): `--no-session`, keine Extensions, kein MCP, keine Kontextdateien, bei nicht vertrautem Ordner `--no-approve`; der Ordner muss im Datei-Scope liegen. pi beendet sich nach der Antwort (Zeitlimit 30 s). Bearbeitet werden nur `.md`-Dateien, die eine Liste dieses Servers genannt hat, gelesen mit `O_NONBLOCK` als reguläre Datei bis 1 MiB; nur der Schlüssel `disable-model-invocation` im Frontmatter ändert sich, sonst bleibt die Datei unberührt. Dokumente eines Skills: relativ, ohne `..`, `\`, `:` oder NUL, Markdown nach Name und realem Pfad, nach Links im Ordner des Skills; Ablehnungen nennen keinen Pfad |
| E25 | Die skills-CLI fest auf `skills@1.9.0` (T6.3, S8) | Fremder Code aus npm: feste Version, `--` vor jeder Eingabe des Nutzers (geprüft: `-- --list` wird Quelle, keine Option), keine Shell, Umgebung ohne `P2W_*`/`PI_WEB_*`, Farben aus, Ausgabe höchstens 1 MiB, Zeitlimit 120 s, ganze Prozessgruppe. Paketname per Zod ohne Steuerzeichen, ≤ 500 Zeichen. Projekt-Installationen nur in vertrauten Ordnern im Datei-Scope. Der Name beim Update kommt aus der Lock-Datei und muss `[\w.:-]+` sein, nicht mit `-` beginnend. Suche und Prüfung: feste Hosts (skills.sh, api.github.com), keine Weiterleitungen, Antworten begrenzt |
| E26 | Plugins (T6.4): Pakete über pi's CLI (`pi list`, `install`, `remove`, `update`), Inhalt nach pi's Paketformat selbst gezählt, Schalter in settings.json über `packages/pi-config` | Installieren heißt fremden Code laden: nur auf Klick des angemeldeten Nutzers, Quelle per Zod (≤ 1000 Zeichen, keine Steuerzeichen, nie mit `-` am Anfang, also nie eine Option für pi; pi kennt kein `--`), Argumente als Array, keine Shell; aktualisiert wird nur mit `--extension <quelle>` bzw. `--extensions`, damit eine Quelle `self`/`pi` nie pi selbst ersetzt. Trust immer ausdrücklich (`--approve` nur, wenn pi's gespeicherter Trust ja sagt, sonst `--no-approve`): pi lädt dann keine Projekt-Extensions, um nach Trust zu fragen. Projekt-Änderungen nur in vertrauten Ordnern im Datei-Scope. Eine Änderung nach der anderen, Zeitlimit 10 min, ganze Prozessgruppe, pi's Ausgabe höchstens 1 MiB, an die Seite nur eine Zeile (≤ 300 Zeichen). Die Liste: `pi list`-Pfade gelten nur, wenn pi genau die Einträge der Settings in deren Reihenfolge nennt (eine Quelle mit Zeilenumbruch kann keinen Pfad unterschieben; solche Einträge werden ohnehin verworfen). Gezählt wird nur gelesen: kein Import, kein Ausführen, package.json bis 1 MiB, höchstens 20 000 Verzeichniseinträge je Paket. Settings werden wie in E21 geschrieben (nur `packages`, pi's Sperre, kaputte Datei nie überschrieben); die Projekt-Datei nur bei Trust, in place wie pi. Update-Prüfung: npm mit pi's `npmCommand` (aus den eigenen bzw. vertrauten Settings, wie pi es ausführen würde) im Ordner, `--` vor der Spec, Umgebung ohne `P2W_*`, 15 s, Ausgabe ≤ 1 MiB; git nur über `runGit` (E19) in pi's eigenem Klon |
| E27 | Settings › MCP (T6.5): `mcp.json` liest und schreibt Pi2Web selbst (Pi Webs Code, ohne SDK), Test und Anmeldung macht pi (`pi mcp list --json` in einem privaten Agent-Ordner, `pi mcp login`, `pi mcp logout`) | Lesen ohne Ausführen: kein `${VAR}` aufgelöst, kein `!command`, kein Prozess, keine Verbindung; die Projektdatei eines Repositorys nur über die Link-Regel im Datei-Scope (ein Link ins Leere abgelehnt), geöffnet mit `O_NOFOLLOW`/`O_NONBLOCK`, höchstens 1 MiB und 200 Server, Konfigurationsschlüssel als HMAC mit Zufallsschlüssel pro Prozess (64 Ebenen tief). Keine Literalwerte an die Seite, Geheimnisse in Befehl, Argumenten und URL maskiert, außer Befehl und Argumenten eines Projekts ohne Vertrauensentscheidung (das muss man vor dem Vertrauen sehen). Schreiben nur in vertrauten Projekten (eine Entscheidung, nicht das „trusted“ eines Ordners ohne Ressourcen), unter pi's Sperre, atomar, global `0600`; eine kaputte Datei wird nicht überschrieben, Fehlermeldungen zitieren keinen Dateitext. Hinzufügen: der Server parst die Einfügung selbst neu (nie eine Konfiguration vom Browser), ein Literal-Geheimnis nur global, Variablen des Hosts, die an einen entfernten Server gingen, müssen bestätigt werden, `P2W_PASSWORD` wird nie aufgenommen, eingeschaltet, getestet oder angemeldet. Trust eines frischen Ordners nur, wenn die Entscheidung nicht weiter reicht (Home, Wurzel, Agent-Ordner, ein bekannter Ordner oder ein Projekt ohne Entscheidung darunter), pro Ordner nacheinander, nach einem Fehler zurückgenommen. Undo hält entfernte Einträge 60 s nur im Speicher, der Browser bekommt ein Zufallstoken. Test und Anmeldung führen aus, was der Eintrag ausführt (wie eine Session): nur gelesen aus der Datei, gültig, im vertrauten Projekt; privater Agent-Ordner `mkdtemp` mit genau diesem Eintrag und Links auf die Anmeldedateien, danach gelöscht; Zeitlimit 45 s, höchstens 4 gleichzeitig, Ausgabe begrenzt, Literale maskiert. Eine eingefügte Redirect-Adresse geht nur an pi's eigenen Callback (Host und Port aus pi's Anmelde-URL, nicht aus der Einfügung), nach Prüfung von `state` und `code`; pi öffnet keinen Browser auf dem Server; der Prozess läuft in eigener Gruppe, Abbruch und Server-Ende stoppen ihn, nach 300 s endet er selbst |
| E28 | Settings › Allgemein (T6.6): pi's globale settings.json über `packages/pi-config`, Subagent-Schalter in Pi Webs Datei, App-Update gegen das eigene npm-Paket, Transkript-Hinweise aus den Session-Einträgen | Nur angemeldete Nutzer, jede Eingabe per Zod (Proxy-URL nach pi's Regel: http(s) nur als Origin, socks mit Host, ≤ 2048 Zeichen; Hinweis-Schlüssel nur pi's vier; Tool-Namen nur die sieben eingebauten; Budget 0 bis 1 000 000; Limit 1 bis 32). Geschrieben wie E21 (nur der geänderte Schlüssel, pi's Sperre, kaputte Datei nie überschrieben). Die Proxy-URL kann Zugangsdaten enthalten: sie geht nie zurück an die Seite, nur `protocol//host`. Subagent-Datei `0600`, atomar, andere Schlüssel bleiben. App-Update: nur der eigene Paketname aus der eigenen package.json, solange privat keine Anfrage, feste Registry, keine Weiterleitung, 5 s, Antwort nur als stabile Version übernommen, 12 h zwischengespeichert. Hinweise: nur gelesen aus Einträgen, die Pi2Web ohnehin liest; Projekt-Einstellungen nur bei vertrautem Ordner; das Live-Feld wird vor dem Adapter an das Ereignis gehängt, ohne pi's Daten zu ändern |
| E29 | Bridge-Kanal (T7.1): jede pi-Instanz des Servers (Sessions und Kontrollprozess, nicht die Einmal-Läufe) lädt `packages/bridge` per `--extension`; Kanal über **einen** Unix-Socket in einem privaten Ordner (`mkdtemp`, `0700`), Schlüssel pro Prozess, Protokoll in `packages/bridge` (beide Seiten derselbe Code) | Vertrauensgrenze: alles, was über den Kanal kommt, stammt aus pi, seinen Extensions und allem, was sie ausführen, und ist fremde Eingabe. Schlüssel: 32 Zufallsbytes pro Prozess, **nicht in der Umgebung** (die Start-Umgebung eines Prozesses bleibt für denselben Nutzer lesbar, `/proc/<pid>/environ`, `ps eww`; per Prototyp bestätigt), sondern in einer Datei (`0600`, `wx`) im privaten Ordner; die Extension liest sie beim Laden einmal (`O_NOFOLLOW`, reguläre Datei, ≤ 128 Bytes, Format geprüft), löscht sie und entfernt beide Variablen aus `process.env`, bevor ein Tool laufen kann; Test: `env` über pi's `bash` zeigt kein `P2W_*`. Für `/reload` und Session-Wechsel bleibt der Schlüssel nur im Speicher von pi. Handshake: erster Datensatz `hello` (Zod, Protokollversion) binnen 5 s, sonst getrennt; höchstens 32 offene Handshakes; ein Schlüssel hält **eine** Verbindung (eine zweite wird abgewiesen, nicht ersetzt), unbekannter und belegter Schlüssel sehen gleich aus; Prozessende löscht Schlüssel und Restdatei. Kanal: LF-getrennte JSON-Datensätze bis 8 MiB, alles Fehlgeformte (kein JSON, kein Frame, zu groß, Gegenseite liest nicht mehr) **schließt den Kanal** (fail closed); höchstens 64 offene und 16 gleichzeitig bearbeitete Anfragen, Zeitlimit; Antworten des Servers werden gegen ein Zod-Schema geprüft; Fehler gehen nur als Code und fester Text hinüber, nie als interne Meldung. Rechte: Eine Verbindung spricht nur für die Session ihres Prozesses; T7.1 bietet der Bridge nichts außer `ping`. Spätere Methoden dürfen nichts tun, was über die eigene Session hinausgeht oder an einer Freigabe des Nutzers vorbeiführt (wichtig für die Sandbox, T8.1: der Socket ist dort von innen erreichbar). Ohne Bridge (Schlüsseldatei nicht schreibbar, Extension lädt nicht) läuft die Session weiter, nur die Bridge-Funktionen fehlen (System-Prompt bleibt leer). Ohne die Variablen tut die Extension nichts. |
| E30 | Anmeldung bei Providern (T6.2): Liste und Nutzungsabfrage über die Bridge im Kontrollprozess, Login über `pi auth login` in einem Pseudo-Terminal (`script`), Abmelden über `pi auth logout`; pi speichert und löscht jede Zugangsangabe selbst (entschieden mit dem Nutzer 2026-12-02) | Zugangsdaten verlassen pi nicht: Die Nutzungsabfrage läuft **in pi** (Bridge, `getProviderAuth`), nur gegen eine feste Endpunkt-Liste und nur, wenn Basis-URL von Provider und Zugang der offizielle Ursprung sind; ohne Weiterleitung, 15 s, Antwort ≤ 64 KB und JSON-Objekt; der Server bekommt nur die Antwort des Providers. Aus auth.json liest Pi2Web nur `type` je Provider (≤ 4 MiB), nie Werte. Login: pi läuft als `script -q -e -E never -c '<pi> auth login <id>' /dev/null` (Linux; Wörter für `/bin/sh` in einfachen Anführungszeichen, `SHELL=/bin/sh`) bzw. `script -q /dev/null <pi> auth login <id>` (macOS, ohne Shell); Provider-ID per Zod (`[A-Za-z0-9][A-Za-z0-9._-]{0,99}`, nie mit `-`, also nie eine Option). Der API-Key geht **nur** in pi's verdeckte Eingabe (Raw-Mode, kein Echo), nie in Argumente, Umgebung oder Log; pi's Ausgaben, die an die Seite gehen, werden um den Schlüssel bereinigt. Antworten der Seite: genau eine Zeile ohne Steuerzeichen (kein Enter, Strg+C oder Escape im Text), ≤ 4096 Zeichen, nur wenn pi gerade fragt, nur mit dem Token dieses Logins (`<provider>-<uuid>`, zufällig); eine Auswahl nur aus pi's Nummern. pi's Ausgabe ist fremde Eingabe: Escape-Sequenzen und Steuerzeichen entfernt, Zeilen ≤ 4 KB, Puffer ≤ 64 KB, Fehlertext nur pi's letzte Zeile, ≤ 300 Zeichen. pi öffnet keinen Browser auf dem Server (`xdg-open`/`open` vorn im PATH tun nichts, wie E27). Höchstens 4 Logins zugleich, ein neuer für denselben Provider ersetzt den alten, 10 min Zeitlimit; schließt die Seite den Stream, wird der Login samt Prozessgruppe beendet und sein Token ungültig. Nach jeder Änderung startet der Kontrollprozess neu. |
| E31 | Session-Aktionen nur für Befehle (T7.2): pi gibt `navigateTree` nur dem Kontext eines Befehls, also registriert die Bridge **einen** Befehl `/pi2web-bridge`; der Server bereitet die Aktion über den Kanal vor (`command.prepare` → Token), schickt `/pi2web-bridge <token>` als RPC-Prompt und fragt danach das Ergebnis ab (`command.outcome`) | Der Befehl tut nur etwas mit einem Token, das der Server über den Kanal (Schlüssel aus E29) bekam: 128 Bit zufällig, einmal gültig, 30 s; von Hand getippt oder mit erfundenem Token passiert nichts. Erlaubt ist nur `navigate_tree` mit einer Eintrags-ID nach Zod (`[\w-]{1,128}`), höchstens 16 vorbereitete Aktionen. Der Server listet den Befehl nicht (`get_commands` gefiltert) und lehnt Prompts, Steer und Follow-up mit ihm ab (400). Damit der Token-Prompt nie als Text beim Modell landet: vorbereitet wird nur, wenn pi genau `pi2web-bridge` auflöst (pi benennt gleichnamige Befehle um, `:1`/`:2`; dann 400 statt Prompt); die Bridge registriert ihre Handler vor dem Öffnen des Kanals. Abgelehnt, solange die Session arbeitet (Lauf, Dialog, `!`-Befehl, 409); während des Wechsels hält der Adapter andere Befehle der Seite an (wie beim Fork). pi prüft das Ziel selbst (`session_before_tree`-Handler können absagen → `{ cancelled: true }`); pi's Fehlertext ≤ 300 Zeichen geht an die Seite wie andere RPC-Ablehnungen. |
| E32 | Side-Chats (T7.3): `{ side: true }` an `POST /api/sessions/:id/fork`; pi kopiert die Session (`--fork`), die Kopie wird bei Bedarf auf den aktiven Eintrag des Eltern-pi bewegt (Bridge-Aktion aus E31), ihre Bridge schreibt Name, `pi-web:side`-Eintrag (mit den erlaubten Werkzeugen) und die versteckte Grenz-Nachricht; danach wird ihr pi gestoppt | Werkzeuge: nur die beim Erstellen aktiven Werkzeuge des Eltern-pi, die in `SIDE_TOOLS` stehen (`read`, `bash`, `grep`, `find`, `ls`), nie mehr; sie stehen im Side-Eintrag, und **jeder** Start der Session liest sie aus der eigenen Datei (`session-relation.ts`) und startet pi mit `--tools <liste>` (bzw. `--no-tools`) und `--no-mcp`: kein Werkzeug einer Extension, kein MCP. Ein Side-Eintrag, der sich nicht lesen lässt (Version, Elternteil, Werkzeugnamen nach `[\w-]{1,64}`), wird abgelehnt (409), nie mit allen Werkzeugen geöffnet; ein Eintrag ohne `tools` (von Pi Web) bekommt `read`, `bash`. Die Einrichtung über den Kanal ist geprüft (IDs, Zeit, Name ≤ 200, Typen, Text ≤ 4000), die Werte setzt nur der Server. Side-Chats lassen sich nicht verschachteln oder forken (409). Name aus der ersten Frage nur, solange er „Side chat“ ist. |
| E33 | Subagents (T7.3): Kinder sind eigene Sessions mit eigenem `pi --mode rpc`, gestartet vom Prozessmanager (Prozesslimit, Sidebar, Chat). Die Bridge registriert `Agent`, `get_subagent_result`, `steer_subagent` nur, wenn der Server es für die Session erlaubt; jeder Aufruf ist eine Kanal-Anfrage an den Server. Die Datei des Kinds schreibt der Server vor dem Start (Kopfzeile mit `parentSession`, Name, `pi-web:subagent` mit `resourceSnapshot`, Status `queued`) neben die Datei des Elternteils; Status und Ergebnis schreibt danach die Bridge des Kinds. Hintergrund-Berichte kommen über die Bridge des Elternteils (`sendMessage`, `triggerTurn`) | Nur bei eingeschaltetem Schalter (`builtInEnabled`, kaputte Datei = aus) und nie in einem Kind, Side-Chat oder dem Kontrollprozess; die Werkzeuge sind `model-only` (kein Codemode-Skript startet Kinder). Alles vom Kanal ist unvertraut: Aufrufe per Zod (Prompt ≤ 200 000, Modell ohne Leerzeichen und nicht mit `-` beginnend, IDs `[\w-]`, `wait_timeout` 1 … 2 147 483 s); ein Aufruf erreicht nur die eigenen Kinder (Metadaten-`parentSessionId` gleich der Session der fragenden Bridge), sonst „not found“. Ein Kind läuft mit den eingebauten Werkzeugen seines Profils (`--tools`), `--exclude-tools` der drei Subagent-Werkzeuge (keine Enkel), ohne Skills, Extensions und MCP, außer das Profil schaltet sie ein; **jeder** Start liest das aus der eigenen Datei (`session-relation.ts`), ein beschädigter Snapshot wird abgelehnt (409), nie mit allen Werkzeugen geöffnet. Prompt-Texte gehen als Dateien (privater Ordner `0700`, Dateien `0600`, bis zum Prozessende) an `--system-prompt`/`--append-system-prompt`, nie als Text, den pi als Pfad lesen könnte. Projektprofile (`.pi/agents`, `.agents/agents`) nur in vertrauten Ordnern und nur als eigene Datei im Projekt (kein Symlink, ≤ 64 KiB); Speichern atomar `0600`, fremde Schlüssel bleiben, kaputte Datei nie überschrieben, Projektordner per `realpath` im Projekt. Eine Aufgabe mit `/` am Anfang wird nie als Befehl ausgeführt. Höchstens `maxConcurrent` Kinder gleichzeitig (Warteschlange) |
| E34 | Werkzeug-Freigabe (T7.4, Teil 1): Regeln in `<state>/tool-permissions.json` (Pi2Web, nicht pi), je Regel Werkzeug (mit `*`), für `bash` und pi's Dateiwerkzeuge (`read`, `write`, `edit`, `ls`, `grep`, `find`) ein Befehls- oder Pfadmuster, Aktion erlauben/nachfragen/verbieten; Standard für Aufrufe ohne Regel: erlauben oder nachfragen. Die Bridge registriert beim Laden einen `tool_call`-Handler und fragt den Server vor **jedem** Aufruf (auch verschachtelten aus Codemode-Skripten); „nachfragen“ ist pi's eigener `select`-Dialog (Erlauben, In dieser Session erlauben, Verbieten), den die Seite wie jeden Extension-Dialog zeigt | Ab Werk an, mit Nachfragen für `rm -r…`, `sudo`, `git push --force`/`-f`, `git reset --hard`, `git clean -f…`. Schließt nur Fehler und eingeschleuste Anweisungen aus, ist **keine Sandbox** (das ist T8.1): ein Befehl kann sich hinter einer Variable oder einem vorher geschriebenen Skript verstecken, Pfadregeln gelten nur für pi's Dateiwerkzeuge, nicht für `bash`. Deshalb fail-closed und großzügig beim Verbieten, streng beim Erlauben: ohne Kanal, bei Fehlern oder unbekannter Antwort wird blockiert; eine unlesbare Regeldatei heißt „alles nachfragen“, nie „aus“; ein geschlossener Dialog (auch Stop, über pi's Abort-Signal) heißt verbieten. Nachfragen/Verbieten-Muster prüfen jedes Teilkommando (`;`, `&&`, `|`, `$(…)`, Backticks, Klammern), Anführungszeichen ignoriert (sieht also auch `sh -c "rm -rf /"`), Wörter in Reihenfolge mit Lücken, Programmname auch ohne Pfad; Erlauben-Muster nur als Präfix eines sauber zerlegten Teilkommandos, und jedes Teilkommando braucht eine eigene Regel; Befehls- oder Prozess-Ersetzung, Here-Docs, Umleitung in eine Datei (außer `/dev/null`, `&N`) und führende Variablenzuweisungen machen Erlauben unmöglich. Pfade wie pi sie liest (`@`, `~`, `file://`, Unicode-Leerzeichen), geprüft wörtlich **und** über Symlinks (verbieten: eins genügt, erlauben: beide); ein Muster deckt alles darunter ab, eines ohne `/` jeden Namensbestandteil; Suchwerkzeuge über einem verbotenen Ort werden mit erfasst. Verbieten geht vor Nachfragen vor Erlauben. Kanal-Daten per Zod (Befehl ≤ 1 MB, Pfad ≤ 16 KB); nur Befehl und Pfad gehen über den Kanal, nie der übrige Input. Dialogtext: Steuerzeichen sichtbar gemacht, ≤ 2000 Zeichen. „In dieser Session erlauben“ merkt sich genau Werkzeug + Befehl/Pfad für diese Session, solange der Server läuft (≤ 500), und nur mit dem 128-Bit-Token, das der Server für genau diesen Dialog dieses Prozesses ausgab (einmalig, ≤ 64 offen); nie für Verbote. pi schließt einen Dialog bei Stop, ohne es RPC zu sagen: Der Server bindet jeden eigenen Dialog beim Öffnen an sein Token und schließt ihn auf allen Seiten, wenn die Bridge das Ende meldet (`dismissUi`). Datei `0600`, atomar, ohne Symlink, ≤ 1 MiB, ≤ 500 Regeln, Werkzeugnamen `[\w*?.:-]`, Muster ≤ 2000 Zeichen. Eine andere Extension kann den Input nach der Prüfung ändern: Extensions sind so vertrauenswürdig wie pi selbst. |
| E35 | Werkzeug-Presets (T7.4, Teil 2): Read-only, Default, Full und Chat only des Composers heften die eingebauten Werkzeuge einer Session an, als `pi-web:tool-selection`-Eintrag in pi's Session-Datei (Pi Webs Format, neuester gültiger Eintrag gilt, `cleared` hebt auf). Die Bridge liest ihn bei jedem Start und setzt ihn mit `setActiveTools` über die eingebauten Werkzeuge (auch nach `navigate_tree`, das sonst die im Zweig aufgezeichneten Werkzeuge zurückholt); `get_tools`/`set_tools` gehen über den Kanal (`tools.get`/`tools.set`). Chat only kann pi nicht im Lauf werden: Der Server startet so eine Session (und ihre Kopien und Side-Chats) mit `--no-tools --no-extensions --no-skills --no-prompt-templates --no-themes --no-mcp`, die Bridge gibt jedem Lauf nur die Kontextdateien als System-Prompt (`before_agent_start`); ein Wechsel hinein oder heraus startet pi neu auf derselben Datei. Ein Read-only-Pin oder ein Subagent mit nur lesenden Profil-Werkzeugen führt kein MCP-Werkzeug aus, das sein Server nicht als `readOnlyHint` markiert | Ein Preset ist eine Werkzeug-Auswahl, **keine Freigabe und keine Sandbox**: Die Freigabe-Regeln (E34) gelten in jedem Preset unverändert, Read-only verhindert nur, dass das Modell schreibende Werkzeuge bekommt. Nur eingebaute Namen (`read`, `bash`, `edit`, `write`, `grep`, `find`, `ls`) werden angenommen (Zod am Server, die Bridge prüft erneut), sonst 400; Extension-, MCP- und Code-mode-Werkzeuge bleiben, wie sie sind. `set_tools` ist während eines Laufs und für Side-Chats und Subagents gesperrt (deren Werkzeuge kommen aus ihrem eigenen Eintrag). Chat only lädt pi ohne jede Extension außer der Bridge (explizites `-e`), die dann keine Werkzeuge hat. Die MCP-Sperre ist fail-closed für Read-only: ohne `readOnlyHint` wird blockiert, die Meldung nennt den Grund. Der Startmodus wird bei jedem Öffnen aus der Datei gelesen (zeilenweise, nur passende Zeilen geparst), nie aus der Anfrage, außer beim Anlegen einer neuen Session (`chatOnly`). |
| E36 | Session-Sandbox (T8.1, Teil 1): **nur die Werkzeuge** (`bash`, `!`, pi's Datei-Werkzeuge) laufen in bubblewrap bzw. `sandbox-exec`, pi selbst nicht (Entscheidung des Nutzers 2026-12-04); Wahl als `pi2web:sandbox`-Eintrag in pi's Session-Datei, angewandt von der Bridge, Code in `packages/sandbox` | Vertrauensgrenze: was das Modell ausführt, gegen die Dateien und Geheimnisse des Nutzers. pi, `auth.json` und Provider-Schlüssel bleiben draußen; die Befehle bekommen eine kurze Umgebung (keine Schlüssel, Tokens, `SSH_AUTH_SOCK`). Dateisystem: `--ro-bind / /`, darüber leere tmpfs für Homes, pi's Agent- und Session-Ordner, `/tmp`, `/var/tmp`, Host-Temp, `/run` (damit auch der Bridge-Socket und Docker/D-Bus unerreichbar), dann das Projekt beschreibbar; `--unshare-all` (Netz nur mit `--share-net`), eigenes `/proc`/`/dev`, `--new-session` (kein TIOCSTI), `--die-with-parent`, `--clearenv`. macOS-Profil: Schreiben verboten außer Projekt und eigenem Temp-Ordner, verborgene Ordner gesperrt, Unix-Sockets gesperrt (mit Netz nur mDNSResponder). Der Befehl wird als `exec <sandbox> … -- <shell> -c <befehl>` an pi's eigenes Shell-Backend gegeben, jedes Wort POSIX-quotiert (Test führt die Zeile aus). pi's Datei-Werkzeuge laufen in pi und werden im `tool_call` gegen dieselbe Regel geprüft, Pfade wie pi sie auflöst (`@`, `~`, `file://`), als geschrieben und durch Links; Schreiben nur im Projekt, Suchen nicht von oberhalb eines verborgenen Ordners. Abgelehnt: Ordner mit Steuerzeichen, Ordner, die Home oder pi's Ordner enthalten oder in pi's Ordner liegen. Fail closed: Einschalten erst nach erfolgreicher Probe in genau dieser Sandbox; eine gespeicherte Sandbox, die nicht startet, sperrt `bash`, `!` und Datei-Werkzeuge (Gate und Spawn-Hook, zwei Schlösser); unbekannter Zustand beim Subagent-Start = kein Start. Den Eintrag schreibt nur pi auf Anweisung des Servers; aus der Sandbox ist die Session-Datei nicht erreichbar. Subagents erben die Wahl, Side-Chats und Forks kopieren sie. Grenzen ehrlich benannt: Tools anderer Extensions und MCP-Server laufen außerhalb; außerhalb der Homes bleibt das System lesbar; ohne Sandbox (T8.1 aus) gilt weiter: gleiche Rechte wie der Nutzer |
| E37 | Sandbox-Freigabeliste (T8.1, Teil 2a, Anforderung des Nutzers 2026-12-04): Ordner außer dem Projekt, die eine sandboxed Session lesen oder schreiben darf, in `sandbox-folders.json` im Zustandsordner (Modul `modules/sandbox`), global oder für ein Projekt; die Bridge holt sie bei jedem Aufbau vom Server | Manche Befehle brauchen Dateien außerhalb des Projekts; ohne Freigabe bliebe nur das Abschalten. Fail closed: fehlende oder unlesbare Datei = nichts freigegeben; keine Antwort des Servers = Sandbox startet nicht (die Bridge kennt sonst Pi2Web's Ordner nicht). Der Server antwortet mit dem Ordner des Prozesses, nicht mit dem, den die Bridge nennt. Reihenfolge der Mounts: System nur lesbar, verborgene Ordner leer, freigegebene Ordner (kürzeste zuerst, innere entscheiden), geschützte Ordner wieder leer (pi's Agent- und Session-Ordner, Pi2Web's Zustand, Bridge-Socket), Projekt; die Datei-Werkzeuge prüfen dieselbe Reihenfolge, das macOS-Profil auch. Pi2Web's Zustandsordner ist damit immer verborgen. Grenze: was der Nutzer schreibbar freigibt (Home, Startdateien, Docker-Socket), kann die Sandbox nicht mehr schützen; Einstellungen › Sandbox warnt davor. Teil 2b: dieselbe Datei (`sandbox.json`) hält die Vorgabe pro Projekt für neue Sessions, die der Composer mit `/api/agent/new` schickt; jede Session behält ihre eigene Wahl in ihrer Datei |
