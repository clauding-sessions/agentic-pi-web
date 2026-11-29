# 12 · Sicherheit und Betrieb

## 1. Bedrohungsmodell

| Akteur | Vertrauen | Zugang |
|---|---|---|
| **Besitzer** (Single-User, D2) | vertraut | UI und API hinter Web-Passwort; darf Shell, Code, Agents ausführen |
| **Webhook-Absender** | nicht vertraut | nur `/webhook*` mit der Authentifizierung des jeweiligen Webhooks |
| **Daten aus Triggern** (Webhook-Body, Dateien, Git-Commits, Session-Inhalte) | nicht vertraut | fließen als Items in Expressions, Agent-Prompts, Code |
| **Agent / Modell** | eingeschränkt | handelt mit den Tools, die der Workflow ihm gibt; kann durch Daten manipuliert werden (Prompt-Injection) |
| **Plugins** (P7) | vertraut wie Extensions | in-process |

Schutzziele: (1) Niemand außer dem Besitzer steuert Workflows oder liest Daten; (2) Webhook-Absender können nur das auslösen, was der Webhook erlaubt; (3) Daten werden nie als Code ausgeführt; (4) Secrets verlassen den Server nicht und landen nicht in Logs; (5) ein fehlerhafter Workflow beeinträchtigt nicht den Server.

## 2. Zugriffsschutz (`proxy.ts`)

Ist-Zustand: `config.matcher = ["/", "/login", "/api/:path*"]`. **Nur diese Pfade sind durch Web-Passwort und Request-Prüfungen geschützt.**

Änderungen (MUSS, `// [agentic-fork]`):
1. Matcher um `"/workflows"` und `"/workflows/:path*"` erweitern. Ohne diese Änderung wären die Workflow-Seiten ohne Login abrufbar (die Daten kämen zwar nur über geschützte `/api`-Routen, aber die Seite selbst und ihre Bundles nicht). Ein Test prüft, dass jede Seite unter `app/` (außer `/login` und den öffentlichen Routen unten) vom Matcher erfasst wird.
2. Öffentliche Routen bleiben **außerhalb des Matchers**: `/webhook/*`, `/webhook-test/*`, `/webhook-waiting/*` (nach MVP auch `/form/*`, `/chat/*`). Sie umgehen damit auch `isApiRequestAllowed` (Origin- und Host-Prüfung), was für Aufrufe fremder Dienste nötig ist. Sie haben ihre eigene Authentifizierung (07 §4) und eigene Rate-Limits.
3. `GET /api/workflows/health` wird in `routeRequest()` ohne Login durchgelassen (wie `/api/web-auth`), antwortet dann aber nur mit `{ status }`.
4. **Test-Webhooks** (`/webhook-test`) sind nur gültig, solange der Editor lauscht (max. 120 s).
5. **Warnung ohne Passwort**: Läuft Pi Web ohne `PI_WEB_PASSWORD` und ist an eine Nicht-Loopback-Adresse gebunden (Docker setzt `PI_WEB_HOSTNAME=0.0.0.0`), zeigt der Workflow-Bereich ein dauerhaftes Banner und verweigert das Aktivieren von Workflows mit Agent-Nodes, deren Tools Schreib- oder Shell-Zugriff haben (`unsafe_exposed_instance`). Setting `allowUnprotectedActivation` für den, der es bewusst will.

## 3. Credentials

- Verschlüsselung **AES-256-GCM** mit zufälligem 12-Byte-IV je Datensatz; Format `iv | tag | ciphertext`. Additional Authenticated Data = `id | type`, damit verschobene Datensätze nicht entschlüsseln.
- **Schlüssel**: `PI_WEB_ENCRYPTION_KEY` (32 Byte, Base64 oder Hex) hat Vorrang. Sonst wird beim ersten Start `~/.pi/agent/workflows.key` mit Modus 0600 erzeugt. `key_id` = die ersten 8 Hex-Zeichen von SHA-256 über den Schlüssel.
- **Rotation**: `pi-web workflows rotate-key` (CLI-Befehl in `bin/pi-web-commands.js`) entschlüsselt alle Datensätze mit dem alten und verschlüsselt mit dem neuen Schlüssel in einer Transaktion.
- **Fehlender oder falscher Schlüssel**: Credentials sind nicht lesbar; Nodes, die sie brauchen, schlagen mit `credential_decrypt_failed` fehl; das UI zeigt in Settings › Workflows „Schlüssel passt nicht zu den gespeicherten Credentials“. Es wird nie automatisch ein neuer Schlüssel erzeugt, solange verschlüsselte Datensätze existieren.
- API gibt Secret-Felder nie zurück (`"__secret__"`), wie `lib/mcp-secrets.ts` es für MCP macht.
- **Maskierung**: Vor dem Persistieren von Run-Daten, Trigger-Payloads, Logs und Fehlermeldungen werden (a) alle entschlüsselten Credential-Werte dieser Execution (Strings ≥ 6 Zeichen) und (b) Header `authorization`, `cookie`, `set-cookie`, `x-api-key`, `proxy-authorization` sowie der HMAC-Signaturheader durch `***` ersetzt.
- Pi-Provider-Zugangsdaten (`auth.json`, `models.json`) bleiben in Pis Verantwortung. Workflows wählen nur Modelle; sie sehen nie API-Keys.

## 4. Dateien, Projekte, Prozesse

- Jeder Pfad (Agent-`cwd`, Execute Command, Read/Write Files, File Trigger, Git) MUSS durch `lib/path-security.ts` und die Allow-List in `lib/file-access.ts`; Symlinks hinaus werden abgelehnt.
- **Project Trust**: Workflows laden Projekt-MCP-Server, Projekt-Extensions, Projekt-Agent-Profile und Projekt-Workflows nur in vertrauten Projekten. Ein Trigger löst nie eine Vertrauensentscheidung aus; nicht vertraute Projekte führen zu einem Aktivierungsfehler `project_not_trusted`.
- Execute Command und Python laufen als der Pi-Web-Benutzer. Im Docker-Image ist das der Benutzer `node` ohne Root-Rechte.

## 5. Prompt-Injection

Agents mit Daten aus nicht vertrauten Quellen sind das größte Risiko. Maßnahmen:
1. `markExternalData` (Default an, 06 §3): Expression-Werte im Prompt stehen in `<external-data source="<node>">…</external-data>` und der Prompt bekommt den Hinweis, dass Inhalte darin Daten sind und keine Anweisungen. Das senkt das Risiko, beseitigt es aber nicht.
2. **Warnung im Editor** (Issue `untrusted_input_to_privileged_agent`, Schwere warning): Ein Agent-Node, der von einem Webhook-, File- oder Session-Trigger erreichbar ist und Bash, Write, Edit oder MCP-Server hat. Vorschlag im Hinweis: Read-only-Preset oder Worktree-Isolation.
3. **Worktree-Isolation** für Agents, die Code ändern.
4. **Budgets** und `maxTurns` begrenzen Schaden durch Schleifen.
5. Der Builder (10) folgt diesen Regeln in seinen Vorschlägen.

## 6. Ressourcenschutz

| Schutz | Wert (Default) |
|---|---|
| Expression-Timeout | 1 s |
| Code-Node JS Heap / Timeout | 256 MB / 30 s |
| Code-Node Python Speicher / Timeout | 512 MB / 30 s |
| Webhook Body | 16 MB |
| Webhook Rate-Limit | 60/min je Webhook, 600/min global |
| Items je Node-Ausgabe / JSON je Run | 10 000 / 16 MB |
| Binärdaten je Execution | 100 MB |
| Node-Ausführungen je Execution | 10 000 |
| Gleichzeitige Executions / Queue | 5 / 1 000 |
| Sub-Workflow-Tiefe | 10 |

## 7. Audit

`audit_log` erfasst: Aktivieren, Deaktivieren, Speichern (nur Versions-ID), Löschen, Import, Credential anlegen/ändern/löschen/verwenden (nur ID und Node), manuelle Ausführungen, Retry, Stop, Builder-Übernahmen, Schlüsselrotation, Settings-Änderungen. Aufbewahrung 90 Tage. Ansicht in Settings › Workflows › Audit (Tabelle, Filter).

## 8. Betrieb im Container (D1)

### 8.1 Dockerfile (Runtime-Stage)
- `apt-get install … bash ca-certificates git` **plus `python3`** (D6; bookworm liefert 3.11). Optional ein Build-Arg `WITH_PYTHON=1` (Default 1), damit schlanke Images möglich bleiben.
- `HEALTHCHECK` von `fetch(/)` auf `GET /api/workflows/health` umstellen: gesund bei `ready` oder `passive`.
- `STOPSIGNAL SIGTERM` (Default) und in `compose.yaml` `stop_grace_period: 45s` (≥ Shutdown-Grace + 10 s).
- Volume für `/home/node/.pi` (enthält `agent/workflows*`, Sessions, Key-Datei) und für Projektverzeichnisse.

### 8.2 Umgebungsvariablen

| Variable | Default | Bedeutung |
|---|---|---|
| `PI_WEB_PUBLIC_URL` | – | Basis-URL für Webhook-, Resume- und Session-Links |
| `PI_WEB_ENCRYPTION_KEY` | – | Credential-Schlüssel |
| `PI_WEB_WORKFLOWS` | `1` | `0` schaltet den Workflow-Manager ab (nur Chat) |
| `PI_WEB_WORKFLOW_SHUTDOWN_GRACE_MS` | 30 000 | Wartezeit für laufende Executions beim Beenden |
| `PI_WEB_WORKFLOW_SESSION_IDLE_MS` | 120 000 | Default für `keepSessionAliveMs` (06 §3) |
| `PI_WEB_WEBHOOK_SYNC_TIMEOUT_MS` | 300 000 | max. Wartezeit bei `responseMode: lastNode` |
| `PI_WEB_WORKFLOW_ENV_ALLOW` | – | erlaubte Variablen für `$env` |
| `PI_WEB_WORKFLOW_JS_ALLOW`, `PI_WEB_WORKFLOW_JS_MODULES_DIR` | – | erlaubte Module im JS-Code-Node |
| `PI_WEB_WORKFLOW_PYTHON` | `python3` | Interpreter für den Python-Code-Node |
| `PI_WEB_WORKFLOW_LOG_LEVEL` | `info` | `debug` protokolliert Node-Ein-/Ausgaben (gekürzt, maskiert) |

Die übrigen Einstellungen liegen in der DB (`settings`) und werden in Settings › Workflows bearbeitet.

### 8.3 Reverse Proxy
`docs/workflows-deploy.md` (neu) mit Beispielen für **Caddy** und **nginx**:
- `/webhook*` öffentlich, mit Request-Body-Limit und Timeouts ≥ `PI_WEB_WEBHOOK_SYNC_TIMEOUT_MS`;
- alles andere nur über VPN oder IP-Allow-List zusätzlich zum Web-Passwort (Empfehlung);
- SSE: `proxy_buffering off` (nginx) für `/api/**/events` (wie für die bestehenden Agent-Streams, siehe `docs/http2.md`);
- `X-Forwarded-*`-Header, damit Webhook-URLs ohne `PI_WEB_PUBLIC_URL` korrekt abgeleitet werden.

### 8.4 Graceful Shutdown
In `instrumentation-node.ts` vor `closeAllAgentEventStreams()`:
1. Manager auf `draining`: keine neuen Trigger, Webhooks antworten 503 mit `Retry-After: 30`.
2. Laufende Executions bis zur Grace-Zeit weiterlaufen lassen; danach abbrechen (`canceled`, Grund `shutdown`), Stack persistieren.
3. Wartende Executions bleiben `waiting`.
4. Lock freigeben, DB schließen (`PRAGMA wal_checkpoint(TRUNCATE)`).

### 8.5 Backup und Wiederherstellung
- `POST /api/workflows/backup` bzw. `pi-web workflows backup <ziel>`: `VACUUM INTO` für die DB, Kopie von `workflows/` und `workflow-data/` (optional ohne Binärdaten), Manifest mit Versionen. **Die Key-Datei wird nicht mitgesichert**; der Befehl weist darauf hin.
- Wiederherstellung: Pi Web stoppen, Dateien zurückkopieren, starten; Migrationen laufen wie gewohnt.

### 8.6 Beobachtbarkeit
- Logs mit Präfix `[pi-web:workflow]` und Schlüssel-Wert-Paaren (`exec=… wf=… node=… status=… ms=…`).
- Debug-Panel-Abschnitt „Workflows“ (`components/DebugPanel.tsx`): Manager-Status, Lock-Inhaber, nächste Fälligkeiten (20), Queue, laufende und wartende Executions mit Node und Dauer, offene Webhook-Registrierungen, Worker-Pool-Auslastung, DB-Größe.
- `GET /api/workflows/health` für Monitoring.
