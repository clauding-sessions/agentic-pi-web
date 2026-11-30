# 11 · Plugin-Schnittstelle

Zeitplan (D3): Die **Typen und die Registry sind ab P0 die interne Grundlage aller Kern-Nodes**; in P5 wird die Spezifikation als `apiVersion: 1` eingefroren und mit einem Beispiel-Plugin getestet; das **Laden fremder Pakete** und die erste Konnektoren-Reihe (D11: HTTP Request → E-Mail → GitHub → Chat-Dienst) folgen in P7.

## 1. Verpackung

Ein Workflow-Plugin ist ein **Pi-Paket**, installiert und aktualisiert über die bestehende Plugin-Verwaltung (Settings › Plugins, `app/api/plugins`, `lib/plugin-updates.ts`). Es darf zusätzlich Pi-Extensions enthalten.

```json
{
  "name": "pi-workflow-github",
  "version": "1.0.0",
  "pi": {
    "extensions": ["./dist/extension.js"],
    "workflow": {
      "apiVersion": 1,
      "namespace": "github",
      "nodes": ["./dist/nodes/github.node.js", "./dist/nodes/github-trigger.node.js"],
      "credentials": ["./dist/credentials/github-api.credential.js", "./dist/credentials/github-oauth2.credential.js"],
      "icons": "./icons"
    }
  }
}
```

- `namespace`: `[a-z][a-z0-9-]{1,31}`, eindeutig über alle geladenen Plugins. Reserviert: `core`, `pi`. Node-Typen heißen `<namespace>.<name>`, Credential-Typen `<namespace>.<name>`.
- Module sind ES-Module mit `export default` (Node-Typ bzw. Credential-Typ).
- Icons: SVG (max. 32 KB, wird sanitisiert wie `components/SvgBlock.tsx`) oder PNG; Dateiname = Name des Node-Typs.

## 2. Node-Typ

```ts
export interface NodeType {
  apiVersion: 1;
  name: string;                         // ohne Namespace, z. B. "createIssue"
  displayName: string;
  description: string;
  icon: string;                         // Dateiname im Icon-Ordner oder "builtin:<name>"
  group: ("trigger" | "flow" | "transform" | "action" | "core" | "agent" | "subnode")[];
  aliases?: string[];                   // Suchbegriffe im Node Creator
  versions: number[];                   // unterstützte typeVersions, aufsteigend
  defaultVersion: number;
  inputs: PortSpec[] | ((params: Params) => PortSpec[]);
  outputs: PortSpec[] | ((params: Params) => PortSpec[]);
  properties: NodeProperty[];
  credentials?: { name: string /* credential type */; required: boolean; displayOptions?: DisplayOptions }[];
  loadOptions?: Record<string, (ctx: LoadOptionsContext) => Promise<OptionValue[]>>;
  execute?(ctx: ExecuteContext): Promise<Item[][]>;      // Nicht-Trigger
  trigger?: TriggerImplementation;
  webhook?: WebhookImplementation;
  poll?: PollImplementation;
  migrate?(params: Params, fromVersion: number): Params;  // auf defaultVersion
}

type PortSpec = { type: ConnectionType; displayName?: string; maxConnections?: number; required?: boolean };

interface NodeProperty {
  name: string; displayName: string; type: PropertyType; default: ParameterValue;
  description?: string; placeholder?: string; hint?: string; required?: boolean;
  noDataExpression?: boolean;
  options?: (OptionValue | NodeProperty)[];   // für options/multiOptions bzw. collection/fixedCollection
  typeOptions?: { rows?: number; password?: boolean; minValue?: number; maxValue?: number; numberPrecision?: number;
                  loadOptionsMethod?: string; loadOptionsDependsOn?: string[]; multipleValues?: boolean;
                  editor?: "json" | "javaScript" | "python" | "sql" | "markdown"; };
  displayOptions?: DisplayOptions;
  routing?: never;                            // bewusst nicht unterstützt (keine deklarativen HTTP-Nodes in v1)
}
type PropertyType = "string" | "number" | "boolean" | "options" | "multiOptions" | "collection" | "fixedCollection"
  | "json" | "code" | "dateTime" | "color" | "resourceLocator" | "filter" | "assignmentCollection" | "notice"
  | "credentialsSelect";
interface DisplayOptions { show?: Record<string, ParameterValue[]>; hide?: Record<string, ParameterValue[]> }

interface TriggerImplementation {
  activate(ctx: TriggerContext): Promise<{ deactivate(): Promise<void> }>;
  manualTrigger?(ctx: TriggerContext): Promise<Item[]>;   // „Execute workflow“ im Editor
}
interface PollImplementation {
  defaultIntervalMinutes: number;                          // Nutzer kann ändern, min. 1
  poll(ctx: PollContext): Promise<Item[] | null>;          // null = nichts Neues; Cursor über ctx.cursor get/set
}
interface WebhookImplementation {
  methods: HttpMethod[];
  path(params: Params): string;                            // relativ, an webhookId angehängt
  handle(ctx: WebhookContext): Promise<{ items: Item[]; response?: WebhookResponse } | { response: WebhookResponse }>;
  verify?(ctx: WebhookContext): Promise<boolean>;          // z. B. Signaturprüfung
  register?(ctx: TriggerContext, url: string): Promise<{ externalId: string }>;     // Webhook beim Dienst anlegen
  unregister?(ctx: TriggerContext, externalId: string): Promise<void>;
}
```

`ExecuteContext` und `TriggerContext` sind in 02 §5 und 07 §1.3 definiert. Plugins bekommen **nur** diese Kontexte; Imports aus Pi Web (`@/lib/...`) sind nicht vorgesehen und werden vom Loader nicht aufgelöst.

## 3. Credential-Typ

```ts
export interface CredentialType {
  apiVersion: 1;
  name: string; displayName: string; icon?: string; documentationUrl?: string;
  properties: NodeProperty[];                       // Felder mit typeOptions.password gelten als Secret
  extends?: ("oauth2" | "headerAuth" | "basicAuth")[]; // generische Basis
  oauth2?: { authUrl: string; accessTokenUrl: string; scope: string; authQueryParameters?: string;
             grantType: "authorizationCode" | "clientCredentials" | "pkce" };
  authenticate?(data: CredentialData, request: HttpRequestOptions): Promise<HttpRequestOptions>;
  test?: { request: HttpRequestOptions } | ((data: CredentialData, ctx: CredentialTestContext) => Promise<{ ok: boolean; message?: string }>);
}
```

- `ctx.helpers.httpRequest({ …, credential: "<name>" })` wendet `authenticate` an; Plugins können damit authentifizieren, ohne Token-Werte selbst zu lesen. `getCredentials()` gibt Werte nur für Credential-Typen heraus, die der Node in `credentials` deklariert.
- OAuth2-Flow (Redirect-URL `<basis>/api/workflows/oauth2/callback`) ist Teil von P7.

## 4. Registry und Loader

- `NodeTypeRegistry` (`lib/workflows/registry.ts`) hält eingebaute und Plugin-Typen. Eingebaute Nodes werden **über dieselbe Registrierungsfunktion** eingetragen (`registerNodeType(module, { source: "builtin" })`).
- Laden eines Plugins (P7):
  1. Paketliste aus Pis Settings (dieselbe Quelle wie Settings › Plugins), nur Pakete mit `pi.workflow`.
  2. Projekt-Pakete nur bei vertrautem Projekt (`lib/project-trust.ts`).
  3. Manifest gegen typebox-Schema prüfen; `apiVersion` muss unterstützt sein (sonst `unsupported_api_version`).
  4. Module mit `import()` laden (Cache-Busting über Paketversion und mtime für Hot-Reload), Default-Export gegen das `NodeType`-Schema prüfen.
  5. Namespace-Kollision, doppelte Typnamen → Fehler für dieses Plugin.
  6. Fehler isolieren: Ein fehlerhaftes Plugin deaktiviert nur seine Typen; die Fehler erscheinen in `GET /api/workflows/plugins` und in Settings › Plugins.
- **Reload** nach Installation, Update oder Entfernen (Ereignis der Plugin-Verwaltung): Registry neu aufbauen; aktive Workflows, die betroffene Trigger nutzen, werden deaktiviert und mit den neuen Typen reaktiviert; laufende Executions behalten die alten Module bis zum Ende.
- **Fehlende Typen**: Nodes unbekannter Typen werden als Platzhalter geladen (`unknown_node_type`, Parameter bleiben erhalten), Aktivierung blockiert, Ausführung schlägt am Node fehl. Das UI bietet „Plugin installieren“, wenn der Namespace einem bekannten Paket zugeordnet werden kann (aus einer früheren Installation in `workflow_index` gemerkt).

## 5. Versionierung und Kompatibilität

- `apiVersion` ist die Version der **Plugin-Schnittstelle**. Pi Web unterstützt immer die aktuelle und die vorherige Hauptversion. Änderungen innerhalb einer Hauptversion sind nur additiv.
- `typeVersion` ist die Version **eines Node-Typs**. Gespeicherte Nodes behalten ihre Version; das Plugin muss alle in `versions` gelisteten weiter ausführen können oder `migrate` anbieten.
- Ein Paket-Update, das eine benutzte `typeVersion` entfernt, wird beim Laden als Fehler je betroffenem Workflow gemeldet.

## 6. Vertrauen und Isolation

- `apiVersion 1`: Plugins laufen **im Pi-Web-Prozess mit vollem Vertrauen**, wie Pi-Extensions. Settings › Plugins zeigt das bei Paketen mit Workflow-Nodes ausdrücklich an.
- Vorbereitung auf Isolation (`apiVersion 2`, nicht geplant): Alle Daten über die Kontexte sind JSON-serialisierbar oder Binär-Refs; keine Funktionen oder Klassen-Instanzen in Items. Damit lassen sich Plugins später in Worker oder Subprozesse verlagern, ohne die Schnittstelle zu brechen.

## 7. Plugin-SDK

Paket `@agentic-pi-web/workflow-sdk` (im Repo unter `packages/workflow-sdk/`, nur Types und Hilfen, MIT):
- TypeScript-Typen aus §2–3 und 02 §5;
- `defineNode()`, `defineCredential()` (reine Typhilfen);
- **Test-Harness** `runNode(node, { parameters, items, credentials })` und `runTrigger()` mit einem Fake-Kontext, damit Plugins ohne Pi Web getestet werden können;
- Vorlage `create-pi-workflow-plugin` (Verzeichnisstruktur, Build, Beispiel-Node, Test).

## 8. Abgrenzung
- Die Workflow-Plugin-API ist Pi-Web-spezifisch (Fork-Entscheidung, Plan §0.1). Die Extension-API von Pi bleibt unverändert, und Extensions verhalten sich in Workflow-Sessions wie im CLI.
- Ein Konnektor, den Agents nutzen sollen, wird weiterhin besser als **MCP-Server** oder Pi-Extension gebaut; Workflow-Plugins sind für deterministische Schritte und Trigger außerhalb des Agenten.

## 9. Eingefroren: `apiVersion 1` (Stand P5)

Verbindlich ist ab P5 der Vertrag in `packages/workflow-sdk/src/types.ts` (aus `lib/workflows/node-types.ts` erzeugt; `packages/workflow-sdk/test/compat.ts` lässt den Typecheck scheitern, wenn beide auseinanderlaufen). Gegenüber §2 und 02 §5 gilt:

- **`ExecuteContext`** hat zusätzlich `getInputCount()`, `evaluateExpression(expr, itemIndex)`, `assertCwdAllowed(cwd)`, `addHint(message, type?)`, `sendWebhookResponse(response)`, `executeWorkflow(request)`, `putExecutionToWait(request)`, `getResumeData()`, `getNodeContext()`, `getNodeOutputs()`, `addConsoleOutput(lines)` und `helpers.prepareBinaryData()` / `helpers.getBinaryDataBuffer()`. `helpers.httpRequest` kommt mit dem HTTP-Request-Plugin (P7) als additive Erweiterung.
- **`NodeType`** hat zusätzlich `outputNames`, `sideEffects` und `dryRun(ctx)` (Builder-Testläufe, 10 §2). `loadOptions` und `poll` sind in v1 nicht enthalten: dynamische Optionen liefert Pi Web über `loadOptionsMethod` (eingebaute Methoden), Polling-Trigger nutzen `trigger.activate()` mit `ctx.schedule()`.
- **`TriggerContext`** hat zusätzlich `settings`, `isWorkflowRunning()`, `assertPathAllowed()`; `emit()` ist asynchron und liefert die Execution-ID (oder `undefined` bei Deduplizierung). `TriggerImplementation` kennt `manualOnly` und `invokedOnly` für eingebaute Trigger.
- **Webhooks**: `NodeType.webhook` mit `methods`, `path`, `responseMode(params)` und `handle(ctx, request)`; `register`/`unregister` beim Fremddienst folgen mit P7 (additiv).
- **`CredentialType`**: `apiVersion`, `name`, `displayName`, `properties`, `icon?`, `documentationUrl?`, `extends?`, `test?`. `authenticate` und `oauth2` folgen mit P7 (additiv).
- **Loader** (`lib/workflows/plugins/loader.ts`): prüft Manifest, `apiVersion` (unterstützt: 1), Namespace (Muster, reserviert, Kollision), Modulpfade (innerhalb des Pakets), Default-Exporte; ein fehlerhaftes Modul deaktiviert das ganze Plugin. `service.reloadPlugins(dirs)` baut die Registry neu auf und aktiviert betroffene Workflows erneut; laufende Executions behalten ihre Registry. `GET /api/workflows/plugins` zeigt Plugins und Fehler. Das Finden der Pakete (Settings › Plugins, Projekt-Trust), Icons und die UI folgen mit P7.
- **SDK**: `defineNode`, `defineCredential`, `runNode`, `runTrigger`; Beispiel-Plugin unter `packages/workflow-sdk/examples/hello-plugin` (mit Tests) statt eines `create-pi-workflow-plugin`-Generators.

## 10. P7 umgesetzt (2026-11-30)

Additiv in `apiVersion 1` (SDK-Typen nachgezogen, `test/compat.ts` prüft weiter):

- **`ExecuteContext.helpers.httpRequest(options)`** und **`TriggerContext.helpers.httpRequest(options)`**: `HttpRequestOptions` (Methode, URL, `qs`, Header, JSON-/Text-/Buffer-Body, `form`, `formData` mit Dateien, `responseType`, `returnFullResponse`, `ignoreHttpStatusErrors`, `timeoutMs`, `followRedirects`, `credential`). Mit `credential` wendet Pi Web die Anmeldung an; der Node sieht keine Werte.
- **`TriggerContext`**: zusätzlich `getCredentials(name)` und `signal` (beim Deaktivieren abgebrochen, für Long-Polling).
- **`CredentialTypeModule`** (§3): `description`, `authenticate(data, request)`, `oauth2` (feste Endpunkte, `grantType` authorizationCode | pkce | clientCredentials), `test` als Anfrage oder Funktion mit `ctx.httpRequest`. OAuth2-Typen bekommen das Bearer-Token automatisch; Tokens liegen im internen, verschlüsselten Feld `oauthTokenData`. Eingebaute generische Typen: `httpHeaderAuth`, `httpBasicAuth`, `httpBearerAuth`, `httpQueryAuth`, `oAuth2Api`, `gitToken`.
- **`WaitRequest.subExecution`** und **`ResumeData.subExecution`**: ein wartender Sub-Workflow parkt seinen Aufrufer.
- **OAuth2-Flow**: Start `GET /workflows/oauth2/auth?credentialId=`, Redirect-URL `<basis>/workflows/oauth2/callback` (nicht unter `/api`, weil der Rücksprung des Anbieters eine Cross-Site-Navigation ist, die `/api` ablehnt).

**Laden (§4)**: `lib/workflows/plugins/discover.ts` findet die mitgelieferten Plugins in `workflow-plugins/*` (abschaltbar mit `PI_WEB_WORKFLOW_BUNDLED_PLUGINS=0`) und die **globalen** Pakete von Settings › Plugins mit `pi.workflow`, die dort nicht abgeschaltet sind. Projekt-Pakete werden bewusst nicht geladen: die Registry gilt für alle Workflows, Code eines Projekts liefe sonst für alle. Plugins laden vor dem Start der Trigger; Settings › Plugins lädt nach jeder Änderung neu, `POST /api/workflows/plugins` von Hand. Workflows › Einstellungen zeigt geladene Plugins und Fehler, Settings › Plugins markiert Pakete mit Workflow-Nodes.

**Konnektoren (D11)** als mitgelieferte Plugins: `http.request` (HTTP Request), `email.send` und `email.imapTrigger` (SMTP über nodemailer, eigener IMAP-Client, postal-mime), `github.github` und `github.trigger` (Token oder OAuth2-App; Trigger pollt die Events-API mit ETag), `telegram.telegram` und `telegram.trigger` (Bot-Token nur in `authenticate()`; Trigger per Long-Polling, Chat-Filter).
