# Workflows (agentic fork)

Why it is built this way: [ADR 0008](../adr/0008-agentic-workflows.md). What it does in full: [docs/specs/workflows](../specs/workflows/README.md); the plan and its phases: [docs/plans/agentic-workflows.md](../plans/agentic-workflows.md).

Files: `lib/workflows/**`, `app/api/workflows/**`, `app/workflows/**`, `components/workflows/**`, `e2e/workflows/**`, the `[agentic-fork]` lines in `proxy.ts`, `instrumentation-node.ts`, `lib/session-list-scanner.ts`, `lib/session-reader.ts`, `lib/types.ts`, `lib/i18n/registry.ts`, `components/SessionSidebar.tsx`.

## Fork rules

- Everything lives in `lib/workflows/**`, `app/api/workflows/**`, `app/workflows/**`, `components/workflows/**`. A line changed in an upstream file carries `// [agentic-fork]`, so a merge conflict is found by grepping for it.
- No `@earendil-works/*` patch. Agent nodes go through `startRpcSession()` like the chat; extensions behave as in the CLI.

## Layout

| Area | Module | Note |
|---|---|---|
| Types | `types.ts`, `node-types.ts` | Client-safe. `NodeType` / `ExecuteContext` are the plugin contract (spec 11): built-ins use nothing else |
| Registry | `registry.ts`, `nodes/index.ts` | Built-ins register like plugins (`core.*`, `pi.*`); `nodePorts()` adds the Error output of `continueErrorOutput` |
| Schema, validation | `schema.ts`, `validate.ts`, `parameters.ts` | typebox for structure (blocks saving, 422); semantic issues never block saving, only activation |
| Expressions | `expressions/*` | See below |
| Engine | `engine/runner.ts` | n8n v1 order; free of Next, React and the DB (hooks), unit-tested with fake nodes |
| Manager | `engine/manager.ts` | Slots, FIFO queue, progress writes (≤ 1 per 250 ms), heartbeat, finish |
| Storage | `store.ts`, `db/*` | Workflow JSON files are the truth (`~/.pi/agent/workflows/<id>.json`); `workflows.db` (node:sqlite, WAL) holds index, versions, executions |
| Agent | `nodes/pi-agent.ts`, `agent/*` | One Pi session per item; driver injectable for tests |
| Service | `service.ts`, `lifecycle.ts`, `api.ts` | One per process on `globalThis`; recovery at boot |
| Editor logic | `client/editor-ops.ts`, `client/editor-store.ts`, `client/clipboard.ts`, `client/layout.ts`, `client/shortcuts.ts` | Pure, client-safe, unit-tested; every edit is a function workflow → workflow |
| Editor view state | `client/run-state.ts`, `client/data-view.ts`, `client/ports.ts`, `client/node-search.ts`, `client/api.ts` | Run status per node from SSE or run data; schema/table of items; ports; Node Creator search |
| UI | `app/workflows/[[...slug]]/page.tsx`, `components/workflows/**` | One catch-all page, lazily loaded; `WorkflowsApp` picks the view from the URL |
| Texts | `client/messages/{en,zh-CN,zh-TW}.ts` | `workflows.*` keys, merged into each locale by `lib/i18n/registry.ts` |

## Traps

- **`instanceof` across routes.** Turbopack bundles every route on its own; the service on `globalThis` was built by whichever route came first, with its own copies of `WorkflowError` and `WorkflowStoreError`. Routes recognise errors by `name` and `code` (`errorShape()` in `api.ts`), never by `instanceof`. The same holds for any class a route compares with something the service created.
- **The sandbox realm.** Expressions run in a `node:vm` context created from a null-prototype object with `codeGeneration: { strings: false }`. Nothing of the host may reach it: a host function or host object gives `constructor.constructor` → host `Function` → `process`. So data crosses only as JSON strings through one bridge function captured in a closure, the bootstrap and the extension methods are a plain string (`sandbox-source.ts`, not `fn.toString()`, which bundlers rewrite), the bridge never throws into the sandbox (errors come back as `{ e }` and are rethrown as sandbox-realm errors), and Luxon's global build runs inside the context (`getLuxonScript()` reads it from `node_modules` at runtime). `checkCode()` additionally rejects `this`, `constructor`, `__proto__`, `Function`, `process`, `import()` and `__*` names; dynamic property names stay possible and stay in the sandbox realm (tests in `sandbox.test.mjs`). `node:vm` is no security boundary against the workflow's author (D2: single user who may run bash anyway); it protects stability and keeps payload data from becoming code.
- **Timeouts need `runInContext`.** A sandbox function called directly from the host has no timeout, so each evaluation runs the precompiled script `__api.run(__req)` with `{ timeout }`.
- **Extension methods** are an AST rewrite (`x.sum()` → `__ext(x, "sum")()`), not prototype changes; a native method of the same name wins at runtime, so Luxon's `DateTime#plus` and friends work as is.
- **Session list.** A workflow session has no `parentSession`, so `session-reader` would never read its entries. The list scanner folds the `pi-web:workflow-run` custom entry like `session_info` and keeps it in its persisted index (`INDEX_FORMAT_VERSION` 2); `mapScannedSession()` turns it into `relation: { kind: "workflow", … }`. The meta entry is written before any message, so the bounded scans always see it.
- **Agent session files.** The driver writes header, meta entry and `session_info` with `wx` before `startRpcSession()` (as `persistChildSession()` does for subagents) and removes the file again when the start fails, so a failed node leaves no empty row. The tool preset goes in as `toolNames`, which `startRpcSession()` pins in the file: a reopened session keeps its tools, and the model stays through pi's own `model_change`.
- **Model check first.** `checkModel()` asks the shared model runtime before a session exists; an unknown model or a provider without credentials is `model_unavailable` (not retried) rather than a start failure.
- **Health without login.** `/api/workflows/health` passes the proxy without a session; `proxy.ts` always overwrites `x-pi-web-authenticated` (so no caller forges it) and the route answers anonymous callers with `{ status }` only.
- **`node:sqlite`** prints an ExperimentalWarning once per process on Node 22; it needs no native dependency.
- **The canvas derives, React Flow does not own.** `WorkflowCanvas` builds nodes and edges from the workflow on every change; React Flow keeps only drag positions in local state (`applyNodeChanges` for `position`/`dimensions`). A drag commits once on `onNodeDragStop` (`moveNodes`, one undo step); selection changes are folded into the editor store and fed back as `selected`. Do not hand React Flow `onNodesChange` results for anything else, or edits stop being undo steps.
- **Node ids vs names.** React Flow ids are the stable `node.id`; connections, pin data and run data are keyed by name (n8n's format). A rename goes through `renameNode()` (connections, pin data, `$('Name')` / `$node["Name"]` in expressions) and `renameInRun()` for the editor's last run.
- **Edge ids** are `encodeURIComponent` parts joined with `|` (`edgeId()` / `parseEdgeId()`); names may contain any character.
- **Dynamic ports stay on the server.** A type with `inputs`/`outputs`/`outputNames` as a function (Merge's number of inputs) is described with its default ports; the editor draws the real ones from `POST /api/workflows/validate` → `ports`, which it calls debounced after each change anyway for issues. The Error output of `continueErrorOutput` is added on the client (`resolveNodePorts()`).
- **Clipboard via the native events.** Copy, cut and paste listen to `copy`/`cut`/`paste` on `document` and use `clipboardData`, which needs no permission; keydown leaves Ctrl+C/X/V alone. The menu's Copy/Paste use `navigator.clipboard` with an in-memory fallback.
- **Shortcuts** are a pure table (`editorActionFor()`, tested) on a window keydown listener of the editor, not in `hooks/useKeyboardShortcuts.ts`: they exist only while the editor is mounted, and that hook's global Esc (stop the agent) never runs on `/workflows`. Only Ctrl+S and Ctrl+Enter work while typing.
- **Unsaved changes.** The editor registers a leave guard with `WorkflowsApp`; `navigate()` asks it, except for `withinEditor` moves (Editor ⇄ Executions of the same workflow keep the editor mounted, so nothing is lost). `beforeunload` covers reloads.
- **Typing `{{` makes an expression** (stored with "=" as in n8n) in string fields, condition values and Edit Fields values; the expression field takes over the caret.
- **Sticky notes** are `core.stickyNote` nodes without ports; `validate.ts` skips them for reachability and the canvas draws them behind the nodes (`zIndex -1`). Colours 1–7 are mixes of theme tokens.
- **Colours** in `app/workflows/workflows.css` are tokens only (`--success`, `--warning`, `--danger` come from `app/design/tokens.css` for every theme); the high-contrast themes strengthen edges and node borders.
- **React Flow's attribution** stays visible (top right); the library is MIT, the request to keep it is polite, not legal.

## Phase status

P0 (foundation) is in: data model, DB and migrations, registry, engine, expressions, `pi.manualTrigger`, `core.set`, `core.if`, `core.merge`, `core.noOp`, `pi.agent` (prompt, cwd, model, reasoning, tools, limits, headless dialogs), the API below, boot recovery.

P1 (editor) is in: `/workflows` with list, executions, variables; the editor with canvas, Node Creator, NDV (generated forms, Schema/Table/JSON, pin data), undo/redo, copy/paste, rename with references, tidy up, sticky notes, the shortcut table; executions per workflow and global, live; `core.stickyNote`; `POST /api/workflows/node-options`. Acceptance: `node e2e/workflows/editor.mjs` against a dev server. Triggers, credentials, agent profiles and the rest follow the phases of the plan; open points in [the status](../plans/agentic-workflows-status.md).
