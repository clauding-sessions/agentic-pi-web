# Architecture

Pi2Web follows one layering everywhere: **Model, View, Controller and Service**.
Each file belongs to exactly one layer, its folder says which, and a layer only
calls the layers below it. `tools/architecture.test.ts` checks these rules on
every `npm test`.

The goal is readability: whoever opens a file knows from its folder what it may
do, and whoever looks for something knows which folder holds it.

## Layers

| Layer | Does | Never does |
| --- | --- | --- |
| **Controller** | Reads the request (Zod schema), calls services, shapes the answer, turns errors into status codes. | Touch files, start processes, talk to pi, hold business rules. |
| **Service** | One use case or domain rule: what happens when a session is forked, which models are enabled, how a push is encrypted. | Know about HTTP: no Hono, no `fail()`, no status codes. |
| **Model** | Data: types, request and file schemas, stores that read and write one file or table, and pure formats (an encoding, a protocol's messages). | Call services or controllers. |
| **View** | What the user sees: React components in the web app, HTML a route answers with. | Fetch data or decide business rules. |

```
Server:   Controller ──► Service ──► Model        Controller ──► View (HTML)
Web app:  View ──► Controller (hook) ──► Service (lib/api) ──► /api
```

A server view gets its data from its caller and calls no service. Usually the
caller is a controller; work that runs without a request (a push, an answer to
the bridge) is a service, and may render a view itself. In the
web app a component may call a service directly for a single user action (a
button that renames a session); anything with state over time belongs in a hook.

## Server

### Feature modules (`modules/<name>/src/`)

```
index.ts          the module: builds its services and hands them to its controllers
controllers/      HTTP routes, one file per route group: <topic>-routes.ts
services/         use cases and domain logic
models/           types, request schemas (schemas.ts), stores (<topic>-store.ts)
views/            HTML a route renders (only modules that render pages)
test-support.ts   helpers shared by the module's tests
```

Tests live next to the file they test (`<file>.test.ts`); a test of the whole
module through its routes sits next to `index.ts` (`<module>.test.ts`).

Rules:

- **Only controllers speak HTTP.** `hono` and the HTTP helpers of
  `@pi2web/server` (`fail`, `readJson`, `readQuery`, `sse`, `jsonError`,
  `requireJsonBody`, `contentDisposition`) are imported in `controllers/` and
  nowhere else in a module.
- **Controllers stay thin.** No `node:fs` and no `node:child_process`: what
  needs the disk or a process is a service or a store. A controller may read
  or write a store directly when that is all a route does; as soon as a rule
  or a second step is involved, the work belongs in a service. A controller
  file has at most 200 lines.
- **Services report errors without HTTP.** They throw `ServiceError`
  (`@pi2web/server`) with a kind (`invalid`, `forbidden`, `not_found`,
  `conflict`, `unprocessable`, `too_large`, `too_many`, `unsupported`,
  `unavailable`, `upstream`, `timeout`, `failed`); the server's error handler turns the kind into a status code.
  Errors of the packages that are the user's to see (`FileError`) extend
  `ClientError` (`@pi2web/shared`) and carry their status; the same handler
  answers them.
  Two areas keep an error of their own, because their panels translate a
  code rather than a message: MCP settings throw `Refusal` (`reason`), the
  workflows `ApiError` (`code`, the n8n-style answers of 08-api.md). Their
  controllers turn them into the answer.
- **Modules are independent.** A module imports `packages/*`, never another
  module. Where one needs another's data, `src/modules.ts` hands it over.
- **Downward only.** `models/` imports no service or controller; `services/`
  imports no controller.
- **No forwards.** A file exports what it defines. `export … from` is for a
  package's or module's entry files (the files its `package.json` `exports`
  names, such as `index.ts`); everywhere else an importer names the file that
  defines what it imports.

### Packages (`packages/<name>/`)

Packages are the shared domain: pi's protocol (`pi-rpc`), files
(`files`, `session-files`, `pi-config`), Git, the sandbox, the workflow
engine. They are services and models without HTTP. `packages/server` is the
one exception: it is the HTTP framework (auth, request guard, headers, the
process manager) the modules plug into.

### Composition root (`src/`)

`src/main.ts` loads the configuration and starts the listeners; `src/modules.ts`
registers every module and wires what modules share.

## Web app (`packages/web/`)

| Layer | Folder | Rule |
| --- | --- | --- |
| View | `components/` | Renders and keeps UI state (open, hovered, draft). Calls hooks, or a service for a single user action; never `fetch`. Only `.tsx` files: a helper goes to `lib/`, a hook to `hooks/`. |
| Controller | `hooks/` | A page's state and its flow: loads through services, reacts to events. Imports no component: what a hook and a view both need is a model. |
| Service | `lib/api/` | The only place that asks the server: `fetch`, `EventSource`, `XMLHttpRequest` (uploads with progress), `sendBeacon`, and the only place that names an `/api/` URL (a link's `href`, `window.open`). One file per API area, typed answers, errors as `ApiError` with the route's message. |
| Model | `lib/` (rest) | Pure functions and types: parsing, formatting, state reducers. Plain `.ts`: no React, no hook, no component, no `fetch`; from `lib/api/` only types. |

The models in `lib/` sit in one folder per area, named like the hooks and
views that use them: `agent-session`, `chat-input`, `transcript`, `tools`,
`markdown`, `files`, `file-viewer`, `sessions`, `session-sidebar`,
`session-tree`, `group-drag`, `navigation`, `layout`, `settings` (and `mcp-settings`,
`models-settings`, `agents`), `extensions`, `debug`, `browser`, `appearance`,
`i18n`, `workflows`. Only the shapes every area reads stay at the top
(`types.ts`, `pi-types.ts`, `pi-sdk-types.ts`, `api-types.ts`), with a few
helpers of no area (`errors.ts`, `delay.ts`, `random-id.ts`, `versions.ts`).
Inside `lib/` a file imports relatively; any other folder imports `@/lib/…`.

What the server and the page share (the shapes of answers, the rules both
apply) lives in `@pi2web/shared` and is imported from there, not through a web
file that forwards it. The rule of no forwards holds for the web app too.

The workflow editor (`components/workflows`, `lib/workflows`) follows the same
split; its service is `lib/api/workflows.ts`. The service worker
(`public/sw.js`) is no page code: it is the browser's proxy and fetches by
definition.

## Naming

- Files are `kebab-case.ts`; React components and hooks `PascalCase.tsx` /
  `useThing.ts`, as React expects.
- A controller file ends in `-routes.ts`, a store in `-store.ts`.
- One concept per file. A file longer than 400 lines (`npm run loc`) is a sign
  that it holds more than one.

## Checks

- `tools/architecture.test.ts`: the rules above, each with its own name
  (`tools/architecture.ts`, type `Rule`). Code that predates a rule would be
  listed in `tools/architecture-baseline.json`; an entry may only shrink, and
  disappears once the file follows the rules. The baseline is empty: every
  file follows every rule.
- `tools/loc-budget.ts`: the 400-line budget.
- `npm run lint`: ESLint over the server, the packages and the web app. In the
  web app it also enforces React's rules of hooks and complete effect
  dependencies (`react-hooks/exhaustive-deps`). Non-null assertions (`x!`)
  and `delete obj[key]` are refused everywhere: a value is narrowed where it
  is used, and an object loses a key through `withoutKey` / `withKey`
  (`@pi2web/shared/record-keys`).
