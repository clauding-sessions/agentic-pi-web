# 10 · Build with pi (MVP, D4)

Ein Pi-Agent erzeugt und ändert Workflows per natürlicher Sprache. Er schreibt nie direkt: Jede Änderung ist ein **Vorschlag**, den der Mensch übernimmt oder verwirft.

Module: `lib/workflows/builder/extension.ts` (Tools), `lib/workflows/builder/proposal.ts` (Vorschläge, Diff), `lib/workflows/builder/SKILL.md` (Anleitung für den Agenten), `components/workflows/builder/*`.

## 1. Builder-Session

- Je Workflow höchstens eine aktive Builder-Session. Sie ist eine normale Pi-Session im `cwd` des Workflows (bzw. `~/pi-cwd/` für globale Workflows ohne Projekt) mit dem Meta-Eintrag:
  ```ts
  const WORKFLOW_BUILDER_META_TYPE = "pi-web:workflow-builder";
  interface WorkflowBuilderMetadata { version: 1; workflowId: string; createdAt: string }
  ```
- Sie wird wie eine Workflow-Session in der Sidebar gefaltet (06 §10, Gruppe „Workflow-Läufe“, Untertitel „Builder“) und ist im Editor über das Builder-Panel erreichbar. `WorkflowFile.meta.builderSessionId` merkt sie sich.
- **Ressourcen**: nur die Builder-Tools (§2) plus `read` (nur lesen, zum Ansehen von Projektdateien), keine Schreib-Tools, keine Bash, keine MCP-Server, keine Subagents. Umgesetzt über den Ressourcen-Snapshot (06 §5.1) mit `tools: ["read", …builderTools]`, `loadExtensions: false`, `loadSkills: false`, und dem Builder-Skill als `appendSystemPrompt`.
- **Modell**: Default-Modell von Pi Web; im Panel wie im Chat umschaltbar (`components/ModelSelector.tsx`).

## 2. Tools (`builtin:workflow-builder`)

Registriert von einer eingebauten Extension, die nur in Sessions mit `WORKFLOW_BUILDER_META_TYPE` aktiv ist.

| Tool | Parameter | Ergebnis |
|---|---|---|
| `workflow_get` | – | aktueller Editor-Stand (Draft aus `PUT /builder/draft`, sonst gespeicherte Version) als JSON, ohne Pin-Data über 8 KB |
| `node_types_list` | `category?` | Liste `{ type, displayName, description, group, inputs, outputs }` |
| `node_type_get` | `type` | volle Beschreibung inklusive `properties` |
| `agent_profiles_list` | `cwd?` | eigene Agent-Profile (08 §4 `AgentCatalogEntry`) |
| `models_list` | – | verfügbare Modelle mit Provider, Reasoning-Fähigkeit, Preis |
| `skills_list`, `mcp_servers_list` | `cwd?` | Namen und Beschreibungen |
| `projects_list` | – | bekannte Projektverzeichnisse |
| `workflows_list` | – | andere Workflows (für Execute Workflow / Workflow-Tool) |
| `credentials_list` | – | nur `{ id, name, type }` |
| `workflow_validate` | `workflow` | Issues (01 §2.3) |
| `workflow_propose` | `{ summary, workflow? , patch? }` | `{ proposalId, issues }` oder Validierungsfehler |
| `workflow_test_run` | `{ proposalId, startItems?, realAgents?: false }` | Run-Daten in kompakter Form (je Node Status, Item-Zahl, erste 3 Items gekürzt, Fehler) |

- `workflow_propose` nimmt einen vollständigen Workflow **oder** einen JSON-Patch (RFC 6902) gegen den Stand aus `workflow_get`. Der Server wendet ihn an, normalisiert (IDs vergeben, Namen eindeutig, fehlende Positionen per Tidy-up), validiert ihn und hält ihn im Speicher des Workflow-Managers (max. ein offener Vorschlag je Workflow; ein neuer ersetzt den alten; nach einem Neustart ist er weg, und der Agent erzeugt ihn bei Bedarf neu).
- Validierungsfehler gehen als Tool-Ergebnis mit Liste zurück; der Agent soll sie korrigieren. Ein Vorschlag mit Fehlern wird trotzdem angezeigt (rot markiert), damit der Mensch sieht, woran es hängt.
- `workflow_test_run` führt den Vorschlag im Modus `builder_test` aus. **Agent-Nodes laufen standardmäßig im Dry-Run**: Sie starten keine Session, sondern geben `{ text: "<dry run: Agent '<Profil>' würde mit Prompt … laufen>", dryRun: true }` aus, damit Testläufe nichts kosten. Mit `realAgents: true` fragt das UI den Menschen per Bestätigungsdialog (mit Hinweis auf geschätzte Kosten), bevor es echt ausführt. Trigger werden simuliert (`startItems` oder Beispiel-Items des Trigger-Typs). Execute Command, Git, Read/Write Files und Code-Nodes laufen im Testlauf **nur nach derselben Bestätigung**, da sie Nebenwirkungen haben.
- Der Builder sieht **nie** Credential-Werte, nur Namen und Typen.

## 3. Builder-Skill

`lib/workflows/builder/SKILL.md` wird als Systemprompt-Anhang geladen und ist versioniert. Inhalt (Gliederung):
1. Rolle: Workflows für Pi Web entwerfen; immer über `workflow_propose`, nie Dateien schreiben.
2. Modell: Items, Verbindungen, Sub-Nodes, Expressions (Kurzreferenz aus 03), Trigger-Typen.
3. Vorgehen: erst `workflow_get`, dann Profile, Modelle und Node-Typen nachschlagen, dann kleinste sinnvolle Änderung als Patch vorschlagen, Issues beheben, bei Bedarf Testlauf (Dry-Run).
4. **Eigene Agents bevorzugen (D3)**: passendes Agent-Profil aus `agent_profiles_list` wählen und nur nötige Overrides setzen; neue Inline-Agents nur, wenn kein Profil passt, und dann vorschlagen, ein Profil daraus zu machen.
5. Gute Praxis: Budgets an Agent-Nodes, Fehlerzweig oder Error-Workflow, `markExternalData` bei Webhook-Daten, Read-only-Tools für Agents mit externen Eingaben, sprechende Node-Namen, Sticky Note mit Kurzbeschreibung.
6. Grenzen: keine Credentials erfinden; fehlende Credentials als Issue lassen und dem Menschen sagen, was anzulegen ist.

## 4. Vorschau und Übernahme (UI)

- **Builder-Panel** rechts (360–480 px, verstellbar): eingebettetes `SessionChatPanel` der Builder-Session (Stream, Composer, Stop, Modellwahl). Über dem Composer Beispiel-Chips bei leerem Workflow.
- **Leerer Workflow**: großes Prompt-Feld mittig auf dem Canvas („Beschreibe, was automatisiert werden soll…“). Absenden öffnet das Panel und startet die Session.
- **Vorschau auf dem Canvas**, sobald ein Vorschlag vorliegt:
  - neue Nodes und Kanten mit Akzent-Rahmen und „neu“-Badge, geänderte mit „geändert“-Badge (Klick zeigt die Parameter-Unterschiede im NDV als Vorher/Nachher), entfernte halbtransparent und durchgestrichen;
  - eine Leiste oben: Zusammenfassung des Agenten, Issues-Zähler, **Übernehmen**, **Verwerfen**, **Einzeln prüfen** (Liste der Änderungen mit Häkchen je Node).
  - Während der Vorschau ist der Canvas schreibgeschützt.
- **Übernehmen** wendet den Vorschlag (ganz oder ausgewählte Nodes) als **einen Undo-Schritt** an und speichert mit `source: "builder"`. Bei inzwischen geänderter `versionId` zeigt das UI einen Konflikt („Workflow wurde inzwischen geändert, Vorschlag neu anfordern?“) und schickt dem Agenten automatisch den neuen Stand.
- **Verwerfen** entfernt die Vorschau; der Agent erfährt es beim nächsten `workflow_get` (Tool-Ergebnis enthält `lastProposal: "rejected"`).
- Editor-Änderungen während einer Builder-Unterhaltung werden 1 s entprellt als Draft an den Server gesendet (`PUT /builder/draft`), damit `workflow_get` den aktuellen Stand liefert.

## 5. Grenzen und Kosten
- Max. 64 KB je Tool-Ergebnis (gekürzt mit Hinweis), max. 200 Nodes je Vorschlag.
- Der Builder hat kein eigenes Budget-Limit (D9). Seine Kosten erscheinen in der Session wie bei jedem Chat und in den Insights unter „Builder“.

## 6. Qualitätssicherung
- **Golden-Prompts** (`lib/workflows/builder/__fixtures__/golden/*.json`): Prompt, erwartete Node-Typen und Verbindungen, verbotene Konstrukte. Getestet gegen einen Fake-Provider mit aufgezeichneten Antworten (deterministisch, in CI) und monatlich gegen echte Modelle (manuell bzw. nightly mit Budget, Ergebnisbericht).
- Beispiel-Golden-Prompts:
  1. „Jeden Montag um 8 Uhr soll mein Agent ‚Reviewer‘ die offenen Branches in Projekt X prüfen und mir eine Push-Zusammenfassung schicken.“ → Schedule Trigger (Cron, Mo 08:00), Pi Agent (Profil Reviewer, cwd X), Pi Notify.
  2. „Wenn per Webhook ein Bug-Report kommt, soll ein Agent ihn in Projekt Y analysieren; ist er kritisch, starte einen zweiten Agenten mit Worktree, der einen Fix versucht.“ → Webhook (Header-Auth), Pi Agent mit Output-Parser (`critical: boolean`), If, Pi Agent (isolation worktree), Respond to Webhook.
  3. „Füge einen Fehlerzweig hinzu, der mich benachrichtigt.“ (Änderung eines bestehenden Workflows) → Patch mit `onError: continueErrorOutput` bzw. Error-Workflow-Vorschlag.
