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
| Public workflow routes (`/webhook*`, `/form*`, `/chat*`, `*-waiting`) move to their own listener (`P2W_PUBLIC_HOST`, default 127.0.0.1; `P2W_PUBLIC_PORT`, default `P2W_PORT` + 1, i.e. 31416, `off` turns it off; T14.8) and are gone from the admin port. That listener has no login and no admin route, drops the Cookie header and answers anything else with a plain 404; answers without their own policy get `Content-Security-Policy: sandbox …`. Links point to `P2W_PUBLIC_URL`, else the workflow setting, else the listener's address | W1: they shared the admin origin; PLAN §8 E41 |
| The PowerShell switch in `/api/tools/settings` is gone | Linux and macOS only |
| The terminal (`/api/terminal*`) is dropped, with its UI | Not needed (decided 2026-12-01) |
| `/api/workflows/health` answers an anonymous caller with `{ status }` only, decided by the login cookie or Basic credentials, not by a header the proxy sets | Pi2Web has no proxy in front; the server decides |
| `/api/workflows/backup` writes only inside the file scope of `/api/files` (as before, the allowed roots); workflow data lives in Pi2Web's state folder, not in pi's | PLAN §8 E39 |
| `/api/workflows/node-options` `mcpServers` and `/api/workflows/agents` read a project folder only when the file scope allows it (else the home folder, or no project file) | S7 |
| Error bodies carry a short message only | S11 |
| `/api/sessions/:id/auto-name` and its toolbar button are gone; a new session is named automatically from its first message (`/api/sessions/title-settings` picks the model) | Decided with the user, 2026-12-01 |
| The sidebar state lives in Pi2Web's state directory (`session-ui-state.json`), not beside pi's files | PLAN §8 E14 |
| `/api/files`: folders chosen to work in (a new session's folder, a worktree, an allowed link target) last across restarts (`file-roots.json`); a single file outside them is readable by path for any request, not only one whose session's transcript names it; `sessionId` is ignored | S7, decided with the user 2026-12-01; PLAN §8 E18 |
| Git never runs what a repository's config names: no fsmonitor, hooks, repository filter drivers, diff drivers or textconv; submodules are not entered by the changes view (`--ignore-submodules=dirty`: a moved submodule commit is listed, read without a git process inside it) | S5; PLAN §8 E19 |
| `/api/cwd/validate`: a relative path is refused instead of resolved against the server's folder | It meant nothing to the user |
| Settings › MCP: an entry that references `P2W_PASSWORD` (Pi Web: `PI_WEB_PASSWORD`) is refused; statuses come from Test and sign-in only until the bridge (T7.1); Code mode's sandbox is `not-checked`; `mcp-off` and `queue-timed-out` never occur | Pi2Web runs no MCP host of its own; PLAN §8 E27 |
| `/api/worktrees`: errors are short words with a `code`, not git's message (which named server paths) | S11 |
| `/api/push/subscribe` accepts only the browsers' push services (FCM, Mozilla, Apple, WNS) and hosts named in `P2W_PUSH_HOSTS`, at most 20 subscriptions; the VAPID key and subscriptions live in the state directory (`push.json`, 0600); the VAPID subject is Pi2Web's (`P2W_PUSH_SUBJECT`) | S12: the server posts to the endpoint a browser names; PLAN §8 E44 |
| `/api/agent/debug` reads the client address from the socket, not from `X-Forwarded-For` | Pi2Web has no proxy in front; a header is the caller's to choose |
| Remote sessions (T12.4, T14.11, T14.13): ids `remote.<device>.<session>`, folders `/@remote/<device>/<path>`. The same routes lead them: `/api/agent/*`, `/api/sessions` (rows with `remote: { deviceId, deviceName, online }`; a worktree at `<repo>-worktrees/<branch>` groups under its repository), `/api/sessions/:id`, and for remote paths `/api/files` (`list`, `read`, `meta`, `download`, `preview` for DOCX; `upload`, `upload-check`, `mkdir`, `move` within the PC, `delete`; `watch` 409, `allow-link` 403), `/api/git/status`, `/api/git/diff`, `/api/cwd/validate`, `/api/cwd/browse`, `/api/worktrees` (GET, POST, DELETE; worktrees inside the PC's allowed folders), `/api/file-index`. `/api/agent/running` adds `remoteDisconnectedSessionIds`. On a remote session `get_tools`, `set_tools`, `get_sandbox`, `set_sandbox`, `fork`, `clone`, `navigate_tree` and the export are answered by the PC (protocol 1.5); deleting it is 409. A PC whose runner lacks a method answers 409 | PLAN §7, E48, E49, E68, E69 |
| Delegation (T12.5): sessions of this machine get the tool `remote_task` (`pc`, `folder?`, `prompt`, `description`, `run_in_background?`, `wait_timeout?`) while orchestrator mode is on and a PC is paired; its result details `{ kind: "pi2web-remote-task", sessionId, pc, folder, description, status }` open the remote session in a tab (`status: "running"` when the call ended first; the result follows as a `pi2web:remote-task-notification` message). Workflow node `pi.remoteAgent`; `/api/workflows/node-options` methods `remotePcs` and `remoteFolders`; issue code `public_input_to_remote_agent` | PLAN §7, E50 |
| Models and network (T12.6): `/api/remote` devices add `models` (`own` \| `orchestrator`) and `usage` (`{ month, total }`: requests, tokens, cost); `PUT /api/remote/devices/:id/models { mode }`. `/api/remote` adds `wireguard` (settings, tunnel address, public key, `listening`, peers); `PUT /api/remote/wireguard`, `POST /api/remote/wireguard/peers { name, publicKey }` → `{ peer, line }`, `DELETE …/peers/:id`, `GET …/peers/:id/setup` → `{ line }`, `GET /api/remote/wireguard/config` (this machine's `p2w0.conf`, `no-store`). A new remote session of a device on the orchestrator's models answers 409 when its runner is older than protocol 1.3 or nothing is offered | PLAN §7.5, §7.6, E51 |
| Maintenance (T12.7): `/api/remote` adds `maintenance` (`{ runner, pi }`: the versions this orchestrator offers, `null` if unknown); a device's `runner` adds `install` (`{ installed, service, failedUpdate }`). `GET /api/remote/scripts/:name` (`install-runner.sh`, `update-runner.sh`, `update-pi.sh`; attachment, `X-Content-SHA256`, `no-store`; 404 otherwise). `POST /api/remote/devices/:id/pi { command: list\|install\|update\|remove, source? }` and `POST /api/remote/devices/:id/update { target: runner\|pi }` → `{ exitCode, output, truncated, restart?, version? }`; 409 when the PC is offline, older than protocol 1.4, has remote maintenance off, or is busy; 502 when it refuses otherwise | PLAN §7.8, E52 |
| `/api/files`: a file body (media, PDF, download) may be framed by the app only (`frame-ancestors 'self'` and P2W_FRAME_ANCESTORS); SVG and the DOCX preview may also run and load nothing | Every other API answer may not be framed at all |

## Routes

### Core

| Route | Methods | Query | Module | Backend | Task | Notes |
| --- | --- | --- | --- | --- | --- | --- |
| `/api/agent/:id` | POST, GET | `systemPrompt` | chat | RPC; the state's `systemPrompt` from the bridge (`session.systemPrompt`, T7.1); `navigate_tree` (`summarize?`, T7.2/1) through the bridge's command (T7.2); `fork`/`clone` through the bridge's `session.copy` in the control process (T14.4); `get_tools`/`set_tools` through the bridge (`tools.get`/`tools.set`, T7.4); `get_sandbox`/`set_sandbox` through the bridge (`sandbox.get`/`sandbox.set`, T8.1) | T3.1 | `systemPrompt` is absent when the process has no connected bridge; `navigate_tree` answers 409 while the session works, 503 without a bridge; `set_tools { toolNames? }` answers `{ sessionId, recreated? }` (`recreated`: pi started again into or out of Chat only), 409 during a run and for a side chat or subagent, 400 for a name that is not a built-in; `set_sandbox { enabled, network, folders? }` and `get_sandbox` answer `{ enabled, network, state: off\|on\|unavailable, reason?, folders? }` (`folders`, T14.7: the session's own `[{ path, access: read\|write }]`, at most 20 absolute paths, recorded in the session; left out, set_sandbox keeps them, `[]` takes them back; `/api/agent/new` takes them in `sandbox` too, and the session detail's `sandbox` names them), 409 when the sandbox cannot start here (nothing recorded) or during a run, 503 without a bridge |
| `/api/agent/:id/bash-output` | GET | `path`, `download` | chat | File (pi's bash output file) | T3.4 | Built: only a log the session's `bashExecution` entry names |
| `/api/agent/:id/events` | GET | `holder` | chat | RPC | T3.1 | Built: the session adapter ([event-adapter.md](event-adapter.md)) |
| `/api/agent/:id/lease` | POST |  | chat | RPC | T3.1 |  |
| `/api/agent/debug` | GET | `session` | server | Process manager, open streams, what modules add (`ctx.debug`) | T10.1 | Built: the panel's shape (`packages/web/lib/debug/debug-types.ts`); read-only, starts no pi and sends pi nothing; what RPC has no counterpart for is `0`, `false`, `[]` or `null` (providers, MCP, pending notifications) |
| `/api/agent/new` | POST |  | chat | RPC (new process) | T3.1 | `toolNames` (T7.4): the preset recorded through the bridge before the first command; `[]` starts pi as Chat only; `sandbox: { enabled, network }` (T8.1) is set before the first command, and when the sandbox cannot start the answer is 409 and pi is stopped |
| `/api/agent/running` | GET |  | sessions | Process manager, session list | T3.1, T4.1 | Owned by the sessions module since T4.1: its `sessionListVersion` is the list's own |
| `/api/app-update` | GET |  | – | – | T6.6 | Dropped (T14.2): Pi2Web is distributed as a Git repository, not an npm package; no update check |
| `/api/auth/api-key/:provider` | POST, DELETE |  | settings | POST: bridge `auth.login` (`api_key`) in the control process, pi's ModelRuntime login; the server answers its questions (method, key, llama.cpp's `serverUrl`); DELETE `pi auth logout <id>` after checking the type in auth.json | T6.2, T14.3 | A setup that asks more than a method, a key and a server address answers 400 with the command to run in a terminal |
| `/api/auth/login/:provider` | POST, GET |  | settings | GET: SSE of the bridge's `auth.event` steps of pi's ModelRuntime login (`oauth`); POST `{ token, code }` answers its open question (a choice, a text, the pasted code) | T6.2, T14.3 | A token is refused (404) once the stream closed |
| `/api/auth/logout/:provider` | POST |  | settings | `pi auth logout <id>` | T6.2 |  |
| `/api/auth/providers` | GET |  | settings | Bridge `auth.providers` in the control process (`ctx.modelRegistry`), credential types from auth.json | T6.2 | 503 without a connected bridge |
| `/api/cwd/browse` | GET, POST | `path` | files | File / OS | T5.4 | Built: any folder the server's user can read (the picker); `~` expands |
| `/api/cwd/validate` | POST |  | files | File / OS | T5.4 | Built: the folder becomes a file root (PLAN §8 E18); a relative path is refused |
| `/api/default-cwd` | POST |  | files | File / OS | T5.4 | Built |
| `/api/file-index` | GET | `cwd`, `q` | files | File | T5.1 | Built: the folder must be in the file scope; outside Git a walk (T5.2: `git ls-files` inside a work tree) |
| `/api/files/:path*` | POST, GET | `type`, `conflict`, `sessionId`, `offset`, `hidden` | files | File | T5.1 | Built (PLAN §8 E18): listing and writes in the file scope, single files readable by path; T5.2 adds the Git view of hidden entries |
| `/api/git/diff` | GET | `cwd`, `path` | git | git CLI (hardened) | T5.2 | Built (PLAN §8 E19) |
| `/api/git/status` | GET | `cwd` | git | git CLI (hardened) | T5.2 | Built (PLAN §8 E19); submodules are not entered |
| `/api/home` | GET |  | files | File / OS | T5.4 | Built |
| `/api/http-proxy` | GET, PUT |  | settings | File `settings.json` (pi-config) | T6.6 | Built: pi's `httpProxy`, which pi applies to its own HTTP clients; Pi2Web's own few requests use the server's environment |
| `/api/mcp` | GET, POST | `cwd` | settings | Files `mcp.json` (read and written as pi does), CLI `pi mcp logout`, bridge `resources.resolve` (built-in switches), open sessions' `get_commands` (`hostInactive`) | T6.5 | Built (PLAN §8 E27). Since T14.5 the built-in switches come from pi's resolver (unknown and `internals-unavailable` when it cannot answer) and `hostInactive` names an extension that owns `/mcp` in an open session; Code mode's sandbox row is hidden while `not-checked`; never `mcp-off` (no operator switch) |
| `/api/mcp/sign-in` | POST |  | settings | CLI `pi mcp login` | T6.5 | Built; never `queue-timed-out` |
| `/api/mcp/sign-in/:flowId` | GET, POST, DELETE |  | settings | `pi mcp login`, its loopback callback | T6.5 | Built; a pasted address goes only to pi's own callback |
| `/api/mcp/test` | POST |  | settings | Bridge `mcp.test`: pi's `McpServerConnection` in pi's agent dir (T14.5) | T6.5 | Built; each tool with `description` (first line, masked) and `readOnly` (the server's `readOnlyHint`); no `serverInfo` (pi does not keep it) |
| `/api/models` | GET | `cwd`, `scope` | chat | RPC `get_available_models`, file `settings.json` | T3.5 | Built with T3.5 (the chat's selectors need it); T6.1 added models.json's provider names, T14.3 pi's display names through the bridge (`auth.providerNames`), a trusted project's settings and models.json's load error (`modelError`). A `cwd` that is gone answers 400 `{ reason: "cwd-missing", cwd }` (T4.3), as Pi Web |
| `/api/models-config` | GET, PUT |  | settings | File `models.json` (pi-config) | T6.1 | Built. After a save every local pi reads it again (bridge `models.reload`, T14.3) |
| `/api/models-config/catalog` | GET | `q`, `provider`, `baseUrl`, `limit` | settings | models.dev, cached an hour | T6.1 | Built; 502 with a short reason when models.dev is unreachable |
| `/api/models-config/discover` | POST |  | settings | Provider's model list; key from `pi auth print-api-key` on the draft | T6.1 | Built; follows no redirect |
| `/api/models-config/test` | POST |  | settings | `pi -p --mode json` on the draft in a private agent dir | T6.1 | Built; no HTTP `status` in the answer (pi does not report it) |
| `/api/models/default` | PUT |  | settings | File `settings.json` (pi-config, pi's lock) | T6.1 | Built |
| `/api/models/enabled` | GET, PUT | `cwd` | settings | RPC `get_available_models` (control process), file `settings.json` | T6.1 | Built; built-in providers are named by id |
| `/api/models/refresh` | POST | `{ provider? }` | settings | Bridge `models.fetch` in the control process (pi's ModelRegistry.refresh with the network), then `models.reload` in every other local pi | T6.1, T14.3 | Built |
| `/api/notices` | GET, PUT |  | settings | File `settings.json` (pi-config) | T6.6 | Built; the history and the live stream carry the notices again (`transcriptNotices`) |
| `/api/open-in-explorer` | GET, POST |  | files | File / OS | T5.4 | Built: only while the server listens on loopback and the request names a loopback host; only folders in the file scope |
| `/api/plugins` | GET, POST | `cwd` | settings | CLI `pi install/remove/update`, bridge `resources.resolve` (pi's resolver), file `settings.json` (switches, pi-config) | T6.4 | Built (PLAN §8 E26); since T14.5 packages and what they hold come from pi's resolver; a change reloads the workflow plugins |
| `/api/plugins/check` | POST |  | settings | pi's `npmCommand` (`npm view`), hardened git in pi's clone | T6.4 | Built; pinned and local packages are `unsupported` |
| `/api/project-trust` | GET, POST | `cwd` | settings | pi trust files | T5.4 | Built (PLAN §8 E20): pi's `trust.json` with pi's lock; the MCP listing is Settings › MCP's (T6.5) |
| `/api/provider-usage/query` | POST |  | settings | Bridge `auth.usage`: the request runs inside pi with pi's credential, the server normalizes the answer | T6.2 |  |
| `/api/push/config` | GET |  | notify | Own Web Push (RFC 8291/8292), key in `push.json` | T10.1 | Built: `{ publicKey }` only |
| `/api/push/subscribe` | POST |  | notify | Own Web Push, `push.json` | T10.1 | Built (S12): only known push services and `P2W_PUSH_HOSTS`, https without port or credentials, at most 20 browsers; 400 with a short message otherwise |
| `/api/queue-modes` | GET, PUT |  | chat | File `settings.json` (read), RPC `set_steering_mode`/`set_follow_up_mode` (write) | T3.4 | Built with T3.4, where TASKS.md lists queue modes |
| `/api/sessions` | GET | `force`, `summary` | sessions | File (session reader) | T4.1 |  |
| `/api/sessions/:id` | GET, PATCH, DELETE | `force`, `tree`, `tail` | sessions | File (session reader), RPC `get_entries` while pi runs it; PATCH: RPC `set_session_name` (pi started for it when not running); DELETE: files | T4.1 (GET), T4.2 | PATCH answers 409 for a session whose folder is gone (pi will not open it); GET carries `toolNames` when the session pins a preset (T7.4), and `sandbox: { enabled, network }` when its sandbox is on (T8.1) |
| `/api/sessions/:id/context` | GET | `leafId`, `tail`, `before` | sessions | File (session reader) | T4.1 |  |
| `/api/sessions/:id/entries/:entryId/thinking` | GET | `blockIndex` | sessions | File (session reader) | T4.1 |  |
| `/api/sessions/:id/entries/:entryId/tool-result-image` | GET | `blockIndex` | sessions | File (session reader) | T4.1 |  |
| `/api/sessions/:id/export` | GET | `inline` | sessions | CLI `pi --export` | T4.4 | S3: always `Content-Security-Policy: sandbox`; 503 while four exports run, 409 before pi saved the session |
| `/api/sessions/:id/fork` | POST |  | sessions | Bridge `session.copy` in the control process (pi's `SessionManager.createBranchedSession`) | T4.3, T14.4 | Copies the branch pi is on (or the file's leaf), named by pi; `{ side: true, name? }` makes a side chat (T7.3: the same copy, the copy's bridge writes the side entry and the boundary; 409 `side-failed` without a bridge); `{ cwd }` copies into that folder a session whose folder is gone; a source whose folder is gone answers 409 `cwd-missing` with `reason`/`cwd`. Fork from a message and /clone are `POST /api/agent/:id` commands, copied the same way |
| `/api/sessions/:id/state` | GET |  | chat | RPC `get_state` | T3.1 |  |
| `/api/sessions/delete` | POST |  | sessions | Files; pi processes of deleted sessions stop | T4.2 |  |
| `/api/sessions/search` | GET | `q` | sessions | File (session reader) | T4.1 |  |
| `/api/sessions/stats` | POST |  | sessions | File, RPC `get_entries` while pi runs it | T4.2 |  |
| `/api/sessions/title-settings` | GET, PUT |  | sessions | Pi2Web state file | T4.2 | New: `{ model: { provider, modelId } \| null }`, the model of automatic titles (null: the session's own) |
| `/api/sessions/ui-state` | GET, POST |  | sessions | Pi2Web state file (`session-ui-state.json`) | T4.2 | Refusals are `{ error }` (no `reason`; the client reads only `error`) |
| `/api/skills` | GET, PATCH | `cwd` | settings | GET: bridge `skills.list` (pi's resolver and `loadSkills()`); PATCH: the listed SKILL.md | T6.3 | Built. Since T14.5 `diagnostics` carries pi's load errors and packages that are not installed; PATCH edits only files a listing named |
| `/api/skills/check` | POST |  | settings | GitHub, skills.sh, git (https to github.com) | T6.3 | Built; on 401/403/429 the tree hash comes from a blobless git fetch (T14.5, PLAN §8 E58) |
| `/api/skills/content` | GET | `cwd`, `filePath`, `document` | settings | A listed skill's file | T6.3 | Built |
| `/api/skills/install` | POST |  | settings | `npx skills@1.9.0` | T6.3 | Built. S8: pinned version, `--` before the source |
| `/api/skills/search` | POST |  | settings | skills.sh API, `npx skills@1.9.0 find` | T6.3 | Built; the CLI answers when skills.sh does not (T14.5), 502 when neither does |
| `/api/skills/update` | POST |  | settings | `npx skills@1.9.0` | T6.3 | Built; source after `--` |
| `/api/subagents/:id` | GET, POST |  | — | — | dropped | No client calls it; a child's chat uses `/api/agent/:id` (TASKS T7.3, offen zur Bestätigung) |
| `/api/subagents/profiles` | GET, PUT, PATCH, DELETE | `cwd` | subagents | Files `<agent dir>/agents/*.md`, `<cwd>/.pi/agents/*.md` (trusted folders), built-ins switched in `agents/settings.json` | T7.3 | Built. A save is a minimal edit (foreign keys and `ext:` selectors kept, a broken frontmatter refused), files 0600 |
| `/api/subagents/settings` | GET, PUT |  | settings | File `<agent dir>/agents/settings.json` (Pi Web's) | T6.6 | Built; `disabledBuiltIns` is written by the profiles route (T7.3) |
| `/api/terminal` | POST |  | — | — | dropped | Terminal removed |
| `/api/terminal/:id` | GET, POST, DELETE |  | — | — | dropped | Terminal removed |
| `/api/terminal/:id/events` | GET | `after` | — | — | dropped | Terminal removed |
| `/api/tool-permissions` | GET, PUT |  | permissions | Pi2Web state file `tool-permissions.json` | T7.4 | New: `{ settings: { version, enabled, defaultAction, rules: [{ tool, pattern?, action, project? }] }, defaults, unreadable? }`; every tool call is checked against it through the bridge (`permission.check`); a rule with `project` counts only in that folder, below it and in its linked worktrees (T14.7); "allow in this session" is kept per session in `session-permissions/` |
| `/api/sandbox/settings` | GET, PUT |  | sandbox | Pi2Web state file `sandbox.json` | T8.1 | New: `{ settings: { version: 1, folders: [{ path, access: read\|write, project? }], projects: [{ path, enabled, network }], outsideTools?: ask\|allow, writableSensitive? }, home, available: { ok, reason? }, sensitive, suggestions, unreadable? }` (at most 100 folders and 200 projects; plain absolute paths, never `/` as a folder; a project once). `folders`: a sandboxed session's bridge asks for its project's folders at every setup (`sandbox.folders`); a session in a linked git worktree also gets the main repository's `.git` writable (T14.6), and a PUT sets every running sandbox up again (`sandbox.refresh`); a missing or unreadable file grants nothing. `projects`: the choice a new session in the project (or below it) starts with; the composer sends it with `/api/agent/new`. `available`: whether bwrap or sandbox-exec is there. `outsideTools` (T14.7): in a sandboxed session, tools that run outside it (other extensions', MCP) are asked about unless `allow`. T14.7 (T8.1/3, T8.1/8): a folder's `path` may be a pattern (`*`, `?` within one part, no `**`, first part written out), expanded on the server at every setup (at most 50 per pattern, 100 folders); `writableSensitive?: string[]` (at most 100 paths or patterns) frees sensitive places the sandbox otherwise keeps read-only in a write grant or hidden in any grant; the answer adds `sensitive: [{ path, kind: readOnly\|socket }]` (the ones that exist) and `suggestions: string[]` (tool folders found in the home) |
| `/api/tools/settings` | GET, PUT |  | settings | File `settings.json` (pi-config) | T6.6 | Built; PowerShell switch drops (Linux/macOS only): `isWindows` and `powerShellEnabled` are always false |
| `/api/web-auth` | GET, POST, DELETE |  | server | Server auth | T1.3 |  |

### Workflows

| Route | Methods | Query | Module | Backend | Task | Notes |
| --- | --- | --- | --- | --- | --- | --- |
| `/api/workflows` | GET, POST | `active`, `q`, `tag`, `scope`, `project`, `sort` | workflows | Workflow engine (SQLite) | T9.2 |  |
| `/api/workflows/:id` | GET, PUT, PATCH, DELETE | `keepExecutions` | workflows | Workflow engine (SQLite) | T9.2 |  |
| `/api/workflows/:id/activate` | POST |  | workflows | Workflow engine (SQLite) | T9.2 |  |
| `/api/workflows/:id/builder` | GET, POST |  | workflows | RPC + Bridge | T9.3 | Built: opens or creates the builder session (pi over RPC with the bridge) and sends the message; 201 when created. `/pi2web-bridge` is refused (400); a message pi does not take answers 502 |
| `/api/workflows/:id/builder/draft` | PUT |  | workflows | RPC + Bridge | T9.3 | Built: the editor's unsaved draft, checked as a workflow; 204 |
| `/api/workflows/:id/builder/proposal` | GET |  | workflows | RPC + Bridge | T9.3 | Built: `{ proposal? }`; proposals live in memory per service |
| `/api/workflows/:id/builder/proposal/:proposalId` | POST |  | workflows | RPC + Bridge | T9.3 | Built: `{ action, versionId?, nodeNames? }`; accept saves with source `builder` (409 `version_conflict`), reject 204 |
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
| `/api/workflows/:id/versions/:versionId/restore` | POST |  | workflows | Workflow engine (SQLite) | T14.8 | `{ versionId }`: the current one (409 `version_conflict`); saves the earlier version with `source: "restore"` |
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
| `/api/worktrees` | GET, POST, DELETE | `cwd` | git | git CLI (hardened) | T5.2 | Built (PLAN §8 E19); refusals in short words with `code` (`branch_in_use`, `branch_worktree_missing`, `folder_exists`, `dirty`), never git's text |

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
