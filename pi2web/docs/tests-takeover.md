# Pi Web's tests in Pi2Web

Task T2.3 took over the tests of the browser code: the `*.test.mjs` files
next to the files in `packages/web` (226 files, about 1,930 tests). They run
with `npm run test:web`, from `packages/web`, as they ran in Pi Web.

Changes to them:

- Six tests compile source excerpts with `ts.transpileModule` and evaluate
  them as expressions; TypeScript 6 prefixes its output with `"use strict"`,
  which they now drop.
- Tests that compared Pi Web's code with pi's (`jsonc`, `session-stats`,
  `terminal-input`, `terminal-control-keys`) import the system pi through
  `test-support/system-pi.mjs` and skip without one.
- The brand tests expect `Pi2Web`; pi's version comes from `/api/status`, so
  the brand test assumes none at first render.
- `sw.test.mjs`: static assets live under `/assets/` (Vite), not `/_next/static/`.
- `ChatWindow.quote-caret.test.mjs` no longer reads Pi Web's `demo/` copy.

## Not taken over yet

These tests cover server code. Each moves with the code it tests, in the task
named, and is adapted there (Hono instead of Next routes, RPC instead of the
in-process SDK). 253 files.

### Dropped: replaced or obsolete

Next configuration, the old CLI wrapper of pi's SDK, and code Pi2Web already rebuilt: the GFM loader (`packages/web/build/gfm-autolink-email.test.ts`), request security and frame ancestors (`packages/server`, T1.3), the manifest route (`packages/server/src/app.test.ts`).

- `app/manifest.test.mjs`
- `lib/frame-ancestors.test.mjs`
- `lib/gfm-autolink-email-loader.test.mjs`
- `lib/next-config-esm.test.mjs`
- `lib/next-config.test.mjs`
- `lib/pi-packages.test.mjs`
- `lib/pi-sdk-internals.test.mjs`
- `lib/request-security.test.mjs`

The terminal is dropped (2026-12-01), with its UI; in `packages/web` the tests of its panel, tabs, theme and extra keys went with it. `lib/custom-ui-terminal.test.mjs` tests the headless TUI Pi Web gave `ctx.ui.custom()` components, which RPC lacks (see [proposal](proposals/rpc-custom-ui.md)).

- `app/api/terminal/route.test.mjs`
- `lib/custom-ui-terminal.test.mjs`
- `lib/terminal-manager.test.mjs`

### T11.2

- `lib/browser-opener.test.mjs`
- `lib/network-addresses.test.mjs`
- `lib/node-cli.test.mjs`
- `lib/node-version.test.mjs`
- `lib/npx.test.mjs`
- `lib/pi-web-node-args.test.mjs`
- `lib/pi-web-options.test.mjs`
- `lib/process-lifecycle.test.mjs`

### T10.1 (push and Debug panel, done)

| Pi Web | Pi2Web |
| --- | --- |
| `lib/web-push.test.mjs` | `modules/notify/src/notify.test.ts` (key made once, 0600, a broken file starts afresh; upsert by endpoint; localized payloads with the session's name or the generic title; 404/410 pruned; TTL and Urgency; the VAPID subject an https URL), `web-push.test.ts` (RFC 8291's vector byte for byte, RFC 8292's JWT) |
| (new) | `notify.test.ts`: S12 (known push services, `P2W_PUSH_HOSTS`, 20 browsers), no push for a stopped run, a run with active subagents or a quiet session; `src/push.integration.test.ts`: the acceptance against real pi |
| `lib/debug-snapshot.test.mjs` | `packages/server/src/debug.test.ts` (the panel's own shape check, one summary per session with a process or a stream, a throwing source reads as missing, an unknown session's empty detail) |
| `app/api/agent/debug-route.integration.test.mjs` | `debug.test.ts` (a read starts no pi), `src/subagents.integration.test.ts` (the detail of a real parent and its stopped child) |
| `lib/rpc-manager-debug.test.mjs` | `debug.test.ts` (times, run flags, the idle deadline from the last activity, last event and command by type only, the lifecycle); `processes.test.ts` (start counts). Dropped: the cases on pending prompts, a liveness provider re-arming the idle check, Stop's forced deadline, stale wrappers and temporary keys: Pi2Web has none of them (ABWEICHUNGEN T10.1) |
| `lib/stream-client.test.mjs`, `lib/page-stream-registry.test.mjs` | `debug.test.ts` (labels, addresses, a page's agent streams and file watches, gone with the browser); `modules/chat/src/controllers/agent-routes.test.ts` (the chat stream with its holder) |
| `lib/file-watch-registry.test.mjs` (moved from T5.1) | `debug.test.ts` (watches counted while open) |
| `lib/app-update.test.mjs` | Already in T6.6: `modules/settings/src/general.test.ts` |
| (new) | `src/debug.e2e.test.ts`: the panel in the real UI renders the server's snapshot |

### T3.5 (done)

| Pi Web | Pi2Web |
| --- | --- |
| `lib/thinking-levels.test.mjs` | `model-scope.test.ts` (pi-ai's levels per model) |
| `lib/rpc-manager-deferred-model.integration.test.mjs` | Dropped: Pi Web chose the start model itself in-process; pi now does, after its extensions registered their providers. The requested model and level: `model-routes.test.ts`, `model.integration.test.ts` |
| `lib/thinking-level-mid-run.integration.test.mjs` | Dropped: `set_thinking_level` goes to pi unchanged, and pi applies it to the next request |
| moved: see T6.1 and T7.2 below | |

### T3.4 (done)

| Pi Web | Pi2Web |
| --- | --- |
| `lib/bash-output.test.mjs` | `modules/chat/src/services/bash-output.test.ts`, `input-routes.test.ts` (the route), `input.integration.test.ts` (real pi) |
| `lib/session-reference.test.mjs`, `lib/session-markdown.test.mjs` (taken over in T2.3) | moved with their code to `modules/chat/src/*.test.ts`; the resolver reads session files without the SDK |
| `lib/rpc-manager-session-reference.test.mjs` | `session-adapter.test.ts` (order of prompts), `input.integration.test.ts`, `chat-input.e2e.test.ts` |
| `app/api/queue-modes/route.test.mjs` | `input-routes.test.ts`, `input.integration.test.ts` (pi saves and applies the mode) |
| the queue part of `-stop-queue.integration` | `input.integration.test.ts` (steer, follow-up), `session-adapter.test.ts` (Stop and Recall, T3.2) |

### T3.1 (done)

Pi Web's in-process wrapper (`lib/rpc-manager.ts`) does not exist in Pi2Web,
so its tests are not copied; what they checked is tested again against the
adapter, the routes and the real pi (`modules/chat/src/*.test.ts`,
`src/chat-ui.e2e.test.ts`), or moves with the code it tests.

Ported as new tests:

| Pi Web | Pi2Web |
| --- | --- |
| `lib/agent-event-wire.test.mjs` | `events.test.ts`, `reply.test.ts` (projection, signatures, nested calls, codemode snapshots, system messages) |
| `lib/agent-event-stream.test.mjs` | `session-adapter.test.ts` (connected, replay, coalescing, no update after an end), `routes.test.ts` (startup_error), `packages/server/src/sse.test.ts` (backlog) |
| `lib/rpc-manager-user-message-entry.integration.test.mjs` | `session-adapter.test.ts`, `chat.integration.test.ts` |
| `lib/rpc-manager-lifecycle.test.mjs`, `-idle-timeout`, `-shutdown`, `-extension-shutdown` | `processes.test.ts` (idle, limit, exit reasons), `session-adapter.test.ts` (session_ended) |
| `app/api/agent/lease-route.integration.test.mjs`, `state-route.integration.test.mjs` | `routes.test.ts` |
| `lib/rpc-manager-stop-queue.integration.test.mjs` (Stop) | `chat.integration.test.ts`, `chat-ui.e2e.test.ts` |

Moved to the task that ports their code:

| Task | Files |
| --- | --- |
| T3.2 | `lib/rpc-manager-compaction-queue.test.mjs`, `-compaction-queue.integration`, `-command-completion.integration` |
| T3.3 | `lib/rpc-manager-extension-ui.test.mjs`, `-extension-timeout`, `-session-start-dialog`, `-widgets`, `lib/startup-issues.integration.test.mjs` |
| T4.2 | `lib/rpc-manager-session-name.integration.test.mjs`, `lib/rpc-session-info.test.mjs` |
| T6.1 | `lib/rpc-manager-model-config.integration.test.mjs` (a saved models.json edit on reselect), `lib/refreshing-cache.test.mjs` (catalog refresh) |
| T6.6 | `lib/http-dispatcher.test.mjs` |
| T7.1 | `lib/session-liveness.test.mjs` (the registry extensions use) |
| T7.2 | `lib/rpc-manager-branch-model.integration.test.mjs` (the model on a resent branch) |
| T7.3 | `lib/rpc-manager-side.integration.test.mjs`, `-subagent-idle` |
| T7.4 | `lib/builtin-extensions.test.mjs`, `builtin-extensions.integration`, `lib/exact-system-prompt.test.mjs`, `lib/rpc-manager-chat-only.integration.test.mjs`, `-tool-exposure`, `-tool-exposure.integration`, `lib/session-tool-selection.test.mjs` (done: see "T7.4 (part 2)") |

Dropped: `lib/pi-offline.test.mjs` (pi reads `PI_OFFLINE` itself; Pi2Web
passes the environment through).

### T3.2 (done)

| Pi Web | Pi2Web |
| --- | --- |
| `lib/rpc-manager-compaction-queue.test.mjs`, `-compaction-queue.integration` | `session-adapter.test.ts` (park, flush in order, Recall, Stop, images, refusal), `chat.integration.test.ts` (real pi) |
| `lib/rpc-manager-command-completion.integration.test.mjs` | none: pi does not expose argument completions ([proposal](proposals/rpc-argument-completions.md)); `routes.test.ts` checks the empty answer |

Moved: `lib/pi-web-cli-commands.test.mjs` (the launcher's commands) to T11.2,
`lib/project-command-env.test.mjs` (the environment of `!` and agent
commands) to T8.1.

### T3.3 (done)

| Pi Web | Pi2Web |
| --- | --- |
| `lib/rpc-manager-extension-ui.test.mjs`, `-extension-timeout` | `session-adapter.test.ts` (dialogs replayed and closed, timeouts), `routes.test.ts`, `src/chat-ui.e2e.test.ts` (every dialog type in the real UI) |
| `lib/rpc-manager-widgets.test.mjs` (array widgets, state snapshot) | `session-adapter.test.ts` (replay, `display.state()`), `routes.test.ts`; factory widgets do not exist over RPC |
| `lib/rpc-manager-session-start-dialog.test.mjs` | `processes.test.ts`, `chat.integration.test.ts`: such a dialog cannot be answered over RPC (pi bug), the start fails with the reason |
| `lib/startup-issues.integration.test.mjs` | `processes.test.ts` (`piStartError`), `chat.integration.test.ts` (a broken extension named to the page) |

Not taken over: `lib/extension-ui-theme.test.mjs` tests the theme Pi Web
handed to `ctx.ui.custom()` components; RPC has no `custom()` (see
[proposal](proposals/rpc-custom-ui.md)).

### T5.4 (done)

| Pi Web | Pi2Web |
| --- | --- |
| `app/api/cwd/validate/route.test.mjs` | `modules/files/src/controllers/folder-routes.test.ts` (the project's identity; the folder becomes a file root) |
| `lib/directory-browser.test.mjs` | `folder-routes.test.ts` (folders and links to folders, home, parent, a new folder, names that cannot escape). Windows drives are dropped |
| `lib/default-cwd.test.mjs` | `folder-routes.test.ts` (`defaultFolder`: local date under `~/pi-cwd`) |
| `app/api/open-in-explorer/route.test.mjs`, `lib/open-in-file-manager.test.mjs` | `folder-routes.test.ts` (only this machine, only the scope, open and reveal commands, WSL) |
| `lib/project-trust.test.mjs`: status, trusting, links | `modules/settings/src/project-trust.test.ts` (exact, inherited, refused and missing decisions; `.agents/skills`; an unreadable or locked store; a link keyed by its real path; pi's own `ProjectTrustStore` reads ours and we read its) |
| `lib/project-trust.test.mjs`: project extensions run only once trusted | `src/project-trust.integration.test.ts` against the real pi |
| `app/api/project-trust/route.test.mjs` | `project-trust.test.ts` (the listing from the file, refusals with reasons, a busy session, the store unreadable) |
| (new) | `src/project-folder.e2e.test.ts`: a new session in a new folder in the real UI |

Moved:
- `lib/project-trust.test.mjs`: trusting a fresh folder in the same step as adding an MCP server, and the SDK loaders' trust gate, to T6.5 (Settings › MCP); pi gates its own loaders now.
- `lib/subagent-project-trust.integration.test.mjs` to T7.3.

Not taken over:
- `lib/project-groups.test.mjs`, `lib/project-identity.test.mjs`: their cases are Windows path variants (Linux and macOS only); the POSIX key is `packages/session-files/src/project.test.ts`.
- `lib/project-tree*.test.mjs`: the session tree's projection is `packages/session-files/src/tree.ts` (T4.1).
- `lib/key-serializer.test.mjs`: Pi Web's per-key queue for writes in-process; each Pi2Web store keeps its own queue (`ChosenFolders`, the trust lock).

### T5.2 (done)

| Pi Web | Pi2Web |
| --- | --- |
| `lib/git-changes.test.mjs` | `packages/git/src/status.test.mjs`, unchanged but for the import; its fsmonitor case (the hook ran with a cleaned environment) is replaced: no hook runs now (`run.test.ts`) |
| `lib/git-literal-paths.test.mjs` | `packages/git/src/literal-paths.test.mjs` |
| `lib/file-tree-visibility.test.mjs` | `packages/git/src/visibility.test.mjs` (`gitHiddenReasons`), unchanged but for the import |
| `app/api/git/diff/route.test.mjs` | `modules/git/src/controllers/diff-routes.test.mjs`, the same cases on the Hono routes; the Windows junction case is a POSIX link here, which git takes for a file of its own (no diff) |
| `lib/worktree.test.mjs`: worktree operations | `packages/git/src/worktree.test.ts` (list, New worktree, refusals #1431, removal, bare clones #1049, submodules) |
| `app/api/files/list-route.test.mjs`, `app/api/file-index/route.test.mjs`: the Git half | `modules/files/src/controllers/read-routes.test.ts` (a tracked `build/`, an ignored `dist/`, a merge conflict listed once) |
| (new) | `packages/git/src/run.test.ts`: the acceptance. A repository whose config names fsmonitor, hooks, filters, a diff driver, textconv and an external diff goes through every git function; nothing runs. Also: the environment, the user's own filters kept |
| (new) | `modules/git/src/controllers/git-routes.test.ts`: status, worktrees in the page's shapes, refusals |

Not taken over:
- `lib/worktree.test.mjs`: `resolveProject` and its cache (killed git, shared runs, cached answers). Pi2Web groups projects from git's files without running git (`packages/session-files/src/project.ts`, T4.1).

### T5.1 (done)

| Pi Web | Pi2Web |
| --- | --- |
| `app/api/files/list-route.test.mjs` | `modules/files/src/controllers/read-routes.test.ts` (the name list, `hidden=1`, `.git` never; the Git half moves with T5.2) |
| `app/api/files/language-route.test.mjs` | `read-routes.test.ts` (languages, a binary file answers `binary`) |
| `app/api/files/range-route.test.mjs`, `stream-route.test.mjs` | `read-routes.test.ts` (ranges, nosniff, SVG's policy, framing), `packages/files/src/stream.test.ts` (`parseRange`) |
| `app/api/files/backpressure-route.test.mjs` | `packages/files/src/stream.test.ts` (a client that reads nothing), `read-routes.test.ts` (a client that reads gets the whole file) |
| `app/api/files/watch-route.test.mjs` | `read-routes.test.ts` (connected, change on write and delete, refusals). The watch counts of the Debug panel come with T10.1 |
| `app/api/files/manage-route.test.mjs` | `modules/files/src/controllers/write-routes.test.ts` |
| `app/api/files/upload-route.test.mjs`, `lib/file-upload-mode.test.mjs` | `write-routes.test.ts` (conflicts, folder uploads, links on the way, 100 MB, permissions kept) |
| `lib/file-upload.test.mjs` | `packages/files/src/upload.test.ts` |
| `app/api/files/linked-directory-route.test.mjs`, `lib/linked-directory.test.mjs` | `read-routes.test.ts` (a link out is listed with its target, not browsable; one to a parent asks first), `write-routes.test.ts` (allow-link: only the target shown, only for a link in the roots, saved) |
| `lib/file-access.test.mjs`, `lib/paths.test.mjs` | `packages/files/src/scope.test.ts` (canonical containment, `..`, roots resolved afresh; `resolveExistingPath`, `samePath`). The Windows cases are dropped: Linux and macOS only |
| `lib/file-dirent.test.mjs` | `read-routes.test.ts` (links listed by their target, a dangling one left out) |
| `lib/text-preview.test.mjs`, `lib/text-preview-utf16.test.mjs` | `packages/files/src/text-preview*.test.mjs`, unchanged but for reading through an open handle |
| `lib/bounded-form-data.test.mjs` | Hono's body limit on `/api/files/` (`write-routes.test.ts`: two files over 100 MB are refused before anything is written) |
| `app/api/file-index/route.test.mjs` | `read-routes.test.ts` (the index, a search, refusals); the merge-conflict case is `git ls-files` and moves with T5.2 |
| `lib/search-tree.test.mjs` | `packages/web/lib/files/search-tree.test.mjs` (browser code) |
| (new) | `src/files.e2e.test.ts`: the explorer in the real UI (list, open a folder and a file, upload, new folder) |
| (new) | `scope.test.ts`: the chosen folders (`file-roots.json`: 0600, limits, a broken or linked file) |

Not taken over:
- `lib/session-file-references.test.mjs`, `lib/session-path.test.mjs`: a file outside the roots is readable by path now, without reading the transcript (S7, PLAN §8 E18).
- `lib/atomic-file.test.mjs`: Pi Web's atomic replace of session files; Pi2Web writes its own state files the same way in each store (`scope.test.ts` for `file-roots.json`), and pi writes its session files.
- `lib/rotate-preview-secrets.test.mjs`: Next's preview mode secrets; there is no Next.

### T4.4 (done)

| Pi Web | Pi2Web |
| --- | --- |
| `app/api/sessions/export-route.test.mjs` | `modules/sessions/src/controllers/export-routes.test.ts` (a private temporary folder per request, removed afterwards; the policy header, refusals, a link at the output) |
| `lib/content-disposition.test.mjs` | `packages/server/src/http.test.ts` (moved from T5.1: the export is its first user) |
| (new) | `src/export.integration.test.ts`: pi's exporter at rest, running and with the folder gone |
| (new) | `src/export.e2e.test.ts`: Full history in the real UI; a script in the export has no cookie, storage or API |

### T4.3 (done)

| Pi Web | Pi2Web |
| --- | --- |
| `lib/session-fork.test.mjs`: naming | `packages/shared/src/session-fork-name.test.ts` (shortening, suffixes, the source's title); `packages/web/lib/session-tree/session-fork-name.test.mjs` (the title equals the sidebar row's); `modules/sessions/src/controllers/fork-routes.test.ts` (`forkName`: no title, blank title, a fork's suffix) |
| `lib/session-fork.test.mjs`: the copy, refusals, Fork into another folder | `src/fork.integration.test.ts` against the real pi (pi makes every copy now); `modules/sessions/src/controllers/fork-routes.test.ts` (refusals and their codes on the fake pi) |
| `app/api/sessions/fork-route.test.mjs` | `modules/sessions/src/controllers/fork-routes.test.ts`, `src/fork.integration.test.ts` (the copy's row, its origin, a source left as it was, `{ cwd }`) |
| `lib/rpc-manager.test.mjs`: fork, clone, `session_before_fork` | `modules/chat/src/services/fork.test.ts` (the process follows pi, pages reconnect, refusals) and `src/fork.integration.test.ts` (fork, clone, a handler that cancels) |
| `hooks/fork-draft.test.mjs` | unchanged, reading `hooks/useSessionFork.ts` |
| (new) | `src/fork.e2e.test.ts`: Fork, Fork from a message and /clone in the real UI |

Not taken over:
- An open wrapper's leaf picking the branch (`session-fork.test.mjs`, `fork-route.test.mjs`): the sidebar's Fork copies the branch pi is on (T14.4, `src/fork.integration.test.ts`).
- A shell-only branch written by Pi Web, a side chat's copy: pi writes every copy; side chats come with T7.3.

### T4.2 (done)

| Pi Web | Pi2Web |
| --- | --- |
| `lib/session-ui-state-shared.test.mjs` | `modules/sessions/src/models/ui-state.test.mjs` (the shared rules from `@pi2web/shared/ui-state*`; the parse cases against the Zod schema) |
| `lib/session-ui-state.test.mjs` | `modules/sessions/src/models/ui-state-store.test.mjs` (the file now lives in Pi2Web's state directory; the lock is a lock file) |
| `app/api/sessions/ui-state/route.test.mjs` | `manage-routes.test.ts` (round trip, revision in the running poll, refusals, no room for a name) |
| `app/api/sessions/delete-route.test.mjs` | `manage-routes.test.ts` (subagents with their parent, running families kept, re-pointing to the nearest ancestor or none, refusals) |
| `app/api/sessions/runtime-route.test.mjs`: the deletion cases | `manage-routes.test.ts` (an unsaved session's pi stopped, subagent descendants, pins forgotten) |
| `app/api/sessions/rename-route.test.mjs` | `src/sessions.integration.test.ts` against the real pi (running and idle, a gone folder); the wrapper races are gone with the wrapper |
| `app/api/sessions/stats-route.test.mjs` | `manage-routes.test.ts` (totals, model and thinking, unknown ids, refusals) |
| `lib/session-title.test.mjs` | `modules/sessions/src/services/title-text.test.ts` (answer cleanup, input, pi's events); `src/sessions.integration.test.ts` (a new session named with the chosen model, the user's name holds). The transcript and thinking-level cases are gone: the title reads the first message only, and pi clamps the level |
| (new) | `src/sidebar.e2e.test.ts`: the sidebar in the real UI |

Moved: `app/api/sessions/export-route.test.mjs` to T4.4,
`app/api/sessions/fork-route.test.mjs` to T4.3.

### T4.1 (done)

Taken over as `.test.mjs` next to the ported code, as in T2.3, or rewritten:

| Pi Web | Pi2Web |
| --- | --- |
| `lib/session-list-scanner.test.mjs` | `packages/session-files/src/scanner.test.mjs` (still compares with pi's own `SessionManager.listAll()`, loaded from the system pi) |
| `lib/session-search.test.mjs` | `packages/session-files/src/search.test.mjs` |
| `lib/session-reader.test.mjs` | `packages/session-files/src/context.test.mjs` (the history builder); `catalog.test.ts` (the list's reuse, stale answers, a change during a scan, membership, the cache's count and byte bounds); `files.test.ts` (bounded header, lookup by the checked header); `routes.test.ts` (relations, a parent only from the list) |
| `lib/session-reader.pagination.test.mjs` | `packages/session-files/src/context.pagination.test.mjs` |
| `lib/project-tree.test.mjs` | `packages/session-files/src/tree.test.mjs` |
| `lib/message-keys.test.mjs` | `packages/web/lib/transcript/message-keys.test.mjs`, against the new reader (`@pi2web/session-files/context`) |
| `lib/session-reader-entry.test.mjs`, `lib/session-entry-read.test.mjs` | `files.test.ts` (one entry by id, a line across reads, an id only mentioned elsewhere); `routes.test.ts` (deferred bodies); a running session's unwritten entry comes from pi (`live.ts`) |
| `lib/session-membership*.test.mjs` | `routes.test.ts` (a version that follows the files) and the scanner's own tests |
| `app/api/sessions/tool-result-image-route.test.mjs` | `routes.test.ts` (served, cached for good, no SVG) |
| `app/api/sessions/runtime-route.test.mjs`: list versions, gzip, live detail without a file | `routes.test.ts`, `sessions.integration.test.ts` |
| `lib/session-timing.test.mjs` | `packages/session-files/src/timing.test.ts` (T3.5) |

Not taken over:
- `lib/session-reader-external-write.test.mjs`: Pi Web kept a `SessionManager` per open session that could fall behind the file. Pi2Web holds none; the file is read as it is, and pi adds only what it has not written.
- `lib/session-reader-latest-entry.test.mjs`: the latest entry id served Pi Web's in-memory manager check above; the history's revision now comes from the file's size and time, the entry count and the leaf.

### T6.1 (done)

| Pi Web | Pi2Web |
| --- | --- |
| `lib/enabled-models.test.mjs` | `modules/settings/src/services/enabled-models.test.mjs` (unchanged but the imports) |
| `lib/enabled-models-runtime.test.mjs` | `models.test.ts` (the switches through the route, pi's resolver), `models-settings.integration.test.ts` |
| `lib/default-preferences.test.mjs` | `models.test.ts` (defaults, project scope) |
| `lib/model-catalog.test.mjs` | `packages/shared/src/model-catalog.test.mjs` |
| `lib/model-discovery.test.mjs` | `packages/shared/src/model-discovery.test.mjs` (URL and list parsing); pi's resolution of key and endpoint: `models.test.ts`, `models-settings.integration.test.ts` |
| `lib/model-provider-check.test.mjs` | `packages/shared/src/model-provider-check.test.mjs`, pi's verdict from `pi --list-models` instead of the SDK |
| `lib/models-config-store.test.mjs`, `app/api/models-config/route.test.mjs` | `packages/pi-config/src/config-files.test.ts`, `models.test.ts` |
| `app/api/models-config/test/route.test.mjs` | `models.test.ts`, `models-settings.integration.test.ts` (the real pi against the mock model) |
| `lib/model-catalog-refresh.test.mjs`, `-refresh.integration` | `models.test.ts` (one pass for presses at once, offline); pi's own command does the fetching |
| `lib/model-scope.test.mjs` | `packages/pi-config/src/model-scope.test.ts` (since T3.5) |
| `app/api/models/route.test.mjs` | `modules/chat/src/controllers/model-routes.test.ts`, `models-settings.integration.test.ts` (names from models.json) |

Dropped, SDK in-process only: `lib/models-cache.test.mjs` (Pi2Web asks pi each time), `lib/deferred-provider-models.test.mjs`, `-deferred-provider-models.integration`, `lib/llama-cpp.integration.test.mjs`, `lib/model-runtime.integration.test.mjs` (pi composes its runtime itself), `lib/model-mid-run.integration.test.mjs` (pi applies `set_model` itself, T3.5).

Moved: `lib/subagent-model.test.mjs` to T7.3; `lib/provider-credential-store.test.mjs`, `lib/provider-listing-runtime.integration.test.mjs`, `lib/provider-usage.test.mjs` to T6.2.

### T6.2 (done)

| Pi Web | Pi2Web |
| --- | --- |
| `lib/provider-usage.test.mjs` | `modules/settings/src/services/auth/usage-normalize.test.mjs` (the normalizers unchanged; the origin check now lives in the bridge, `packages/bridge/src/auth.ts`), `packages/bridge/src/auth.test.ts` (only the official endpoint, pi's credential, small object answers) |
| `lib/provider-listing-runtime.integration.test.mjs` | `modules/settings/src/auth.integration.test.ts` (the lists from the real pi through the bridge), `packages/bridge/src/auth.test.ts` (every model type, extension registrations) |
| `lib/provider-credential-store.test.mjs` | Dropped: pi stores and removes credentials itself (`pi auth login`, `pi auth logout`); `auth.integration.test.ts` checks what lands in auth.json |
| `app/api/web-auth/route.test.mjs`, `lib/web-auth.test.mjs`, `lib/web-auth-proxy.test.mjs`, `lib/auth-throttle.test.mjs` | Covered since T1.3 by `packages/server/src/auth.test.ts` (credential, Basic, signed sessions, throttle) and `app.test.ts` (login, throttle with the right password, Basic for APIs only, CSRF) |

### T6.3 (done)

| Pi Web | Pi2Web |
| --- | --- |
| `lib/skill-frontmatter.test.mjs` | `modules/settings/src/models/skill-frontmatter.test.mjs`, still checked with the system pi's parser |
| `lib/skill-lock.test.mjs` | `skill-lock.test.mjs` |
| `lib/skill-updates.test.mjs` | `skill-updates.test.mjs` (a rate limit is reported instead of a git fallback; the source after `--`) |
| `app/api/skills/route.test.mjs`, `app/api/skills/content/route.test.mjs`, `lib/skills-service.integration.test.mjs` | `skills.integration.test.ts` (the real pi lists the skills; switch and documents), `skills.test.ts` (install, update, search, check) |

Moved to T7.3: `lib/subagent-skills.test.mjs`, `lib/subagent-skills.integration.test.mjs`.

### T6.4 (done)

| Pi Web | Pi2Web |
| --- | --- |
| `app/api/plugins/route.test.mjs` | `modules/settings/src/plugins.integration.test.ts` against the real pi (top-level extensions, the description from package.json, filters, bulk toggles that keep a filtered entry and refuse an untrusted project), `plugins.test.ts` (bulk toggles, `autoload` kept on enable, a broken settings file reported and left alone) |
| `lib/plugin-updates.test.mjs` | `plugins.test.ts` (pinned sources, one package's check, npm range, git against the upstream ref, offline); the environment is `childEnv`, tested in the server package |

### T6.5 (done)

| Pi Web | Pi2Web |
| --- | --- |
| `lib/mcp-config-file.test.mjs` (moved from T5.1) | `modules/settings/src/services/mcp/mcp.test.ts` (pi's bytes, defaults, overrides, `__proto__`, a broken file untouched, the link rule) |
| `lib/regular-file.test.mjs` (moved from T5.1) | `mcp.test.ts`, `project-trust.test.ts` (a link outside, a broken file) |
| `lib/project-trust.test.mjs` (fresh-folder step, moved from T5.4) | `mcp.test.ts` (root, home, a folder Pi2Web knows, a project below without a decision) |
| `lib/mcp-undo.test.mjs` | `mcp.test.ts` |
| `lib/mcp-add.test.mjs`, `app/api/mcp/route-add.test.mjs` | `mcp.test.ts` (secret only global, host variables to confirm, nothing readable); `mcp.integration.test.ts` (add, name taken with a suggestion, P2W_PASSWORD) |
| `lib/mcp-config-key.test.mjs`, `lib/mcp-config-values.test.mjs` | `mcp.test.ts`; the web app's own tests of the shared walk |
| `lib/mcp-config-read.test.mjs`, `app/api/mcp/route.test.mjs`, `app/api/mcp/route-write.test.mjs` | `mcp.integration.test.ts` against the real pi (listing, switches, exposure, remove and undo, project trust, override), and its contract test: pi's loader refuses exactly the entries the listing refuses |
| `lib/mcp-test.test.mjs`, `app/api/mcp/test/route.test.mjs` | `mcp.integration.test.ts` (pi connects a stdio server; a failing one's stderr masked) |
| `lib/mcp-sign-in.test.mjs`, `lib/mcp-sign-in.integration.test.mjs`, `app/api/mcp/sign-in/route.test.mjs` | `mcp.integration.test.ts`: `pi mcp login` against a local OAuth server, a pasted redirect checked (state, code) and handed to pi's callback, tokens in mcp-auth.json, sign-out |
| `lib/mcp-status.test.mjs` | `mcp.integration.test.ts` (a test's status shown for the entry as the file holds it) |
| `lib/mcp-import.integration.test.mjs` | the importer moved to `packages/shared`; the web app's `mcp-import.test.mjs` runs unchanged |
| `lib/mcp-host.test.mjs`, `lib/mcp-host.integration.test.mjs`, `lib/mcp-transport.test.mjs`, `lib/mcp-read-only-policy*.test.mjs` | Gone with Pi Web's in-process MCP host: pi connects the servers in each session |
| `lib/subagent-mcp.integration.test.mjs` | Moved to T7.3 (subagents) |

### T6.6 (done)

| Pi Web | Pi2Web |
| --- | --- |
| `lib/global-settings-file.test.mjs` (moved from T5.1) | `packages/pi-config/src/config-files.test.ts`; `modules/settings/src/general.test.ts` (other keys kept, nothing created for a default) |
| `app/api/http-proxy/route.test.mjs` | `general.test.ts` (shown without credentials, refused URLs, removed) |
| `app/api/notices/route.test.mjs` | `general.test.ts` (one key, pi's migration of `showCacheMissNotices`) |
| `app/api/tools/settings/route.test.mjs`, `lib/codemode-settings.test.mjs` | `general.test.ts` (built-in tools as minimal edits, Code mode, `codemode.mode`, `codemode.inlineBudget`, one change per request) |
| `lib/powershell-settings.test.mjs` | `general.test.ts` for the built-in tools; the PowerShell switch is gone (Linux and macOS only) |
| `app/api/subagents/settings/route.test.mjs`, `lib/subagent-settings.test.mjs` | `general.test.ts` (the switch and the limit, 0600, other keys kept); the per-profile switch moves to T7.3 |
| `lib/transcript-notices.test.mjs` | `packages/session-files/src/notices.test.ts` (cache misses and their cause, compaction, cache warming, summary costs, dropped reasoning, the live tracker), `modules/sessions/src/controllers/list-routes.test.ts` (history pages carry them, the switch changes the snapshot) |
| `lib/chat-only.test.mjs`, `lib/codemode-workers.test.mjs`, `lib/subagent-codemode-scope.integration.test.mjs` | Moved to T7.4 (tool presets, Chat only; see there) and T7.3 (subagents): they need the bridge |

### T7.2 (done)

| Pi Web | Pi2Web |
| --- | --- |
| `lib/rpc-manager-branch-model.integration.test.mjs` (#1715) | `src/tree.integration.test.ts`: pi 1.7 records the model with each response and resumes from it, so the resent message's branch continues on the model the session ran; the bridge's command records nothing. Pi Web's own `model_change` before the run is not needed |
| Edit from here (`navigate_tree` in `rpc-manager`) | `src/tree.integration.test.ts` (move, branch, back, unknown entry, `session_before_tree` says no, the command hidden and refused), `src/tree.e2e.test.ts` (the real UI), `packages/bridge/src/commands.test.ts` |

### T7.3 (done)

| Pi Web | Pi2Web |
| --- | --- |
| `lib/side-session.test.mjs` | `src/side.integration.test.ts` against the real pi: the parent's active branch (a moved leaf too), the side entry with the tools, the boundary as the leaf, a name from the selection, the first question names it, refused nesting and fork, damaged metadata refused (409). The bounded head read is gone: pi2web's scan folds every entry. Usage of own entries: `packages/session-files` (`sideOwnEntries`, since T4.1). Read-only and Chat-only parents: `src/tool-presets.integration.test.ts` (T7.4) |
| `lib/rpc-manager-side.integration.test.mjs` | `src/side.integration.test.ts`: no edit, write or extension tool (pi's `--tools` allow-list from the side entry, `--no-mcp`), the boundary text reaches the model, the first prompt names it once; Read-only and Chat-only parents in `src/tool-presets.integration.test.ts` (T7.4) |
| `/side` in the UI | `src/side.e2e.test.ts` (the tab, the answer, the name, the main chat unchanged) |

Subagents:

| Pi Web | Pi2Web |
| --- | --- |
| `app/api/subagents/profiles/route.test.mjs`, the profile parts of `lib/subagents.test.mjs` | `modules/subagents/src/subagents.test.ts`: list (built-ins, global, project), save 0600 and read back, delete, foreign keys and `ext:` selectors kept, a broken frontmatter never overwritten, built-ins switched by name in `agents/settings.json`, bad names, folders outside, a `.pi` leading out, project profiles only in trusted folders, lenient reading. Code mode, skill and extension selectors are kept as written but not applied (TASKS T7.3) |
| `lib/subagent-prompt.test.mjs` | `packages/shared/src/subagent.test.ts` (an exact prompt for tool-free and replace-mode profiles, an appended one otherwise, the pi options per snapshot) |
| `lib/subagent-extension.test.mjs`, `lib/subagent-extension.integration.test.mjs` | `packages/bridge/src/subagents.test.ts` (three `model-only` tools, the request per call, cancel on abort, entries limited to the subagent types), `src/subagents.integration.test.ts` (no `Agent` with the switch off, the description lists the profiles). The legacy extension removal is dropped (TASKS T7.3) |
| `lib/subagent-runtime.test.mjs`, `lib/subagent-runtime.integration.test.mjs`, `lib/subagent-wait.test.mjs`, `lib/subagent-parent-completion.integration.test.mjs` | `src/subagents.integration.test.ts` against the real pi: foreground result, entries `queued`, `running`, `completed`, a background report that starts the parent's turn, collecting with `get_subagent_result`, another session's child not found, Stop reaching the child, a reopened child keeping its limits; `modules/subagents/src/services/run-text.test.ts` (outcome from `stopReason`, the texts). Since T14.6 also `src/subagent-runs.integration.test.ts` (literal task, `max_turns`, usage in the parent, a report steered in mid-run, `ext:` selectors), `src/subagent-launch.integration.test.ts` (`skills:`, `extensions:`, Code mode, `inherit_context`, `input_files`), `src/subagent-worktree.integration.test.ts` (worktree isolation, in bwrap too) and `src/subagent-legacy.integration.test.ts`; `persist_session` is not ported |
| `lib/subagent-queue.test.mjs` | `src/subagents.integration.test.ts` (`maxConcurrent` 1: the second waits queued, never both running) |
| `lib/rpc-manager-subagent-idle.integration.test.mjs` | `modules/sessions/src/controllers/list-routes.test.ts` (a child left `running` without a run reads `interrupted`), the lease's `subagentsActive` |
| `lib/subagent-model.test.mjs` | pi's `--model` resolves `provider/id` and bare ids itself; the order call, profile, parent is in `tool-setup.ts` |
| `lib/subagent-project-trust.integration.test.mjs` | A child is a session of its folder and runs on its trust decision (T5.4 tests); project profiles only in trusted folders (`profiles.test.ts`) |
| `src/subagents.e2e.test.ts` | New: the child's work opens in the side panel from the parent's tool card |

Dropped with the features TASKS T7.3 lists as not ported: `app/api/subagents/runtime-route.test.mjs` (route dropped), `lib/subagent-input.test.mjs` (`input_files`), `lib/subagent-isolation.test.mjs` (worktrees), `lib/subagent-extension-scope.integration.test.mjs`, `lib/subagent-late-tools.integration.test.mjs`, `lib/subagent-package-scope.integration.test.mjs` (extension scoping: a profile loads all of pi's extensions or none), `lib/subagent-skills.test.mjs`, `lib/subagent-skills.integration.test.mjs` (named skills: all or none), `lib/subagent-mcp.integration.test.mjs` (`mcp: on` starts pi without `--no-mcp`; read-only MCP policy and Code mode come with T7.4 or not at all), `lib/subagent-codemode-scope.integration.test.mjs` (no Code mode in children), `lib/subagent-manual-compaction.integration.test.mjs` (reports are pi follow-ups, not steered in at `turn_end`).

### T7.4 (part 1: tool permissions, new)

No Pi Web test covers it; new: `packages/permissions/src/rules.test.ts` (command splits, the defaults, precedence, strict allow, path patterns and links), `modules/permissions/src/permissions.test.ts` (the route, an unreadable file, the gate's tokens and closed dialogs), `packages/bridge/src/permissions.test.ts`, `src/permissions.integration.test.ts` and `src/permissions.e2e.test.ts` (`rm -rf` asked, denied, allowed, a deny rule, allowed in the session, Stop). T14.7 adds a rule's project (also in a linked worktree, in the rules, the gate and the e2e test) and the session's allowance after a restart (the gate and `src/permissions.integration.test.ts`).

### T7.4 (part 2: tool presets, done)

| Pi Web | Pi2Web |
| --- | --- |
| `lib/session-tool-selection.test.mjs` | `packages/bridge/src/tools.test.ts` (the newest valid entry wins, built-ins only, a cleared entry returns to `defaultTools`, the written entries), `packages/server/src/session-relation.ts` read through `src/tool-presets.integration.test.ts` |
| `lib/rpc-manager-tool-exposure.test.mjs`, `-tool-exposure.integration` | `packages/bridge/src/tools.test.ts` (a pin replaces only the built-ins and keeps extension tools, hidden tools not listed), `src/tool-presets.integration.test.ts` (pin at start and after a restart, `set_tools` live, clearing, the pin over a branch's recorded tools after `navigate_tree`). The PowerShell cases are gone (Linux and macOS only); Code mode's description and request projection are pi's own (`get_tools` lists what pi reports) |
| `lib/exact-system-prompt.test.mjs`, `lib/chat-only.test.mjs` | `packages/bridge/src/tools.test.ts` (the context files alone, in pi's order, joined by a blank line), `src/tool-presets.integration.test.ts` (no tools and the `AGENTS.md` text as the request's system prompt; leaving Chat only gives pi's prompt again) |
| `lib/rpc-manager-chat-only.integration.test.mjs` | `src/chat-only-model.integration.test.ts` and `packages/bridge/src/chat-only-model.test.ts` (T14.7): a model only an extension provides is refused in Chat only with Pi Web's reason (#804), and a session switched to Chat only says which model pi took instead |
| `lib/builtin-extensions.test.mjs`, `builtin-extensions.integration` | Dropped: pi 1.7 loads Code mode, `tool_search` and MCP itself; their switches are pi settings (`general.test.ts`, T6.x). The read-only MCP policy moved into the bridge: `packages/bridge/src/tools.test.ts` |
| `lib/codemode-workers.test.mjs` | Dropped: pi's own default for `PI_CODEMODE_MAX_WORKERS` applies |
| New | `src/tool-presets.e2e.test.ts` (real UI: Read-only in a new composer, then Chat only: no tools, `AGENTS.md` alone) |

### T8.1 (session sandbox, new)

No Pi Web test covers it; new: `packages/sandbox/src/sandbox.test.ts` (the policy, pi's file tools, granted and protected folders, the macOS profile, the environment, quoting, with real bubblewrap), `packages/bridge/src/sandbox.test.ts` (refusal, unavailable blocks the tools, a recorded sandbox starts sandboxed, the server's folder list and its refresh), `modules/sandbox/src/sandbox.test.ts` (the settings route and file), `packages/web/lib/settings/sandbox.test.mjs` (a project's choice, folder warnings), `src/sandbox.integration.test.ts` (real pi and bwrap: `~/.ssh` and pi's folder out of reach, the choice across a restart, a granted folder in a running session) and `src/sandbox.e2e.test.ts` (real UI: Settings › Sandbox, a sandboxed new session, switched off in the composer). T14.7: `src/sandbox-outside-tools.integration.test.ts` (an extension's tool asked about in the sandbox, unasked with the switch or without the sandbox), `packages/bridge/src/outside-tools.test.ts`; `packages/sandbox/src/sensitive.test.ts` (sensitive places read-only or hidden in grants, freed ones, `/mnt` hidden, with real bubblewrap), `packages/shared/src/path-glob.test.ts`, `modules/sandbox/src/grants.test.ts` (patterns expanded, freed places, suggestions), `src/sandbox-sensitive.integration.test.ts` (real pi and bwrap: a writable home keeps its start files, freed ones are writable, a pattern grants what matches) a second `src/sandbox.e2e.test.ts` case (a suggestion and a sensitive place's switch in the real UI); a session's own folders in `src/sandbox.integration.test.ts` (real pi and bwrap) and a third `src/sandbox.e2e.test.ts` case (chosen in the composer through the folder picker).

### T9.1 (workflow engine, done)

Seventeen files moved to `packages/workflows/src/` at the same paths (126 tests). They import the `.ts` files directly; `createWorkflowService` gets `{ agentDir, host }` instead of `assertCwdAllowed`, and `PI_CODING_AGENT_DIR` is no longer set (the engine reads no pi folder).

| Pi Web | Pi2Web |
| --- | --- |
| `lib/workflows/{agent/plan,agent/run,engine/runner,expressions/sandbox,http/http,import/n8n,evaluations,store,triggers/cli-sessions}.test.mjs` | Same tests, unchanged apart from imports |
| `lib/workflows/engine/flow.test.mjs`, `hosted/hosted.test.mjs` | The resume webhook is `handleResumeWebhook(service, request, executionId, token)`; the global service (`getWorkflowService`) is gone, the test keeps its own |
| `lib/workflows/engine/hardening.test.mjs`, `nodes/data.test.mjs` | `jiti` replaced by `await import` |
| `lib/workflows/backup.test.mjs` | The CLI (`bin/pi-web-workflows.js`) became `offline.ts` (`offlineBackup`, `rotateCredentialKey`, `P2W_ENCRYPTION_KEY`); the command line that calls it comes with T9.2 |
| `lib/workflows/nodes/code-actions.test.mjs` | Git auth from `nodes/git.ts`; the Pi Session node runs against a fake `host.sessions` (the real one, over pi's files, comes with T9.5) |
| `lib/workflows/plugins/loader.test.mjs` | The example plugin is a fixture in `plugins/fixtures/hello-plugin/` (the SDK package follows with T9.5) |
| `lib/workflows/triggers/triggers.test.mjs` | The exposure warning follows `P2W_AUTH` (none) and `P2W_HOST` |

### T9.2 (workflow API, done)

| Pi Web | Pi2Web |
| --- | --- |
| `lib/workflows/proxy.test.mjs` | `modules/workflows/src/auth.test.ts`: the workflow API answers 401 without a login, health answers anonymous callers with `{ status }` only (a header claiming a login changes nothing) and logged-in callers with counts; a service that cannot start answers 503. The matcher and page cases have no counterpart: Pi2Web guards every `/api` path in the server; the public routes ("outside the matcher") are on their own listener since T9.4, see below |

New: `modules/workflows/src/routes.test.ts` (create, save with the version check, rename, list, versions, export, duplicate, delete; fixed paths such as `/api/workflows/settings` are not taken for a workflow id; JSON and field checks; a manual run, its data, stop and retry refusals, binary ids of another execution; credentials masked and listed without values; project workflows only in an allowed and trusted folder, trusting from the Workflows page, backup targets inside the file scope), `src/workflow-cli.test.ts` (`pi2web workflows backup` and `rotate-key`, the CLI of `backup.test.mjs`), `packages/pi-config/src/trust.test.ts` (`decisionSync`) and a `listProfilesSync` case in `modules/subagents/src/subagents.test.ts`.

### T9.3 (agent node and Build with pi over RPC, done)

| Pi Web | Pi2Web |
| --- | --- |
| `lib/workflows/agent.integration.test.mjs` | `src/workflow-agent.integration.test.ts` against the real pi with the mock LLM: A0.1 (manual trigger → set → agent → if → set; the read-only preset reaches pi; the workflow-run entry right after the header, the name, the external-data marking), A0.2 (reopened, the session keeps its model and tools), an unknown model fails before a session exists, `keepSessionAliveMs` ends the session's pi (the file stays), Stop aborts the session |
| `lib/workflows/builder/builder.test.mjs` | `packages/workflows/src/builder/builder.test.mjs`: the same five tests, plus `WorkflowBuilder` (draft, one proposal per workflow, events, accept with the version check, reject, the dry test run, the session record) |
| `lib/workflows/builder.integration.test.mjs` | `src/workflow-builder.integration.test.ts`: the builder session has only `read` and its tools and names its workflow after the header; it proposes through `workflow_propose`, test-runs dry through `workflow_test_run`, the person accepts (409 for a stale version), the draft route, a second message goes to the same session. The real run's question and token: `modules/workflows/src/services/tool-calls.test.ts` and `packages/bridge/src/workflow-tools.test.ts`. The golden-prompt replay A3b.1: `src/workflow-builder-golden.integration.test.ts`, Pi Web's recorded model steps (`src/__fixtures__/builder-golden`) answered by the mock provider to a real builder session |
| `lib/workflows/agent-profiles.integration.test.mjs` | "A sub-workflow is a tool of the agent": `src/workflow-builder.integration.test.ts`. A3.1 (a profile with two subagents on their nodes' models, a skill and an MCP server chosen by name, a profile the node does not allow refused), `forkTemplate` and window memory: `src/workflow-agent-a3-profile.integration.test.ts`. Structured output correction, fallback model, persistent session, worktree, budget: `src/workflow-agent-a3.integration.test.ts`. Shared helpers: `src/workflow-agent.test-support.ts` |

New: `packages/shared/src/workflow-session.test.ts` (the workflow-run entry and the pi options it gives: allow-list, MCP patterns, subagent policy, the builder's options), `packages/server/src/session-relation.test.ts` (workflow and builder relations, a damaged entry refuses the start, a side entry wins), `modules/workflows/src/services/tool-calls.test.ts` (tools per session, refused calls, the builder works on its own workflow, the real run's one-time token), `packages/bridge/src/workflow-tools.test.ts` (registration, a call, the confirm dialog), and a workflow-run case in `packages/bridge/src/tools.test.ts` (read-only MCP policy).

### T9.4 (public listener and read-only agents behind public data, done)

| Pi Web | Pi2Web |
| --- | --- |
| `lib/workflows/proxy.test.mjs` "public webhook routes are outside the matcher", "every page … except /login and the public routes is behind the matcher" | `packages/server/src/public-app.test.ts`: the public listener answers admin, API, SPA and login paths with 404, with a cookie, a token or Basic credentials too; the Cookie header is gone before a route sees it (Authorization and the body stay); default headers (CSP sandbox, nosniff, no-referrer, no-store), also on a redirect; a 500 says nothing. `src/main.test.ts` "W1": the real process with both ports, an activated webhook answers on the public port only, its URL names the public origin; a public port in use stops the start |
| Webhook, form, chat and resume routes (`app/webhook*`, `app/form*`, `app/chat*`, untested there as routes) | `modules/workflows/src/controllers/public-routes.test.ts`: production webhook, form and chat on the public listener only, not on the admin port; a test webhook and a Wait's one-time resume there; undecodable paths are 404 |

New: `packages/workflows/src/agent/public-input.test.mjs` (W2: which nodes are public sources, the read-only plan, an agent behind a webhook runs read-only in manual runs too, "full" lifts it with the editor's warning, an expression never lifts it, a read-only run never reopens a persistent session opened with full tools, a file trigger still only warns), a W2 case in `src/workflow-agent.integration.test.ts` (a webhook on the public listener, an agent set to full tools: pi gets read, grep, find and ls only, and the session's workflow-run entry holds the read-only snapshot) and the public listener settings in `packages/server/src/config.test.ts`.

### T9.5 (triggers, plugins, OAuth2, done)

- `workflow-plugins/{email,github,http,telegram}/test/*.test.mjs` (9 tests) run from `pi2web/workflow-plugins/`; the plugins' `../../../packages/workflow-sdk/src/index.ts` import resolves to the SDK in `pi2web/packages/workflow-sdk`. Unchanged apart from a removed unused assignment (telegram) that lint reported.
- `packages/workflow-sdk/` is the SDK from the old tree, renamed `@pi2web/workflow-sdk`; `test/compat.ts` checks against `packages/workflows` (its old counterpart was Pi Web's `lib/workflows`). Its `examples/hello-plugin/test` runs in the glob.
- `lib/workflows/plugins/bundled.integration.test.mjs` → `modules/workflows/src/services/bundled-plugins.test.ts` (P7): the same assertions on the engine built with the bundled plugins from `plugin-discovery.ts`.
- New: `modules/workflows/src/controllers/oauth2-routes.test.ts` (sign-in against a local token endpoint, PKCE, one-time state, the stored token decrypted from the database), `plugin-discovery.test.ts`, `session-actions.test.ts`, `modules/sessions/src/services/session-markdown.test.ts`, `modules/sessions/src/services/workflow-host.test.ts` (a real Pi session file: stats, transcript, rename, pin, delete).
- `packages/pi-rpc/src/testing/fake-pi.ts` answers `set_session_name`, which the rename path needs.

### T9.6 (workflow UI and E2E, done)

| Pi Web | Pi2Web |
| --- | --- |
| `lib/workflows/client/editor.test.mjs` | `packages/web/lib/workflows/client/editor.test.mjs`: unchanged apart from the engine's node types and conditions, now from `packages/workflows/src` |
| `lib/workflows/client/safari.test.mjs` | `packages/web/lib/workflows/client/safari.test.mjs`: unchanged; the built chunks are also checked by `build/check-legacy-syntax.ts` |
| `e2e/workflows/{editor,triggers,agents,builder,flow-data,extras}.mjs` (P1, P2, P3a, P3b, P4, P6) | `e2e/workflows/*.mjs`, run by `e2e/workflows.test.ts` against the real server (both listeners), the system pi and the mock model. Changed: the shared part is `e2e/workflows/support.mjs` (logged-in contexts through the startup URL, authenticated API calls); webhooks, forms and chats go to the public listener (W1); the form visitor has no login; `waitForFunction` (the page's CSP forbids its eval) is polled from Node; Pi Web's faux provider extension (`agents-setup.mjs`) is the mock model under the names `e2e-faux/steady` and `quick`, the builder's script played by its reply function |
| `e2e/workflows/resilience/{run,child}.mjs` (P5 A5.1, scenarios 1–7) | Same scenarios on `@pi2web/workflows`' service, run by `e2e/workflows-resilience.test.ts` (one test per scenario) |
| `e2e/workflows/resilience/soak.mjs` (24 h), `e2e/workflows/builder-golden-live.mjs` (a real model, monthly) | Not taken over: neither runs in a test suite (`ABWEICHUNGEN.md`, T9.6/3) |
| (new) | `e2e/workflows/plugins.mjs` (P7): Workflows › Settings lists the four bundled plugins with their node types, Reload, and the Node Creator adds their nodes |
