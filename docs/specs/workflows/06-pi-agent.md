# 06 · Pi Agent

Der Pi Agent ist der Kern des Workflow-Modus: **ein eigener Agent (Profil) läuft mit Prompt, Modell, Subagent-Modellen, Skills, MCP-Servern und Tools**, ausgelöst durch einen Trigger. Jeder Lauf ist eine echte Pi-Session.

Module: `lib/workflows/nodes/pi-agent.ts` (Node), `lib/workflows/agent/plan.ts` (Konfiguration auflösen), `lib/workflows/agent/session.ts` (Session anlegen, Prompt senden, auf Ende warten), `lib/workflows/agent/output.ts` (Ausgabe und Structured Output), `lib/workflows/agent/subnodes/*.ts`.

## 1. Node-Typen

| Typ | Rolle | Verbindung zum Agent | Anzahl am Agent |
|---|---|---|---|
| `pi.agent` | Root-Node | main rein, main raus (+ Error-Ausgang) | – |
| `pi.model` | Sub-Node | `ai_model` | 0..1 |
| `pi.subagent` | Sub-Node | `ai_subagent` | 0..n |
| `pi.skills` | Sub-Node | `ai_skills` | 0..1 |
| `pi.mcp` | Sub-Node | `ai_mcp` | 0..1 |
| `pi.tools` | Sub-Node | `ai_tools` | 0..1 |
| `pi.workflowTool` | Sub-Node | `ai_tool` | 0..n |
| `pi.memory` | Sub-Node | `ai_memory` | 0..1 |
| `pi.outputParser` | Sub-Node | `ai_outputParser` | 0..1 |

Sub-Nodes sind optional. Ein Agent-Node ohne Sub-Nodes läuft vollständig aus seinem Profil (oder mit Pis Defaults).

## 2. Agent-Profile (D3, D8)

- Quelle sind **dieselben Profile wie für Chat-Subagents**: `listSubagentProfiles(cwd)` / `resolveSubagentProfile(cwd, name)` in `lib/subagents.ts` (Scopes builtin, global, workspace, project). Es gibt keine zweite Profilliste.
- Der Node Creator zeigt jedes **aktivierte** Profil (`enabled: true`) als Eintrag unter „Agents“. Profile aus dem Projekt-Scope erscheinen nur für Workflows, deren Agent-Node dieses Projekt als `cwd` hat (das Profil wird beim Lauf gegen das `cwd` des Nodes aufgelöst).
- Ein Node speichert **nur den Profilnamen** (`agentProfile`) und seine Overrides. Beim Lauf wird das Profil aufgelöst und **eingefroren** in `execution_data.resolved_profiles` gespeichert (Nachvollziehbarkeit, Retry „mit Original“).
- „Als neues Agent-Profil speichern“ erzeugt aus der aktuellen Inline-Konfiguration ein Profil über `saveSubagentProfile()` (Scope global oder Projekt) und setzt `agentProfile` auf den neuen Namen. Danach sind Chat und Workflow damit gleichermaßen bedient.

## 3. Parameter von `pi.agent`

| Parameter | Typ | Default | ƒ | Beschreibung |
|---|---|---|---|---|
| `agentProfile` | Profil-Picker \| leer | leer (inline) | nein | Basis-Konfiguration |
| `cwd` | Projekt-Picker | Projekt, in dem der Workflow angelegt wurde | ja | MUSS ein bekanntes, erlaubtes Projektverzeichnis sein (`lib/file-access.ts`) |
| `isolation` | `off` \| `worktree` | Profil, sonst `off` | nein | Git-Worktree pro Lauf (§9) |
| `worktreeCleanup` | `always` \| `onSuccess` \| `never` | `onSuccess` | nein | |
| `prompt` | Text, mehrzeilig | – (Pflicht) | ja | Aufgabe an den Agenten |
| `promptSource` | `define` \| `fromInput` | `define` | nein | `fromInput`: Feld `chatInput` bzw. `prompt` des Eingangs-Items (n8n-Konvention) |
| `attachments` | Liste Binärfelder | [] | ja | Bilder und Dateien aus Items; Bilder als Bildanhang (`lib/image-attachments.ts`), andere Dateien werden in ein Temp-Verzeichnis im `cwd` (`.pi-web/workflow-inputs/<execId>/`) geschrieben und im Prompt als Pfad genannt |
| `systemPromptMode` | `profile` \| `append` \| `replace` | `profile` | nein | |
| `systemPrompt` | Text | | ja | bei append/replace |
| `markExternalData` | boolean | true | nein | Werte aus Expressions werden im Prompt in `<external-data>`-Blöcke gesetzt, mit dem Hinweis, dass ihr Inhalt Daten und keine Anweisungen sind (Prompt-Injection-Dämpfung, siehe 12) |
| `executionMode` | `eachItem` \| `once` | `eachItem` | nein | `once` = `executeOnce`; der Prompt bekommt dann `$input.all()` über Expressions |
| `parallelItems` | number | 1 | nein | 1..8, wie viele Items gleichzeitig laufen (jeweils eigene Session; zählt gegen Subagent-`maxConcurrent` nicht, aber gegen Provider-Drosselung) |
| `sessionMode` | `new` \| `persistent` \| `forkTemplate` | `new` | nein | §6 |
| `memoryKey` | Text | `default` | ja | bei persistent |
| `templateSessionId` | Session-Picker | | nein | bei forkTemplate |
| `subagents` | `connected` \| `all` \| `none` | `connected` | nein | §5.2 |
| `limits.maxTurns` | number | Profil, sonst 50 | nein | |
| `limits.timeoutMs` | number | 1 800 000 (30 min) | nein | |
| `limits.maxCostUsd` | number | leer | nein | gilt für diese Session inklusive ihrer Subagents |
| `limits.maxTokens` | number | leer | nein | |
| `dialogPolicy` | `cancel` \| `fail` | `cancel` | nein | §7; `escalate` kommt mit Human-in-the-loop (nach MVP) |
| `waitForSubagents` | boolean | true | nein | Lauf endet erst, wenn alle Hintergrund-Subagents fertig sind und ihr Ergebnis verarbeitet wurde |
| `output.includeTranscript` | `none` \| `final` \| `messages` | `none` | nein | `messages`: alle Nachrichten der Session als Array im Item |
| `output.includeWrittenFiles` | boolean | true | nein | |
| `keepSessionAliveMs` | number | 120 000 | nein | Idle-Zeit nach dem Lauf, bevor der Wrapper freigegeben wird (Datei bleibt) |

Die Node-Settings (Retry, onError, alwaysOutputData) gelten wie bei allen Nodes. **Retry erzeugt eine neue Session** (bei `persistent`: denselben Verlauf, neuer Prompt mit Hinweis auf den Abbruch).

## 4. Auflösung der Konfiguration

`resolveAgentPlan(node, subNodes, item, ctx) → AgentPlan`. Vorrang (oben gewinnt):

| Feld | 1. Node/Sub-Node-Override | 2. Agent-Profil | 3. Pi-Default |
|---|---|---|---|
| Modell, Thinking | `pi.model` | `profile.model` (Format `provider/modelId[:level]`, `parseSubagentModel`) und `profile.thinking` | Default-Modell aus `lib/default-preferences.ts` |
| Systemprompt | `systemPromptMode`/`systemPrompt` | `profile.systemPrompt` und `promptMode` | Pis Systemprompt |
| Tools | `pi.tools` | `profile.tools`, `extensionTools`, `disallowedExtensionTools` | Coding-Tools |
| Extensions | `pi.tools.extensions` | `profile.extensions` / `loadExtensions` | alle aktivierten |
| Skills | `pi.skills` | `profile.skills` / `loadSkills` | On-Demand-Discovery |
| MCP | `pi.mcp` | `profile.mcp` (`on` = alle Server) | aus |
| Code mode | `pi.mcp.exposure = codemode` | `profile.codemode` | Settings-Default |
| maxTurns | `limits.maxTurns` | `profile.maxTurns` | 50 |
| Isolation | `isolation` | `profile.isolation` | off |

Das Ergebnis ist ein `AgentPlan`:

```ts
interface AgentPlan {
  cwd: string;                                   // ggf. Worktree-Pfad
  model: { provider: string; modelId: string }; thinkingLevel?: ThinkingLevel;
  fallbackModels: { provider: string; modelId: string; on: FallbackTrigger[] }[];
  resourceSnapshot: WorkflowResourceSnapshot;    // §5.1
  subagentPolicy: SubagentPolicy;                // §5.2
  workflowTools: WorkflowToolSpec[];             // §5.3
  prompt: string; images: ImageContent[];
  limits: { maxTurns: number; timeoutMs: number; maxCostUsd?: number; maxTokens?: number };
  outputParser?: { schema: JsonSchema; maxCorrections: number };
  profileName?: string; profileHash: string;    // Hash über die aufgelöste Konfiguration (§6)
}
```

Fehler bei der Auflösung (Profil fehlt, Modell unbekannt, Skill oder MCP-Server unbekannt, `cwd` nicht erlaubt) sind `invalid_parameter`-Fehler des Nodes und werden nicht wiederholt.

## 5. Session-Ressourcen

### 5.1 Ressourcen-Snapshot (Wiederverwendung des Subagent-Mechanismus)
Pi Web speichert für Subagent-Sessions einen `SubagentResourceSnapshot` (Tools, Skills, Extensions, MCP, Code mode, Systemprompt-Anhang) in der Session-Datei, und `startRpcSession()` baut die Session beim Öffnen daraus (`readSubagentSessionResources`). **Workflow-Sessions nutzen denselben Mechanismus.** Dadurch behält eine Workflow-Session ihre Konfiguration auch dann, wenn sie später im Chat geöffnet oder nach einem Idle-Ende neu gestartet wird.

```ts
// neu: lib/workflows/agent/meta.ts
export const WORKFLOW_RUN_META_TYPE = "pi-web:workflow-run";
interface WorkflowRunMetadata {
  version: 1;
  workflowId: string; workflowName: string;
  executionId: string; nodeId: string; nodeName: string;
  runIndex: number; itemIndex: number;
  agentProfile?: string; profileHash: string;
  createdAt: string;
  resourceSnapshot: WorkflowResourceSnapshot;
  subagentPolicy: SubagentPolicy;
  workflowTools: WorkflowToolSpec[];
  worktreePath?: string; worktreeBranch?: string;
  memoryKey?: string;                            // persistent
}
// = SubagentResourceSnapshot + Auswahl einzelner MCP-Server
interface WorkflowResourceSnapshot extends SubagentResourceSnapshot {
  mcpServers?: string[];                         // fehlt = alle (wie mcp: true heute)
  mcpExposure?: "direct" | "toolSearch" | "codemode";
}
```

### 5.2 Subagents (`pi.subagent`)

| Parameter | Typ | Default |
|---|---|---|
| `profile` | Profil-Picker | Pflicht |
| `model` | Modell-Picker | leer = Profil |
| `thinking` | Level | leer = Profil |
| `maxTurns` | number | leer = Profil |
| `isolation` | `inherit` \| `off` \| `worktree` | inherit |
| `runInBackground` | `inherit` \| `true` \| `false` | inherit |

```ts
interface SubagentPolicy {
  mode: "none" | "allowed" | "all";
  allowed: string[];                             // Profilnamen (mode "allowed")
  overrides: Record<string, { model?: string; thinking?: ThinkingLevel; maxTurns?: number;
                              isolation?: "off" | "worktree"; runInBackground?: boolean }>;
}
```

- `subagents: connected` → `mode: "allowed"` mit den angeschlossenen Profilen (keine angeschlossen → `none`); `all` → alle aktivierten Profile, Overrides der angeschlossenen gelten trotzdem; `none` → die Subagent-Tools (`Agent`, `get_subagent_result`, `steer_subagent`) werden der Session nicht gegeben.
- Ist der eingebaute Subagent-Schalter in Settings › Agents aus (`isBuiltInSubagentsEnabled()`), und der Node verlangt Subagents, ist das ein Validierungsfehler `subagents_disabled` (der Workflow übergeht die globale Einstellung nicht).
- **Anpassung in `lib/subagent-runtime.ts`** beim Start eines Subagents: Hat die Eltern-Session einen `WORKFLOW_RUN_META_TYPE`-Eintrag, gilt dessen `subagentPolicy`:
  1. Profil nicht erlaubt → Tool-Fehler `subagent_profile_not_allowed` mit Liste der erlaubten Profile (der Agent kann reagieren).
  2. Overrides werden angewendet. **Vorrang beim Modell: Workflow-Override > Modell im Tool-Aufruf > Profil > Eltern-Modell.** Der Workflow-Autor legt das Subagent-Modell also verbindlich fest.
- Kosten und Tokens der Subagent-Sessions zählen zum Budget des Agent-Nodes und der Execution. Sie werden über die Subagent-Run-Infos (`getSubagentRun`) und deren Session-Stats eingesammelt.

### 5.3 Weitere Sub-Nodes

**`pi.model`**
| Parameter | Typ | Default |
|---|---|---|
| `model` | Modell-Picker (`/api/models?cwd=`) | Pflicht |
| `thinking` | Level (nur wenn das Modell Reasoning kann) | Modell-Default |
| `fallbacks` | Liste `{ model, on: ["rate_limit","overloaded","provider_error","context_overflow"] }` | [] |

Fallback-Ablauf: Endet ein Run mit einem Provider-Fehler, nachdem Pis eigene Retries erschöpft sind, und passt die Fehlerklasse zu `on`, wechselt der Node das Modell (`set_model`) und sendet: den ursprünglichen Prompt, falls noch keine Assistant-Ausgabe existiert, sonst „Der vorige Versuch brach mit einem Provider-Fehler ab. Setze die Aufgabe fort.“ Jeder Fallback wird als Hinweis im Run protokolliert.

**`pi.skills`**: `mode: all | none | selected`, `skills: string[]` (Picker aus `/api/skills?cwd=`). Wird zu `loadSkills` / `skills` im Snapshot.

**`pi.mcp`**: `servers: string[]` (Picker aus der MCP-Übersicht für `cwd`; Projekt-Server nur bei vertrautem Projekt), `exposure: direct | toolSearch | codemode` (Default: Settings-Default). Wird zu `mcp: true`, `mcpServers`, `mcpExposure`, `codemode`.

**`pi.tools`**: `preset: coding | readOnly | chatOnly | custom` (aus `lib/tool-presets.ts`), `tools: string[]` (bei custom), `extensions: all | none | selected`, `extensionNames: string[]`, `allExtensionTools: boolean`.

**`pi.workflowTool`**
| Parameter | Typ | Beschreibung |
|---|---|---|
| `name` | Text `[a-z][a-z0-9_]{0,63}` | Tool-Name für das Modell |
| `description` | Text | wann und wofür das Tool zu nutzen ist |
| `workflowId` | Workflow-Picker | Ziel-Workflow (mit Execute-Workflow-Trigger) |
| `inputSchema` | JSON-Schema | Parameter des Tools; Default aus dem Input-Schema des Ziel-Triggers |
| `timeoutMs` | number | 300 000 |

Die Tools werden von einer neuen **eingebauten Extension `builtin:workflow-tools`** registriert (Muster wie `lib/builtin-extensions.ts`). Sie liest `workflowTools` aus dem Meta-Eintrag der Session und funktioniert deshalb auch nach dem Wiederöffnen. Ein Aufruf startet eine Execution im Modus `integrated` und liefert die Ausgabe-Items als JSON-Tool-Ergebnis (max. 64 KB, sonst gekürzt mit Hinweis).

**`pi.memory`**: `type: session | window`. *session* setzt `sessionMode: persistent` (der Pi-Verlauf ist das Gedächtnis). *window* hängt die Ausgaben (`text`) der letzten `windowSize` (Default 5) erfolgreichen Läufe dieses Nodes mit gleichem `memoryKey` als Kontextblock vor den Prompt, bei frischer Session.

**`pi.outputParser`**: `schemaType: fromExample | manual`, `example` (JSON) bzw. `schema` (JSON Schema, geprüfte Teilmenge: `type`, `properties`, `required`, `items`, `enum`, `const`, `minimum`, `maximum`, `minLength`, `maxLength`, `pattern`, `anyOf`, `oneOf`, `additionalProperties`), `maxCorrections` (Default 2).

## 6. Session-Modi

| Modus | Verhalten |
|---|---|
| `new` | Jede Ausführung (je Item) bekommt eine neue Session |
| `persistent` | Session je `(workflowId, nodeId, memoryKey)` aus `persistent_agent_sessions`. Gibt es sie und ihre Datei, wird sie geöffnet und der Prompt angehängt; sonst neu angelegt. Läufe mit demselben Schlüssel werden **serialisiert** (Mutex pro Schlüssel). Ändert sich `profileHash` (andere Tools, Skills, Modell …), wird eine neue Session begonnen und die alte bleibt im Verlauf verlinkt; Option `keepSessionOnConfigChange` (Default false) verhindert das. Pi-Kompaktierung greift wie im Chat |
| `forkTemplate` | Kopiert die Vorlagen-Session (`forkSessionBranch()`, `lib/session-fork.ts`) und hängt den Meta-Eintrag an die Kopie. So startet der Agent mit vorbereitetem Kontext |

## 7. Ablauf eines Laufs

```
1  plan = resolveAgentPlan(...)                                   // §4
2  Budget-/Slot-Prüfung (02 §9, §10), Provider-Drosselung
3  ggf. Worktree anlegen (§9) → plan.cwd
4  Session-Datei anlegen:
     sm = SessionManager.create(plan.cwd)          (bzw. open/fork, §6)
     sm.appendCustomEntry(WORKFLOW_RUN_META_TYPE, meta)
     sm.appendSessionInfo(`${workflowName} · ${nodeName}`)
     Datei schreiben (wie persistChildSession() in lib/subagent-runtime.ts)
5  { session } = await startRpcSession(sessionId, sessionFile, undefined,
                    { initialModel: plan.model, thinkingLevel: plan.thinkingLevel })
     → startRpcSession liest den Snapshot (verallgemeinert, §10) und baut Tools, Skills, MCP, Extensions
6  Agent-Run in execution_agent_runs eintragen; Hinweis „Session öffnen“ ins NDV
7  unsubscribe = session.onEvent(handler):
     message_end (assistant) → Usage → ctx.addCost(), Knoten-Limits prüfen
     turn_end                → Turn zählen (wie maxTurns in lib/subagent-runtime.ts)
     extension_ui_request    → §8
     text-/tool-Events       → ctx.sendProgress() (gedrosselt auf 4/s)
8  await session.send({ type: "prompt", message: plan.prompt, images })
9  warten auf Ruhe: !session.isRunning() && (!waitForSubagents || !hasUnsettledSubagentRun(sessionId)),
   500 ms stabil (ein Subagent-Ende startet einen neuen Turn in der Eltern-Session)
     parallel: ctx.signal, timeoutMs, maxTurns, maxCostUsd, maxTokens → session.send({ type: "abort" })
10 Ergebnis: get_last_assistant_text, get_session_stats, extractTurnWrittenFiles(), stopReason
11 Output-Parser (§11), ggf. Korrektur-Prompts in derselben Session (zurück zu 8)
12 Fallback-Modell bei Provider-Fehler (§5.3)
13 unsubscribe; Idle-Timer auf keepSessionAliveMs; Worktree-Cleanup gemäß Policy
14 Ausgabe-Item (§11); execution_agent_runs abschließen
```

- Schritt 5 nutzt die öffentliche Pi-Web-Funktion; das Verhalten der Session (Extensions, Kompaktierung, Retries) ist dasselbe wie im Chat.
- Der Prompt gilt als User-Nachricht der Session. In der Sidebar und im Chat erscheint er normal.
- **Abbruch** sendet `abort`. Reagiert die Session nicht binnen 10 s (hängendes Tool), greift das vorhandene Force-Shutdown-Verhalten der Stop-Logik von `rpc-manager`; der Node meldet `canceled`.

## 8. Extension-Dialoge ohne Zuschauer

Extensions können blockierende Dialoge öffnen (`select`, `confirm`, `input`, `editor`, Custom-UI). Im Chat beantwortet sie ein Mensch; in einem Workflow ist niemand da.

- Der Node hört `extension_ui_request`. Bei einem **blockierenden** Request (`isBlockingExtensionUiRequest`):
  - `dialogPolicy: cancel` → sofort `session.send({ type: "extension_ui_response", id, cancelled: true })`; Hinweis im Run „Dialog ‚<Titel>‘ der Extension X wurde abgebrochen“. Das entspricht dem, was Pi Web heute tut, wenn beim Idle-Cleanup niemand antwortet.
  - `dialogPolicy: fail` → Abbruch des Laufs mit Fehler `dialog_requires_input` (Titel und Extension im Fehler).
  - Ist die Session gerade **im Browser geöffnet** (mindestens ein Event-Stream der Seite verbunden), wartet der Node bis zu 60 s, damit der Mensch antworten kann, bevor die Policy greift.
- Nicht blockierende Requests (`notify`, `setStatus`, `setWidget`) werden als Hinweise am Run gesammelt (max. 50).

## 9. Worktree-Isolation

- Nur für Git-Projekte. Anlegen über `lib/worktree.ts` (gleiche Logik wie Subagent-Isolation): Branch `pi-workflow/<workflowSlug>/<execShort>-<node>`, Pfad neben den übrigen Worktrees.
- `worktreeCleanup`: *always* entfernt Worktree und Branch nach dem Lauf; *onSuccess* nur bei Erfolg (bei Fehler bleibt er zur Analyse); *never* nie. Ein Worktree mit uncommitteten Änderungen wird bei *always* trotzdem entfernt, aber vorher als Patch in die Binärdaten des Items gesichert (`worktreePatch`).
- Ausgabe enthält `worktreePath`, `worktreeBranch`, `worktreeRemoved`.

## 10. Änderungen an bestehendem Code

| Datei | Änderung |
|---|---|
| `lib/subagents.ts` | `readSubagentSessionResources()` zu `readSessionResources(entries)` verallgemeinern: liest den Snapshot aus `SUBAGENT_META_TYPE` **oder** `WORKFLOW_RUN_META_TYPE`. Snapshot-Typ um `mcpServers?`, `mcpExposure?` erweitern |
| `lib/rpc-manager.ts` | `startRpcSession()` nutzt `readSessionResources()`; MCP-Host filtert auf `mcpServers` (über die bestehende Policy-Extension `createSubagentMcpPolicyExtension`); `builtin:workflow-tools` laden, wenn `workflowTools` nicht leer ist. Keine weiteren Optionen nötig, die Konfiguration steckt in der Session-Datei |
| `lib/subagent-runtime.ts` | `subagentPolicy` der Eltern-Session anwenden (§5.2) |
| `lib/builtin-extensions.ts` | `builtin:workflow-tools` registrieren |
| `lib/session-reader.ts`, `lib/types.ts` | neue `relation`: `{ kind: "workflow"; workflowId; workflowName; executionId; nodeName }` aus dem Meta-Eintrag |
| `lib/session-family.ts`, `components/SessionSidebar.tsx` | Sessions mit `relation.kind === "workflow"` erscheinen nicht als normale Zeilen, sondern je Projekt in einer eingeklappten Gruppe „Workflow-Läufe“ (neueste 20, Link „Alle in Executions“); ihre Subagents bleiben wie gewohnt darunter gefaltet. Laufende Workflow-Sessions zeigen den Lauf-Indikator in der Gruppe |
| `components/MessageView.tsx` o. ä. | Kopfzeile in Workflow-Sessions: „Gestartet von Workflow X · Execution #… · Node Y“ mit Link |

Keine Änderung an `@earendil-works/*`.

## 11. Ausgabe

Ein Item je verarbeitetem Eingangs-Item (bzw. eines bei `once`), `pairedItem` auf das Eingangs-Item:

```ts
interface PiAgentOutput {
  text: string;                       // letzte Assistant-Antwort
  structured?: unknown;               // bei Output-Parser, validiert
  sessionId: string; sessionPath: string; sessionUrl: string;   // Link in Pi Web
  agentProfile?: string;
  model: { provider: string; modelId: string; thinkingLevel?: string };
  usedFallback?: { provider: string; modelId: string };
  stopReason: "stop" | "maxTurns" | "aborted" | "error";
  turns: number; toolCalls: number;
  tokens: { input: number; output: number; cacheRead: number; cacheWrite: number };
  costUsd: number | null;             // null, wenn der Preis unbekannt ist
  durationMs: number;
  writtenFiles?: { path: string; operation: "write" | "edit" }[];
  subagents?: { sessionId: string; profile: string; status: string; costUsd: number | null }[];
  worktreePath?: string; worktreeBranch?: string; worktreeRemoved?: boolean;
  transcript?: unknown[];             // bei output.includeTranscript
  hints?: string[];
}
```

**Structured Output**: Ist ein `pi.outputParser` angeschlossen, bekommt der Prompt einen Anhang mit dem Schema und der Anweisung, am Ende genau einen JSON-Codeblock auszugeben. Der Node nimmt den letzten JSON-Block der letzten Antwort (sonst die ganze Antwort), parst und validiert ihn. Bei Fehlern schickt er bis zu `maxCorrections` Korrektur-Prompts mit der Fehlerliste in derselben Session. Danach Fehler `output_parse_failed` (Rohtext im Fehler).

## 12. Fehlercodes

| Code | Bedeutung | Retry sinnvoll |
|---|---|---|
| `agent_profile_not_found` | Profil fehlt | nein |
| `model_not_found` / `model_unavailable` | Modell unbekannt oder kein Login | nein |
| `cwd_not_allowed` | `cwd` außerhalb der Allow-List | nein |
| `subagents_disabled` | Subagents verlangt, aber global aus | nein |
| `provider_error` | Provider-Fehler nach Retries und Fallbacks | ja |
| `max_turns_reached` | Turn-Limit (Ausgabe enthält Teilergebnis, `stopReason: maxTurns`) | nein |
| `agent_timeout` | `limits.timeoutMs` | ja |
| `budget_exceeded` | Node- oder Workflow-Budget | nein |
| `dialog_requires_input` | `dialogPolicy: fail` | nein |
| `output_parse_failed` | Structured Output ungültig | ja |
| `session_start_failed` | Start der Session fehlgeschlagen (z. B. Extension-Fehler) | ja |
| `worktree_failed` | Worktree anlegen fehlgeschlagen | nein |

## 13. Anzeige im Editor

- **Node auf dem Canvas**: breiter Cluster-Node mit Profilfarbe, Profilname und Modell als Untertitel; Anschlüsse für Sub-Nodes als Rauten unten (Model, Subagents, Skills, MCP, Tools, Memory, Output), mit „+“ zum Anlegen.
- **NDV**: Zusätzlich zu Input und Output ein Tab **„Transkript“**, der die Session mit `SessionChatPanel` einbettet (live während des Laufs, inklusive Steer und Stop), und eine Kostenzeile (Tokens, USD, Turns). Bei mehreren Items wählt man die Session über die Item-Navigation.
- **Overrides**: Felder, die vom Profil abweichen, haben einen Punkt-Marker und „Auf Profil zurücksetzen“.
