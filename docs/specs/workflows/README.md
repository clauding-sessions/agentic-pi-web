# Spezifikation: Agentic Workflows

Detailspezifikation zum Plan [`docs/plans/agentic-workflows.md`](../../plans/agentic-workflows.md). Der Plan sagt **was und warum**, diese Dokumente sagen **wie genau**. Bei Widersprüchen gilt diese Spezifikation; der Plan wird dann nachgezogen.

## Dokumente

| Nr. | Dokument | Inhalt | Phase |
|---|---|---|---|
| 01 | [Datenmodell](01-data-model.md) | Typen, JSON-Dateien, SQLite-Schema, Migrationen, Pruning | P0 |
| 02 | [Execution-Engine](02-engine.md) | Ausführungsreihenfolge, Items, Fehler, Retry, Abbruch, Resume, Concurrency, Recovery | P0/P4/P5 |
| 03 | [Expressions](03-expressions.md) | Syntax, Kontextvariablen, Sandbox, Vorschau, Autocomplete | P0/P2 |
| 04 | [Code-Node](04-code-node.md) | JavaScript-Worker, Python-Subprozess, Limits | P4 |
| 05 | [Core-Nodes](05-core-nodes.md) | Parameter und Verhalten aller Kern-Nodes außer Agent und Trigger | P0/P4 |
| 06 | [Pi Agent](06-pi-agent.md) | Agent-Node, Agent-Profile, Sub-Nodes, Session-Integration, Änderungen an `rpc-manager` | P0/P3a |
| 07 | [Trigger](07-triggers.md) | Trigger-Manager, Aktivierung, alle Trigger-Nodes, Webhooks | P2 |
| 08 | [API](08-api.md) | Alle Routen mit Request, Response und Fehlercodes | P0–P5 |
| 09 | [UI](09-ui.md) | Seiten, Canvas, Node Creator, NDV, Executions, Shortcuts, Mobil, i18n | P1–P5 |
| 10 | [Build with pi](10-builder.md) | Builder-Session, Tools, Validierung, Vorschau-Diff | P3b |
| 11 | [Plugin-Schnittstelle](11-plugins.md) | `NodeType`, `CredentialType`, Manifest, Registry, Lebenszyklus | P0 (intern), P5 (Spezifikation), P7 |
| 12 | [Sicherheit & Betrieb](12-security-ops.md) | Bedrohungsmodell, Credentials, Webhook-Auth, Docker, Umgebungsvariablen, Backups | P2/P5 |
| 13 | [Tests & Abnahme](13-testing.md) | Teststufen, Abnahmekriterien je Phase | alle |

## Entscheidungen

| # | Thema | Entscheidung |
|---|---|---|
| D1 | Betrieb | Server/Docker, 24/7 |
| D2 | Nutzer | Single-User (ein Web-Passwort) |
| D3 | Integrationen | Keine App-Integrationen im Kern; eigene Agents im Workflow; Konnektoren später als Plugins |
| D4 | MVP | „Build with pi“ im MVP; n8n-Import, Human-in-the-loop, Chat- und Form-Trigger danach |
| D5 | Format | n8n-Struktur, eigene Typnamen `pi.*` / `core.*` |
| D6 | Code-Node | JavaScript und Python |
| D7 | Speicher | Workflows als JSON-Dateien, alles andere in SQLite |
| D8 | Agent-Profile | Eine gemeinsame Quelle mit den Chat-Subagents |
| D9 | Budget | Kein globales Budget; Grenzen pro Workflow und pro Agent-Node |
| D10 | Theme | Pi-Web-Themes und Tokens, n8n-Layout |
| D11 | Erste Plugins | HTTP Request → E-Mail (SMTP/IMAP) → GitHub → Chat-Dienst (offen: welcher) |

## Konventionen

- **MUSS / SOLL / KANN** im Sinne von RFC 2119 (MUST / SHOULD / MAY).
- Bezeichner im Code sind Englisch, Texte in der Doku Deutsch. UI-Texte laufen ausschließlich über `lib/i18n` mit dem Präfix `workflows.`.
- Alle Pfade sind relativ zum Repository-Root. Neue Module liegen unter:
  ```
  lib/workflows/            Server-Logik (Engine, DB, Registry, Nodes, Trigger, Builder)
  lib/workflows/nodes/      ein Modul je Node-Typ
  lib/workflows/client/     Client-seitige Helfer (Canvas-State, Undo, Clipboard)
  app/api/workflows/        API-Routen
  app/workflows/            Seiten des Workflow-Bereichs
  app/webhook*/             öffentliche Webhook-Routen
  components/workflows/     React-Komponenten
  ```
- Eingriffe in bestehende Dateien tragen den Kommentar `// [agentic-fork]` (siehe Plan §9).
- Zeiten werden als ISO-8601-Strings in UTC gespeichert, Dauern in Millisekunden, Kosten in USD als `number`.
- IDs: Workflows, Executions, Credentials und Nodes nutzen `nanoid(16)` (URL-sicher). Pi-Session-IDs bleiben die von Pi.

## Glossar

| Begriff | Bedeutung |
|---|---|
| **Workflow** | Graph aus Nodes und Verbindungen plus Settings |
| **Node** | Ein Schritt im Workflow; eine Instanz eines **Node-Typs** |
| **Item** | Ein Datensatz `{ json, binary?, pairedItem? }`; Nodes verarbeiten Arrays von Items |
| **Execution** | Ein Lauf eines Workflows mit allen Run-Daten |
| **Run** | Eine Ausführung eines Nodes innerhalb einer Execution (ein Node kann in Schleifen mehrere Runs haben, `runIndex`) |
| **Trigger** | Node ohne main-Eingang, der Executions startet |
| **Root-Node / Sub-Node** | Cluster-Prinzip: ein Root-Node (Pi Agent) bekommt Konfiguration von Sub-Nodes über `ai_*`-Verbindungen |
| **Agent-Profil** | Gespeichertes Profil aus Settings › Agents (`SubagentProfile`, `lib/subagents.ts`) |
| **Aktivieren** | Trigger eines Workflows scharf schalten (Produktionsmodus) |
| **Manuelle Ausführung** | Lauf aus dem Editor; nutzt Pin-Data, zählt nicht gegen Concurrency-Limits |
| **Pin-Data** | Fest hinterlegte Ausgabe eines Nodes, nur im Editor wirksam |
