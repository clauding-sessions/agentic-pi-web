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

### T10.1

- `lib/app-update.test.mjs`
- `lib/file-watch-registry.test.mjs` (from T5.1)
- `lib/debug-snapshot.test.mjs`
- `lib/web-push.test.mjs`

### T11.2

- `lib/browser-opener.test.mjs`
- `lib/network-addresses.test.mjs`
- `lib/node-cli.test.mjs`
- `lib/node-version.test.mjs`
- `lib/npx.test.mjs`
- `lib/pi-web-node-args.test.mjs`
- `lib/pi-web-options.test.mjs`
- `lib/process-lifecycle.test.mjs`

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
| `lib/bash-output.test.mjs` | `modules/chat/src/bash-output.test.ts`, `input-routes.test.ts` (the route), `input.integration.test.ts` (real pi) |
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
| T7.4 | `lib/builtin-extensions.test.mjs`, `builtin-extensions.integration`, `lib/exact-system-prompt.test.mjs`, `lib/rpc-manager-chat-only.integration.test.mjs`, `-tool-exposure`, `-tool-exposure.integration`, `lib/session-tool-selection.test.mjs` |
| T10.1 | `app/api/agent/debug-route.integration.test.mjs`, `lib/rpc-manager-debug.test.mjs`, `lib/stream-client.test.mjs`, `lib/page-stream-registry.test.mjs` |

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

### T4.4 (done)

| Pi Web | Pi2Web |
| --- | --- |
| `app/api/sessions/export-route.test.mjs` | `modules/sessions/src/export.test.ts` (a private temporary folder per request, removed afterwards; the policy header, refusals, a link at the output) |
| `lib/content-disposition.test.mjs` | `packages/server/src/http.test.ts` (moved from T5.1: the export is its first user) |
| (new) | `src/export.integration.test.ts`: pi's exporter at rest, running and with the folder gone |
| (new) | `src/export.e2e.test.ts`: Full history in the real UI; a script in the export has no cookie, storage or API |

### T4.3 (done)

| Pi Web | Pi2Web |
| --- | --- |
| `lib/session-fork.test.mjs`: naming | `packages/shared/src/session-fork-name.test.ts` (shortening, suffixes, the source's title); `packages/web/lib/session-fork-name.test.mjs` (the title equals the sidebar row's); `modules/sessions/src/fork.test.ts` (`forkName`: no title, blank title, a fork's suffix) |
| `lib/session-fork.test.mjs`: the copy, refusals, Fork into another folder | `src/fork.integration.test.ts` against the real pi (pi makes every copy now); `modules/sessions/src/fork.test.ts` (refusals and their codes on the fake pi) |
| `app/api/sessions/fork-route.test.mjs` | `modules/sessions/src/fork.test.ts`, `src/fork.integration.test.ts` (the copy's row, its origin, a source left as it was, `{ cwd }`) |
| `lib/rpc-manager.test.mjs`: fork, clone, `session_before_fork` | `modules/chat/src/fork.test.ts` (the process follows pi, pages reconnect, refusals) and `src/fork.integration.test.ts` (fork, clone, a handler that cancels) |
| `hooks/fork-draft.test.mjs` | unchanged, reading `hooks/useSessionFork.ts` |
| (new) | `src/fork.e2e.test.ts`: Fork, Fork from a message and /clone in the real UI |

Not taken over:
- An open wrapper's leaf picking the branch (`session-fork.test.mjs`, `fork-route.test.mjs`): the sidebar's Fork copies the whole file now, with pi's `--fork`.
- A shell-only branch written by Pi Web, a side chat's copy: pi writes every copy; side chats come with T7.3.

### T4.2 (done)

| Pi Web | Pi2Web |
| --- | --- |
| `lib/session-ui-state-shared.test.mjs` | `modules/sessions/src/ui-state.test.mjs` (the shared rules from `@pi2web/shared/ui-state*`; the parse cases against the Zod schema) |
| `lib/session-ui-state.test.mjs` | `modules/sessions/src/ui-state-store.test.mjs` (the file now lives in Pi2Web's state directory; the lock is a lock file) |
| `app/api/sessions/ui-state/route.test.mjs` | `manage-routes.test.ts` (round trip, revision in the running poll, refusals, no room for a name) |
| `app/api/sessions/delete-route.test.mjs` | `manage-routes.test.ts` (subagents with their parent, running families kept, re-pointing to the nearest ancestor or none, refusals) |
| `app/api/sessions/runtime-route.test.mjs`: the deletion cases | `manage-routes.test.ts` (an unsaved session's pi stopped, subagent descendants, pins forgotten) |
| `app/api/sessions/rename-route.test.mjs` | `src/sessions.integration.test.ts` against the real pi (running and idle, a gone folder); the wrapper races are gone with the wrapper |
| `app/api/sessions/stats-route.test.mjs` | `manage-routes.test.ts` (totals, model and thinking, unknown ids, refusals) |
| `lib/session-title.test.mjs` | `modules/sessions/src/title-text.test.ts` (answer cleanup, input, pi's events); `src/sessions.integration.test.ts` (a new session named with the chosen model, the user's name holds). The transcript and thinking-level cases are gone: the title reads the first message only, and pi clamps the level |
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
| `lib/message-keys.test.mjs` | `packages/web/lib/message-keys.test.mjs`, against the new reader (`@pi2web/session-files/context`) |
| `lib/session-reader-entry.test.mjs`, `lib/session-entry-read.test.mjs` | `files.test.ts` (one entry by id, a line across reads, an id only mentioned elsewhere); `routes.test.ts` (deferred bodies); a running session's unwritten entry comes from pi (`live.ts`) |
| `lib/session-membership*.test.mjs` | `routes.test.ts` (a version that follows the files) and the scanner's own tests |
| `app/api/sessions/tool-result-image-route.test.mjs` | `routes.test.ts` (served, cached for good, no SVG) |
| `app/api/sessions/runtime-route.test.mjs`: list versions, gzip, live detail without a file | `routes.test.ts`, `sessions.integration.test.ts` |
| `lib/session-timing.test.mjs` | `packages/session-files/src/timing.test.ts` (T3.5) |

Not taken over:
- `lib/session-reader-external-write.test.mjs`: Pi Web kept a `SessionManager` per open session that could fall behind the file. Pi2Web holds none; the file is read as it is, and pi adds only what it has not written.
- `lib/session-reader-latest-entry.test.mjs`: the latest entry id served Pi Web's in-memory manager check above; the history's revision now comes from the file's size and time, the entry count and the leaf.

### T5.1 (done)

| Pi Web | Pi2Web |
| --- | --- |
| `app/api/files/list-route.test.mjs` | `modules/files/src/routes.test.ts` (Git decides in a work tree, the name list outside, `hidden=1` with reasons) |
| `app/api/files/language-route.test.mjs` | `routes.test.ts` (the language of a read, `.m` plain, a binary file without its bytes); the table itself is `packages/files/src/language.ts` |
| `app/api/files/range-route.test.mjs`, `stream-route.test.mjs` | `routes.test.ts` (ranges, 416, nosniff, SVG under a policy that runs nothing, downloads as attachments) |
| `app/api/files/backpressure-route.test.mjs` | `packages/files/src/stream.test.mjs` (against the stream: reads follow the client; a link at the end is refused) |
| `app/api/files/manage-route.test.mjs` | `routes.test.ts` (mkdir, rename, move, delete, no replace, hard link, `.git` in any case, outside, the project folder, a link deleted itself) |
| `app/api/files/upload-route.test.mjs` | `routes.test.ts` (strategies, folders with paths, unsafe paths, a link on the way, a directory not replaced, the 100MB limit) |
| `app/api/files/linked-directory-route.test.mjs` | `routes.test.ts` (listed with its target, refused beneath, allowed only for the target shown) |
| `app/api/files/watch-route.test.mjs` | `routes.test.ts` (connected, a change with its version, a file not there yet); the Debug panel's count of watches moves to T10.1 with `lib/file-watch-registry.test.mjs` |
| `app/api/file-index/route.test.mjs` | `routes.test.ts` (a merge conflict once, ranked matches, refusals) |
| `lib/file-access.test.mjs` | `packages/files/src/paths.test.mjs` (canonical roots afresh each check, a link out, `..` beside a link); the call-order test of the synchronous version is gone with it |
| `lib/paths.test.mjs` | `paths.test.mjs` (POSIX only: `samePath`, `resolveExistingPath`); the Windows and UNC cases are gone |
| `lib/linked-directory.test.mjs` | `packages/files/src/linked-directory.test.mjs` |
| `lib/file-upload.test.mjs`, `lib/file-upload-mode.test.mjs` | `packages/files/src/upload.test.mjs` (the conflict strategy is a Zod enum now) |
| `lib/text-preview.test.mjs`, `lib/text-preview-utf16.test.mjs` | `packages/files/src/text-preview*.test.mjs` (reads from the opened handle) |
| `lib/file-tree-visibility.test.mjs` | `packages/git/src/visibility.test.mjs` |
| `lib/session-file-references.test.mjs` | `packages/session-files/src/file-references.test.mjs`; the bash-output case is the chat module's (E4), the id case the route's Zod schema |
| `lib/search-tree.test.mjs` | `packages/web/lib/search-tree.test.mjs` (browser code, taken over with T2.3 but its test was left here) |
| `lib/file-dirent.test.mjs` | `routes.test.ts` (a link to a folder lists as a folder; a dangling one is left out) |

Not taken over:
- Fault injection by replacing `fs` functions (`upload-route.test.mjs`: a full disk, a failed rename): the ported code imports Node's functions directly, which a test cannot swap. The staging folder is still removed in a `finally`, and the overwrite case checks no staging folder is left.
- `lib/bounded-form-data.test.mjs`: the server's body limit (`packages/server`, per module) bounds the request before it is parsed.

Moved: `lib/git-literal-paths.test.mjs` to T5.2; `lib/open-in-file-manager.test.mjs` to T5.4; `lib/file-watch-registry.test.mjs` to T10.1; `lib/regular-file.test.mjs`, `lib/atomic-file.test.mjs`, `lib/global-settings-file.test.mjs` to T6.6 (settings files); `lib/mcp-config-file.test.mjs` to T6.5; `app/api/subagents/profiles/route.test.mjs` to T7.3; Dropped: `lib/session-path.test.mjs` (Pi2Web finds a session by its checked header, `packages/session-files`) and `lib/rotate-preview-secrets.test.mjs` (Next's preview secrets).

### T5.2 (done)

| Pi Web | Pi2Web |
| --- | --- |
| `app/api/git/diff/route.test.mjs` | `modules/git/src/diff-route.test.mjs` (17 cases on the git module; the Windows junction case is gone) |
| `lib/git-changes.test.mjs` | `packages/git/src/changes.test.mjs` (parsing, badges, a repository behind a link, untracked line counts, an aborted scan). Gone: the tests that counted synchronous fs calls by swapping fs functions (the code reads only with `fs/promises`), and the one whose fsmonitor hook had to run: it never runs now (`hardening.test.mjs`) |
| `lib/git-literal-paths.test.mjs` | `packages/git/src/literal-paths.test.mjs` |
| `lib/worktree.test.mjs` | `packages/git/src/worktree.test.mjs` (worktree operations; project grouping now from `packages/session-files`, which learned the `.bare` layout and submodule worktrees for it). Gone: the cache, killed-git and shared-process tests of Pi Web's git-based project resolver (the session list reads git's files, it starts no git) and `worktreeHasUncommittedFiles` (no caller) |
| (new) | `packages/git/src/hardening.test.mjs`: a repository with an fsmonitor hook, hooks, clean/smudge/process filters, an external diff and textconv; plain git fires each, Pi2Web's calls none |
| (new) | `modules/git/src/worktree-routes.test.ts`: listing and grants, refusal codes, a dirty removal only with force, refusals outside |

### T5.4 (done)

| Pi Web | Pi2Web |
| --- | --- |
| `app/api/cwd/validate/route.test.mjs` | `modules/files/src/project-routes.test.ts` (the project identity, the folder browsable once chosen, refusals) |
| `app/api/open-in-explorer/route.test.mjs` | `project-routes.test.ts` (only for this machine, outside the folders refused before the path is looked at) |
| `lib/open-in-file-manager.test.mjs` | `modules/files/src/file-manager.test.mjs` (Linux, macOS and WSL's Explorer; Windows is gone) |
| `lib/default-cwd.test.mjs` | `project-routes.test.ts` |
| `lib/directory-browser.test.mjs` | `packages/files/src/browse.test.mjs` (the Windows drive picker is gone) |
| `app/api/project-trust/route.test.mjs`, `lib/project-trust.test.mjs` | `modules/settings/src/trust.test.ts` (the status as pi resolves it, the listing, refusals with reasons) and `src/trust.integration.test.ts` against the real pi (pi writes trust.json, project code runs only in sessions after). Gone with the code: fresh-folder trust for Settings › MCP (moves to T6.5), and the store's lock and writes (pi's own now) |
| `lib/project-identity.test.mjs` | `packages/session-files/src/project.test.ts` (the POSIX case) |
| `lib/project-groups.test.mjs` | `packages/web/lib/project-groups.test.mjs` (the POSIX case) |
| `lib/project-tree.summary.test.mjs` | `packages/session-files/src/tree.summary.test.mjs` |
| (new) | `src/project.e2e.test.ts`: a new session in a new folder through the real folder picker |

Dropped: `lib/key-serializer.test.mjs` (serialized Pi Web's own trust.json writes; pi writes it now). `lib/project-tree.test.mjs` was taken over with T4.1 (`tree.test.mjs`). Moved: `lib/subagent-project-trust.integration.test.mjs` to T7.3.

### T6.1/T6.2

- `app/api/models-config/route.test.mjs`
- `app/api/models-config/test/route.test.mjs`
- `app/api/models/route.test.mjs`
- `lib/default-preferences.test.mjs`
- `lib/deferred-provider-models.integration.test.mjs`
- `lib/deferred-provider-models.test.mjs`
- `lib/enabled-models-runtime.test.mjs`
- `lib/enabled-models.test.mjs`
- `lib/llama-cpp.integration.test.mjs`
- `lib/model-catalog-refresh.integration.test.mjs`
- `lib/model-catalog-refresh.test.mjs`
- `lib/model-catalog.test.mjs`
- `lib/model-discovery.test.mjs`
- `lib/model-mid-run.integration.test.mjs`
- `lib/model-provider-check.test.mjs`
- `lib/model-runtime.integration.test.mjs`
- `lib/model-scope.test.mjs`
- `lib/models-cache.test.mjs`
- `lib/models-config-store.test.mjs`
- `lib/provider-credential-store.test.mjs`
- `lib/provider-listing-runtime.integration.test.mjs`
- `lib/provider-usage.test.mjs`
- `lib/subagent-model.test.mjs`

### T6.2

- `app/api/web-auth/route.test.mjs`
- `lib/auth-throttle.test.mjs`
- `lib/web-auth-proxy.test.mjs`
- `lib/web-auth.test.mjs`

### T6.3

- `app/api/skills/content/route.test.mjs`
- `app/api/skills/route.test.mjs`
- `lib/skill-frontmatter.test.mjs`
- `lib/skill-lock.test.mjs`
- `lib/skill-updates.test.mjs`
- `lib/skills-service.integration.test.mjs`
- `lib/subagent-skills.integration.test.mjs`
- `lib/subagent-skills.test.mjs`

### T6.4

- `app/api/plugins/route.test.mjs`
- `lib/plugin-updates.test.mjs`

### T6.5

- `app/api/mcp/route-add.test.mjs`
- `lib/mcp-config-file.test.mjs` (from T5.1)
- `app/api/mcp/route-write.test.mjs`
- `app/api/mcp/route.test.mjs`
- `app/api/mcp/sign-in/route.test.mjs`
- `app/api/mcp/test/route.test.mjs`
- `lib/mcp-add.test.mjs`
- `lib/mcp-config-key.test.mjs`
- `lib/mcp-config-read.test.mjs`
- `lib/mcp-config-values.test.mjs`
- `lib/mcp-host.integration.test.mjs`
- `lib/mcp-host.test.mjs`
- `lib/mcp-import.integration.test.mjs`
- `lib/mcp-read-only-policy.integration.test.mjs`
- `lib/mcp-read-only-policy.test.mjs`
- `lib/mcp-sign-in.integration.test.mjs`
- `lib/mcp-sign-in.test.mjs`
- `lib/mcp-status.test.mjs`
- `lib/mcp-test.test.mjs`
- `lib/mcp-transport.test.mjs`
- `lib/mcp-undo.test.mjs`
- `lib/subagent-mcp.integration.test.mjs`

### T6.6

- `app/api/http-proxy/route.test.mjs`
- `lib/atomic-file.test.mjs` (from T5.1)
- `lib/global-settings-file.test.mjs` (from T5.1)
- `lib/regular-file.test.mjs` (from T5.1)
- `app/api/notices/route.test.mjs`
- `app/api/subagents/settings/route.test.mjs`
- `app/api/tools/settings/route.test.mjs`
- `lib/chat-only.test.mjs`
- `lib/codemode-settings.test.mjs`
- `lib/codemode-workers.test.mjs`
- `lib/powershell-settings.test.mjs`
- `lib/subagent-codemode-scope.integration.test.mjs`
- `lib/subagent-settings.test.mjs`
- `lib/transcript-notices.test.mjs`

### T7.3

- `app/api/subagents/profiles/route.test.mjs` (from T5.1)
- `lib/subagent-project-trust.integration.test.mjs` (from T5.4)
- `app/api/subagents/runtime-route.test.mjs`
- `lib/side-session.test.mjs`
- `lib/subagent-extension-scope.integration.test.mjs`
- `lib/subagent-extension.integration.test.mjs`
- `lib/subagent-extension.test.mjs`
- `lib/subagent-input.test.mjs`
- `lib/subagent-isolation.test.mjs`
- `lib/subagent-late-tools.integration.test.mjs`
- `lib/subagent-manual-compaction.integration.test.mjs`
- `lib/subagent-package-scope.integration.test.mjs`
- `lib/subagent-parent-completion.integration.test.mjs`
- `lib/subagent-prompt.test.mjs`
- `lib/subagent-queue.test.mjs`
- `lib/subagent-runtime.integration.test.mjs`
- `lib/subagent-runtime.test.mjs`
- `lib/subagent-wait.test.mjs`
- `lib/subagents.test.mjs`

### T9.1–T9.6

- `lib/workflows/agent-profiles.integration.test.mjs`
- `lib/workflows/agent.integration.test.mjs`
- `lib/workflows/agent/plan.test.mjs`
- `lib/workflows/agent/run.test.mjs`
- `lib/workflows/backup.test.mjs`
- `lib/workflows/builder.integration.test.mjs`
- `lib/workflows/builder/builder.test.mjs`
- `lib/workflows/client/editor.test.mjs`
- `lib/workflows/client/safari.test.mjs`
- `lib/workflows/engine/flow.test.mjs`
- `lib/workflows/engine/hardening.test.mjs`
- `lib/workflows/engine/runner.test.mjs`
- `lib/workflows/evaluations.test.mjs`
- `lib/workflows/expressions/sandbox.test.mjs`
- `lib/workflows/hosted/hosted.test.mjs`
- `lib/workflows/http/http.test.mjs`
- `lib/workflows/import/n8n.test.mjs`
- `lib/workflows/nodes/code-actions.test.mjs`
- `lib/workflows/nodes/data.test.mjs`
- `lib/workflows/plugins/bundled.integration.test.mjs`
- `lib/workflows/plugins/loader.test.mjs`
- `lib/workflows/proxy.test.mjs`
- `lib/workflows/store.test.mjs`
- `lib/workflows/triggers/cli-sessions.test.mjs`
- `lib/workflows/triggers/triggers.test.mjs`
