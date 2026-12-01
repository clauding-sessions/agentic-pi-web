# API contract

The UI copied from the source calls these routes. Pi2Web keeps every path, method
and JSON shape so the components move over almost unchanged. Each route gets a Zod
schema for its input when it is ported; the schema in the module's `schemas.ts` is
then the precise contract, and this file lists the route, its owner and backend.

Generated from the source on commit `fc5d14d` (see [PROVENANCE.md](PROVENANCE.md)):
every `route.ts` under `app/`, its exported methods and the query parameters it
reads. Body and response shapes are taken from the route source when the route is
ported, together with its tests.

Totals: 127 routes, 116 under `/api` (46 of them `/api/workflows`), 10 public
workflow endpoints and the web manifest.

**Backend** says what replaces the in-process pi SDK:
- **RPC**: the session's `pi --mode rpc` process, or the control process (`--no-session`).
- **CLI**: a one-shot `pi …` command.
- **File**: pi's documented files (`~/.pi/agent/…`) or the project folder.
- **Bridge**: the bundled pi extension, talking to the server over its socket.

## Intentional changes

| Change | Reason |
| --- | --- |
| Session export is always served with `Content-Security-Policy: sandbox allow-scripts allow-popups; …; frame-ancestors 'none'`, and may load nothing from the network | S3: an export ran scripts in the UI's origin; PLAN §8 E17 |
| Public workflow routes (`/webhook*`, `/form*`, `/chat*`, `*-waiting`) move to their own listener and port | W1: they shared the admin origin |
| `/api/app-update` checks Pi2Web's own npm package | B4 |
| The PowerShell switch in `/api/tools/settings` is gone | Linux and macOS only |
| The terminal (`/api/terminal*`) is dropped, with its UI | Not needed (decided 2026-12-01) |
| `/api/workflows/:id/versions/:versionId/restore` is dropped unless a caller appears | unused by the UI |
| Error bodies carry a short message only | S11 |
| `/api/sessions/:id/auto-name` and its toolbar button are gone; a new session is named automatically from its first message (`/api/sessions/title-settings` picks the model) | Decided with the user, 2026-12-01 |
| The sidebar state lives in Pi2Web's state directory (`session-ui-state.json`), not beside pi's files | PLAN §8 E14 |
| `/api/files` serves the bytes of the real path it checked, opened without following a link put there since; a DOCX preview and an SVG come with `sandbox` in their policy, a PDF with `frame-ancestors 'self'` | PLAN §8 E19 |
| Project trust is saved by pi itself (a one-off pi whose only extension answers `project_trust` with "yes, remember"); Pi2Web never writes `trust.json` | PLAN §8 E21 |
| `/api/git/status` and `/api/git/diff` run no fsmonitor hook, not even the cwd's own (Pi Web kept that one), and compare submodules by their commit only (`--ignore-submodules=dirty`): a submodule's work tree is another repository with its own config | S5, PLAN §8 E20 |
| A folder granted by Allow browsing (a directory link's target) lasts until the server restarts, as in Pi Web, and is shared by the file, git and worktree routes | PLAN §8 E18 |

## Routes

### Core

| Route | Methods | Query | Module | Backend | Task | Notes |
| --- | --- | --- | --- | --- | --- | --- |
| `/api/agent/:id` | POST, GET | `systemPrompt` | chat | RPC | T3.1 |  |
| `/api/agent/:id/bash-output` | GET | `path`, `download` | chat | File (pi's bash output file) | T3.4 | Built: only a log the session's `bashExecution` entry names |
| `/api/agent/:id/events` | GET | `holder` | chat | RPC | T3.1 | Built: the session adapter ([event-adapter.md](event-adapter.md)) |
| `/api/agent/:id/lease` | POST |  | chat | RPC | T3.1 |  |
| `/api/agent/debug` | GET | `session` | server | Server status | T10.1 |  |
| `/api/agent/new` | POST |  | chat | RPC (new process) | T3.1 |  |
| `/api/agent/running` | GET |  | sessions | Process manager, session list | T3.1, T4.1 | Owned by the sessions module since T4.1: its `sessionListVersion` is the list's own |
| `/api/app-update` | GET |  | settings | File `settings.json` / npm registry | T6.6 | B4: check Pi2Web's own package, not `@agegr/pi-web` |
| `/api/auth/api-key/:provider` | POST, DELETE |  | settings | `pi auth` CLI, `auth.json` | T6.2 |  |
| `/api/auth/login/:provider` | POST, GET |  | settings | `pi auth` CLI, `auth.json` | T6.2 |  |
| `/api/auth/logout/:provider` | POST |  | settings | `pi auth` CLI, `auth.json` | T6.2 |  |
| `/api/auth/providers` | GET |  | settings | `pi auth` CLI, `auth.json` | T6.2 |  |
| `/api/cwd/browse` | GET, POST | `path` | files | File / OS (`packages/files`, browse.ts) | T5.4 | Built: folder names anywhere the server user can read, one new child (PLAN §8 E22) |
| `/api/cwd/validate` | POST |  | files | File / OS | T5.4 | Built: the chosen folder joins the allow-list until the server restarts (E18) |
| `/api/default-cwd` | POST |  | files | File / OS | T5.4 | Built: `~/pi-cwd/YYYYMMDD` (local date) |
| `/api/file-index` | GET | `cwd`, `q` | files | File, git CLI (hardened) | T5.1 | Built: `git ls-files` where there is a work tree, else a walk |
| `/api/files/:path*` | POST, GET | `type`, `conflict`, `sessionId`, `offset`, `hidden` | files | File (`packages/files`) | T5.1 | Built. The allow-list: PLAN §8 E18 (S7); short errors (B8); files are opened by their checked real path (E19) |
| `/api/git/diff` | GET | `cwd`, `path` | git | git CLI (hardened) | T5.2 | Built. S5: hardened git (PLAN §8 E20) |
| `/api/git/status` | GET | `cwd` | git | git CLI (hardened) | T5.2 | Built. S5: the cwd's own fsmonitor no longer runs; submodules count by their commit only |
| `/api/home` | GET |  | files | File / OS | T5.4 | Built |
| `/api/http-proxy` | GET, PUT |  | settings | File `settings.json` / npm registry | T6.6 |  |
| `/api/mcp` | GET, POST | `cwd` | settings | `mcp.json`, `pi mcp` | T6.5 |  |
| `/api/mcp/sign-in` | POST |  | settings | `mcp.json`, `pi mcp` | T6.5 |  |
| `/api/mcp/sign-in/:flowId` | GET, POST, DELETE |  | settings | `mcp.json`, `pi mcp` | T6.5 |  |
| `/api/mcp/test` | POST |  | settings | `mcp.json`, `pi mcp` | T6.5 |  |
| `/api/models` | GET | `cwd`, `scope` | chat | RPC `get_available_models`, file `settings.json` | T3.5 | Built with T3.5 (the chat's selectors need it); provider display names, project settings and the load error follow in T6.1. A `cwd` that is gone answers 400 `{ reason: "cwd-missing", cwd }` (T4.3), as Pi Web |
| `/api/models-config` | GET, PUT |  | settings | Files `models.json`/`settings.json`, RPC control process | T6.1 |  |
| `/api/models-config/catalog` | GET | `q`, `provider`, `baseUrl`, `limit` | settings | Files `models.json`/`settings.json`, RPC control process | T6.1 |  |
| `/api/models-config/discover` | POST |  | settings | Files `models.json`/`settings.json`, RPC control process | T6.1 |  |
| `/api/models-config/test` | POST |  | settings | Files `models.json`/`settings.json`, RPC control process | T6.1 |  |
| `/api/models/default` | PUT |  | settings | Files `models.json`/`settings.json`, RPC control process | T6.1 |  |
| `/api/models/enabled` | GET, PUT | `cwd` | settings | Files `models.json`/`settings.json`, RPC control process | T6.1 |  |
| `/api/models/refresh` | POST |  | settings | Files `models.json`/`settings.json`, RPC control process | T6.1 |  |
| `/api/notices` | GET, PUT |  | settings | File `settings.json` / npm registry | T6.6 |  |
| `/api/open-in-explorer` | GET, POST |  | files | File / OS | T5.4 | Built: loopback clients only, inside the allow-list; Linux, macOS (and WSL's Explorer) |
| `/api/plugins` | GET, POST | `cwd` | settings | `pi install/update/remove` | T6.4 |  |
| `/api/plugins/check` | POST |  | settings | `pi install/update/remove` | T6.4 |  |
| `/api/project-trust` | GET, POST | `cwd` | settings | File `trust.json` (read), one-off pi answering its `project_trust` event (write) | T5.4 | Built (E21). The project's MCP servers in the answer follow with T6.5: until then `.pi/mcp.json` is named, its entries not listed (`mcpError`) |
| `/api/provider-usage/query` | POST |  | settings | `pi auth` CLI, `auth.json` | T6.2 |  |
| `/api/push/config` | GET |  | notify | web-push | T10.1 |  |
| `/api/push/subscribe` | POST |  | notify | web-push | T10.1 | S12: limit endpoints |
| `/api/queue-modes` | GET, PUT |  | chat | File `settings.json` (read), RPC `set_steering_mode`/`set_follow_up_mode` (write) | T3.4 | Built with T3.4, where TASKS.md lists queue modes |
| `/api/sessions` | GET | `force`, `summary` | sessions | File (session reader) | T4.1 |  |
| `/api/sessions/:id` | GET, PATCH, DELETE | `force`, `tree`, `tail` | sessions | File (session reader), RPC `get_entries` while pi runs it; PATCH: RPC `set_session_name` (pi started for it when not running); DELETE: files | T4.1 (GET), T4.2 | PATCH answers 409 for a session whose folder is gone (pi will not open it) |
| `/api/sessions/:id/context` | GET | `leafId`, `tail`, `before` | sessions | File (session reader) | T4.1 |  |
| `/api/sessions/:id/entries/:entryId/thinking` | GET | `blockIndex` | sessions | File (session reader) | T4.1 |  |
| `/api/sessions/:id/entries/:entryId/tool-result-image` | GET | `blockIndex` | sessions | File (session reader) | T4.1 |  |
| `/api/sessions/:id/export` | GET | `inline` | sessions | CLI `pi --export` | T4.4 | S3: always `Content-Security-Policy: sandbox`; 503 while four exports run, 409 before pi saved the session |
| `/api/sessions/:id/fork` | POST |  | sessions | CLI `pi --fork <file> --session-id <new>` (the copy's pi), RPC `set_session_name` | T4.3 | Copies the whole file (all branches), not only the current one; `{ side: true }` answers 501 `side-unavailable` until T7.3; a source whose folder is gone answers 409 `cwd-missing` with `reason`/`cwd`. Fork from a message and /clone are `POST /api/agent/:id` commands |
| `/api/sessions/:id/state` | GET |  | chat | RPC `get_state` | T3.1 |  |
| `/api/sessions/delete` | POST |  | sessions | Files; pi processes of deleted sessions stop | T4.2 |  |
| `/api/sessions/search` | GET | `q` | sessions | File (session reader) | T4.1 |  |
| `/api/sessions/stats` | POST |  | sessions | File, RPC `get_entries` while pi runs it | T4.2 |  |
| `/api/sessions/title-settings` | GET, PUT |  | sessions | Pi2Web state file | T4.2 | New: `{ model: { provider, modelId } \| null }`, the model of automatic titles (null: the session's own) |
| `/api/sessions/ui-state` | GET, POST |  | sessions | Pi2Web state file (`session-ui-state.json`) | T4.2 | Refusals are `{ error }` (no `reason`; the client reads only `error`) |
| `/api/skills` | GET, PATCH | `cwd` | settings | Skill folders, `npx skills@<pinned>` | T6.3 |  |
| `/api/skills/check` | POST |  | settings | Skill folders, `npx skills@<pinned>` | T6.3 |  |
| `/api/skills/content` | GET | `cwd`, `filePath`, `document` | settings | Skill folders, `npx skills@<pinned>` | T6.3 |  |
| `/api/skills/install` | POST |  | settings | Skill folders, `npx skills@<pinned>` | T6.3 | S8: pinned `skills@<version>` and `--` before user input |
| `/api/skills/search` | POST |  | settings | Skill folders, `npx skills@<pinned>` | T6.3 |  |
| `/api/skills/update` | POST |  | settings | Skill folders, `npx skills@<pinned>` | T6.3 |  |
| `/api/subagents/:id` | GET, POST |  | chat | Bridge | T7.3 |  |
| `/api/subagents/profiles` | GET, PUT, PATCH, DELETE | `cwd` | chat | Bridge | T7.3 |  |
| `/api/subagents/settings` | GET, PUT |  | settings | File `settings.json` | T6.6 |  |
| `/api/terminal` | POST |  | — | — | dropped | Terminal removed |
| `/api/terminal/:id` | GET, POST, DELETE |  | — | — | dropped | Terminal removed |
| `/api/terminal/:id/events` | GET | `after` | — | — | dropped | Terminal removed |
| `/api/tools/settings` | GET, PUT |  | settings | File `settings.json` / npm registry | T6.6 | PowerShell switch drops (Linux/macOS only) |
| `/api/web-auth` | GET, POST, DELETE |  | server | Server auth | T1.3 |  |

### Workflows

| Route | Methods | Query | Module | Backend | Task | Notes |
| --- | --- | --- | --- | --- | --- | --- |
| `/api/workflows` | GET, POST | `active`, `q`, `tag`, `scope`, `project`, `sort` | workflows | Workflow engine (SQLite) | T9.2 |  |
| `/api/workflows/:id` | GET, PUT, PATCH, DELETE | `keepExecutions` | workflows | Workflow engine (SQLite) | T9.2 |  |
| `/api/workflows/:id/activate` | POST |  | workflows | Workflow engine (SQLite) | T9.2 |  |
| `/api/workflows/:id/builder` | GET, POST |  | workflows | RPC + Bridge | T9.3 |  |
| `/api/workflows/:id/builder/draft` | PUT |  | workflows | RPC + Bridge | T9.3 |  |
| `/api/workflows/:id/builder/proposal` | GET |  | workflows | RPC + Bridge | T9.3 |  |
| `/api/workflows/:id/builder/proposal/:proposalId` | POST |  | workflows | RPC + Bridge | T9.3 |  |
| `/api/workflows/:id/duplicate` | POST |  | workflows | Workflow engine (SQLite) | T9.2 |  |
| `/api/workflows/:id/evaluations` | GET, POST |  | workflows | Workflow engine (SQLite) | T9.2 |  |
| `/api/workflows/:id/evaluations/dataset` | GET, PUT |  | workflows | Workflow engine (SQLite) | T9.2 |  |
| `/api/workflows/:id/evaluations/runs/:runId` | GET, DELETE |  | workflows | Workflow engine (SQLite) | T9.2 |  |
| `/api/workflows/:id/evaluations/runs/:runId/cancel` | POST |  | workflows | Workflow engine (SQLite) | T9.2 |  |
| `/api/workflows/:id/export` | GET | `format` | workflows | Workflow engine (SQLite) | T9.2 |  |
| `/api/workflows/:id/run` | POST |  | workflows | Workflow engine (SQLite) | T9.2 |  |
| `/api/workflows/:id/test-webhook` | POST, GET, DELETE |  | workflows | Workflow engine (SQLite) | T9.2 |  |
| `/api/workflows/:id/versions` | GET | `limit` | workflows | Workflow engine (SQLite) | T9.2 |  |
| `/api/workflows/:id/versions/:versionId` | GET |  | workflows | Workflow engine (SQLite) | T9.2 |  |
| `/api/workflows/:id/versions/:versionId/restore` | POST |  | workflows | Workflow engine (SQLite) | T9.2 | **unused** by the UI (restore saves via `PUT /api/workflows/:id` with `source: "restore"`); drop unless needed |
| `/api/workflows/agents` | GET, POST | `cwd` | workflows | Workflow engine (SQLite) | T9.2 |  |
| `/api/workflows/audit` | GET |  | workflows | Workflow engine (SQLite) | T9.2 |  |
| `/api/workflows/backup` | POST |  | workflows | Workflow engine (SQLite) | T9.2 |  |
| `/api/workflows/credential-types` | GET |  | workflows | Workflow engine (SQLite) | T9.2 |  |
| `/api/workflows/credentials` | GET, POST | `type` | workflows | Workflow engine (SQLite) | T9.2 |  |
| `/api/workflows/credentials/:id` | GET, PUT, DELETE | `force` | workflows | Workflow engine (SQLite) | T9.2 |  |
| `/api/workflows/credentials/:id/test` | POST |  | workflows | Workflow engine (SQLite) | T9.2 |  |
| `/api/workflows/executions` | GET, DELETE | `limit`, `workflowId`, `status`, `mode`, `from`, `to`, `customKey`, `customValue`, `cursor` | workflows | Workflow engine (SQLite) | T9.2 |  |
| `/api/workflows/executions/:id` | GET, DELETE | `includeData` | workflows | Workflow engine (SQLite) | T9.2 |  |
| `/api/workflows/executions/:id/binary/:binaryId` | GET | `download` | workflows | Workflow engine (SQLite) | T9.2 |  |
| `/api/workflows/executions/:id/resume` | POST |  | workflows | Workflow engine (SQLite) | T9.2 |  |
| `/api/workflows/executions/:id/retry` | POST |  | workflows | Workflow engine (SQLite) | T9.2 |  |
| `/api/workflows/executions/:id/stop` | POST |  | workflows | Workflow engine (SQLite) | T9.2 |  |
| `/api/workflows/executions/events` | GET | `executionId`, `workflowId` | workflows | Workflow engine (SQLite) | T9.2 |  |
| `/api/workflows/expression/preview` | POST |  | workflows | Workflow engine (SQLite) | T9.2 |  |
| `/api/workflows/health` | GET |  | workflows | Workflow engine (SQLite) | T9.2 | no login; status only |
| `/api/workflows/import` | POST |  | workflows | Workflow engine (SQLite) | T9.2 |  |
| `/api/workflows/insights` | GET |  | workflows | Workflow engine (SQLite) | T9.2 |  |
| `/api/workflows/node-options` | POST |  | workflows | Workflow engine (SQLite) | T9.2 |  |
| `/api/workflows/node-types` | GET |  | workflows | Workflow engine (SQLite) | T9.2 |  |
| `/api/workflows/plugins` | GET, POST |  | workflows | Workflow engine (SQLite) | T9.2 |  |
| `/api/workflows/projects` | GET, POST, DELETE |  | workflows | Workflow engine (SQLite) | T9.2 |  |
| `/api/workflows/prune` | POST |  | workflows | Workflow engine (SQLite) | T9.2 |  |
| `/api/workflows/settings` | GET, PUT |  | workflows | Workflow engine (SQLite) | T9.2 |  |
| `/api/workflows/templates` | GET |  | workflows | Workflow engine (SQLite) | T9.2 |  |
| `/api/workflows/templates/:templateId` | POST |  | workflows | Workflow engine (SQLite) | T9.2 |  |
| `/api/workflows/validate` | POST |  | workflows | Workflow engine (SQLite) | T9.2 |  |
| `/api/workflows/variables` | GET, PUT |  | workflows | Workflow engine (SQLite) | T9.2 |  |

### Core

| Route | Methods | Query | Module | Backend | Task | Notes |
| --- | --- | --- | --- | --- | --- | --- |
| `/api/worktrees` | GET, POST, DELETE | `cwd` | git | git CLI (hardened) | T5.2 | Built. A refusal carries git's own first line, never a stack; a branch name starting with `-` or invalid for git answers 400 |

### Public workflow endpoints (separate listener)

| Route | Methods | Query | Module | Backend | Task | Notes |
| --- | --- | --- | --- | --- | --- | --- |
| `/chat-test/:path*` | GET, HEAD, POST, OPTIONS |  | workflows | Public listener | T9.4 |  |
| `/chat/:path*` | GET, HEAD, POST, OPTIONS |  | workflows | Public listener | T9.4 |  |
| `/form-test/:path*` | GET, HEAD, POST |  | workflows | Public listener | T9.4 |  |
| `/form-waiting/:executionId/:token` | GET, HEAD, POST |  | workflows | Public listener | T9.4 |  |
| `/form/:path*` | GET, HEAD, POST |  | workflows | Public listener | T9.4 |  |

### Other

| Route | Methods | Query | Module | Backend | Task | Notes |
| --- | --- | --- | --- | --- | --- | --- |
| `/manifest.webmanifest` | GET |  | web | Static (app name) | T2.2 |  |

### Public workflow endpoints (separate listener)

| Route | Methods | Query | Module | Backend | Task | Notes |
| --- | --- | --- | --- | --- | --- | --- |
| `/webhook-test/:path*` | GET, POST, PUT, PATCH, DELETE, HEAD, OPTIONS |  | workflows | Public listener | T9.4 |  |
| `/webhook-waiting/:executionId/:token` | GET, POST, PUT, PATCH, DELETE |  | workflows | Public listener | T9.4 |  |
| `/webhook/:path*` | GET, POST, PUT, PATCH, DELETE, HEAD, OPTIONS |  | workflows | Public listener | T9.4 |  |
| `/workflows/oauth2/auth` | GET | `credentialId` | workflows | Workflow engine | T9.5 |  |
| `/workflows/oauth2/callback` | GET |  | workflows | Workflow engine | T9.5 | reached by the OAuth provider's redirect, not by UI code |
