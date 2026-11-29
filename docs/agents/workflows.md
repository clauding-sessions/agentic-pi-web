# Workflows (agentic fork)

Why it is built this way: [ADR 0008](../adr/0008-agentic-workflows.md). What it does in full: [docs/specs/workflows](../specs/workflows/README.md); the plan and its phases: [docs/plans/agentic-workflows.md](../plans/agentic-workflows.md).

Files: `lib/workflows/**`, `app/api/workflows/**`, the `[agentic-fork]` lines in `proxy.ts`, `instrumentation-node.ts`, `lib/session-list-scanner.ts`, `lib/session-reader.ts`, `lib/types.ts`.

## Fork rules

- Everything lives in `lib/workflows/**`, `app/api/workflows/**` (later `app/workflows/**`, `components/workflows/**`). A line changed in an upstream file carries `// [agentic-fork]`, so a merge conflict is found by grepping for it.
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

## Phase status

P0 (foundation) is in: data model, DB and migrations, registry, engine, expressions, `pi.manualTrigger`, `core.set`, `core.if`, `core.merge`, `core.noOp`, `pi.agent` (prompt, cwd, model, reasoning, tools, limits, headless dialogs), the API below, boot recovery. Agent profiles, sub-nodes, triggers, UI and everything else follow the phases of the plan.
