# Chat over RPC: what the UI expects and what pi sends

Task T3.1 starts with this check: do the events of `pi --mode rpc` match what
`packages/web/hooks/useAgentSession.ts` reads? They do for pi's own session
events. They do not for the events Pi Web's server made up around them: its
in-process wrapper (`lib/rpc-manager.ts`, `lib/agent-event-stream.ts`,
`lib/agent-event-wire.ts` in the old code) sent a dozen more. Per the plan, the
gaps close in a server-side adapter in `modules/chat`, not in the UI.

Checked against pi 1.7.0 (`docs/json.md`, `docs/rpc-commands.md`,
`docs/rpc-extension-ui.md`).

## Events

### Passed through as pi sends them

`agent_start`, `agent_end`, `agent_settled`, `message_start` (assistant),
`message_update`, `message_end`, `tool_execution_start|update|end` (top level),
`queue_update`, `compaction_start`, `compaction_end`,
`auto_retry_start|end`, `summarization_retry_scheduled|attempt_start|finished`,
`extension_error`, `extension_ui_request` (dialogs, `notify`, `setStatus`,
`setWidget`, `setTitle`, `set_editor_text`).

`message_update` already comes without the cumulative `partial` message, the
shape the UI expects since Pi Web stripped it too (finding of T0.3).

### Reshaped before sending (Pi Web's `toClientAgentEvent`)

| Event | Change |
| --- | --- |
| `entry_appended` | dropped: the browser reads nothing of it, and an entry can be 1 MiB |
| `bash_execution_update` | dropped; becomes `bash_output` (below) |
| `message_start` of a non-assistant message | only `{ role }`: the browser builds only assistant replies from it |
| nested `tool_execution_*` (`parentToolCallId`) | slimmed to ids and names; updates dropped |
| `tool_execution_update` of codemode | the newest 200 calls of `details.calls`, the rest counted |
| content signatures | removed from tool calls and messages (`message-signatures`) |

### Made by the adapter

| Event | When | Source over RPC |
| --- | --- | --- |
| `connected` `{ sessionId, isStreaming, pendingExtensionUiIds }` | first on every stream | the process manager's `running` flag and open dialogs |
| reply snapshot (`message_start` with the reply so far) | right after `connected` while a reply streams | **the adapter keeps the reply**: `message_start` plus the deltas, the reducer of `lib/streaming-message.ts` on the server, since RPC has no "current message" query |
| `heartbeat` | every 30 s, as data | `AgentEventConnection` reconnects a stream silent for a few of them; the SSE comment ping does not count |
| `prompt_done` `{ aborted?, subagentsActive? }` | the run a prompt started has settled; at once for `disposition: "handled"`; with `aborted` when a parked prompt is recalled | `agent_settled` after a prompt answered `started` |
| `prompt_error` `{ errorMessage }` | pi refused the prompt | the prompt's failed response |
| `user_message_entry` `{ entryId, timestamp }` | a user message was written | pi does not announce the id; the adapter asks `get_fork_messages` after the user `message_end` |
| `bash_output` `{ command, output }` | while a `!` command runs | the tail of the `bash_execution_update` deltas |
| `extension_ui_closed` `{ id }` | a dialog was answered elsewhere, its timeout ran out, or pi closed it alone (Stop ends a dialog opened with the run's abort signal, and pi tells RPC nothing) | the adapter: `respondUi` from any page, the request's `timeout`, or `ProcessManager.dismissUi` (the permission gate's dialogs, T7.4) |
| `session_ended` `{ sessionId }` | the session's pi stopped | the process manager's exit event (today `process_exit`) |
| `startup_error` `{ errorMessage }` | the stream asked for a session whose pi failed to start | `ProcessError` from `open()` |

## Commands the UI sends to `POST /api/agent/:id`

| Command | Over RPC | Task |
| --- | --- | --- |
| `prompt`, `steer`, `follow_up`, `abort`, `clear_queue`, `compact`, `bash`, `abort_bash`, `set_model`, `set_thinking_level`, `set_auto_compaction`, `set_session_name`, `get_state`, `get_session_stats`, `get_last_assistant_text`, `get_commands` | the same command | T3.1–T3.5 |
| `fork`, `clone` | the same command on the session's own pi, which switches to the copy; the process then serves the copy (see "Fork and clone") | T4.3 |
| `extension_ui_response` | `extension_ui_response` | T3.3 |
| `abort_compaction` | withdraws a `/compact` still waiting for the run; otherwise `abort`, which stops a running compaction (pi's `abort()` calls `abortCompaction()`) | T3.2 |
| `get_argument_completions` | **none**, and the bridge cannot help: `pi.getCommands()` does not expose `getArgumentCompletions`. Answered with `null` (no completions) until pi has it ([proposal](proposals/rpc-argument-completions.md)) | T3.2 |
| `reload` | **none**: a new pi on the session's file, which loads extensions, skills and settings afresh; refused during a run, as pi refuses `reload()` | T3.2 |
| `get_tools`, `set_tools` | **none**: the bridge's `tools.get`/`tools.set` (`packages/bridge/src/tools.ts`, `modules/chat/src/services/tools.ts`): the pin is a `pi-web:tool-selection` entry, applied live with `setActiveTools` over the built-ins only; into or out of Chat only, pi starts again on the same file (`--no-tools --no-extensions --no-skills --no-prompt-templates --no-themes --no-mcp`) and the answer says `recreated` | T7.4 |
| `navigate_tree` | **none**: the bridge's command `/pi2web-bridge <token>` sent as a `prompt`, after the action was prepared over the bridge channel; its handler runs `ctx.navigateTree()` (`modules/chat/src/services/tree.ts`, `packages/bridge/src/commands.ts`). Refused while the session works; `get_commands` does not list the command | T7.2 |
| `extension_ui_input` | **none**: input for `ctx.ui.custom()`, which RPC does not support ([proposal](proposals/rpc-custom-ui.md)) | — |

## Consequences for T3.1

1. `modules/chat/src/services/events.ts`: the stream with `connected`, the reply
   snapshot, data heartbeats, `session_ended`, `startup_error`, and the
   reshaping above (ported from `agent-event-wire.ts`, server part).
2. `modules/chat/src/services/session-adapter.ts`: per session process, the reply so
   far, `prompt_done` / `prompt_error`, `user_message_entry`, `bash_output`,
   `extension_ui_closed`. One adapter per process, shared by every stream.
3. `GET /api/agent/running` and `GET /api/sessions/:id/state` from the
   process manager.
4. Opening a session that is not running (`events` for a known id) needs its
   file: a lookup by id under `~/.pi/agent/sessions/`, the first piece of T4.1.
5. The old tests that belong here (`docs/tests-takeover.md`, T3.1) are ported
   with these files.

## As built (T3.1)

- `modules/chat/src/services/events.ts`: the reshaping, `isDroppableEvent`, the heartbeat interval.
- `modules/chat/src/services/reply.ts`: the reply so far, rebuilt from the deltas in pi's block
  shape (`partialJson` while a call's arguments stream). It also names a
  call on its `toolcall_delta`s, which RPC sends without `id` and `toolName`.
- `modules/chat/src/services/session-adapter.ts`: one per process, made by `ProcessManager.onStart`
  before pi has said anything, ended by `onExit`. It keeps the running tool
  calls, ended calls whose result message is still to come, and coalesces
  tool updates (150 ms) for every page at once.
- `prompt_done` needs the answer to `prompt` before the run's events, which
  pi may write in the same chunk: `RpcClient.request(…, { onAnswer })` runs
  synchronously as the answer is read.
- `session_ended` only when pi ended on its own and cleanly (an extension's
  `ctx.shutdown()`: `ExitReason` `"exited"`). Stopped while idle, at the
  process limit, or crashed: the streams close, and the page's reconnect
  starts pi again from the session's file (`@pi2web/session-files`).
- A slow client: `sse()` skips droppable events past 512 KiB waiting and
  closes the stream past 16 MiB, as Pi Web's stream did.

Differences from Pi Web, on purpose:

- A tool's `tool_execution_end` always keeps its displayed result. Pi Web
  sent it only while another call of a parallel batch was still running; over
  RPC the adapter cannot see pi's execution mode, and the result is small
  next to the reply (`content`, `details`, `usage`; never `structuredContent`).
- `user_message_entry` reaches the pages streaming at the user message's
  `message_end`; it comes a round trip later than in Pi Web.

`subagentsActive` (T10.1): the chat route marks `prompt_done` and
`agent_settled` while a subagent run of the session is still going (the
subagents module's runs), so the page holds its chime and notification until
the last report's run ends.

Left to later tasks: transcript notices on a reply's `message_end` (T3.5).

## Ordering (T3.2)

pi's `compact()` stops a running run first, and refuses a prompt while it
compacts. The adapter orders both as pi's TUI does (`modules/chat/src/services/queue.ts`):

- `/compact` during a run waits for the run's `agent_settled`, then goes to
  pi. The UI offers it during a run (B9). "Stop compaction" withdraws it while
  it waits; it never stops the run.
- A prompt pi refuses because it compacts is parked: the page gets
  `{ queued: true }` and sees it as a queue row (`queue_update` is pi's queue
  plus the parked prompts). At `compaction_end` they go out, oldest first; a
  refusal for a compaction that had just ended retries after a second. One pi
  then refuses for another reason stays a row and the page gets
  `prompt_error`.
- Stop and Recall give back pi's queue (`clear_queue` before `abort`, as
  pi's docs advise for Esc) plus the parked prompts with their images.

## Extension UI (T3.3)

The UI already reads pi's RPC fields (`statusKey`, `widgetLines`, …): Pi Web
spoke the same subprotocol in-process. What RPC lacks, the adapter keeps
(`modules/chat/src/services/extension-ui.ts`):

- The latest `setStatus` and `setWidget` per key: replayed to a page that
  connects, and in `GET /api/agent/:id` as `extensionStatuses` and
  `extensionWidgets`, the fields Pi Web's state carried. Extensions often set
  them in `session_start`, before any page streams.
- `notify` requests from before the first page connected, for that page once
  (a session's start notices).
- `setTitle` reaches the page; the app keeps its own window title, as Pi Web
  did.

Starting a session (`ProcessManager`):

- An extension that fails to load ends pi in RPC mode; the page gets pi's own
  `Error:`/`Hint:` lines instead of a generic message.
- A dialog asked in `session_start` cannot be answered: pi 1.7 reads stdin
  only after `session_start` ([bug report](proposals/rpc-session-start-dialogs.md)).
  The start fails at once with a message saying so; a dialog with a `timeout`
  resolves itself in pi and is waited for.
- A request pi did not live to answer (it stopped, was reloaded, crashed) is
  a 503 "The session's pi stopped.", not an internal error.

## Input functions (T3.4)

What the composer sends is mostly pi's own: a steer or a follow-up is a
`prompt` with `streamingBehavior`, which pi queues (`disposition: "queued"`);
`set_auto_compaction` and `set_auto_retry` go to pi unchanged. Around them:

- **# session references** (`session-reference.ts`, moved from the web app's
  `lib/`): before a prompt goes to pi, each `[title](#session:<uuid>)` token
  becomes a `<session-reference>` block with the referenced session's bounded
  transcript, read from its file (`readSessionFile`, no SDK). Prompts reach pi
  in the order they were sent, however long a quote takes to read; a later
  one never overtakes it. The browser keeps only the token format and the tag
  name (`lib/chat-input/session-reference-target.ts`).
- **`!` commands**: pi's `bash`. No prompt starts while one runs ("Cannot send
  a prompt while a shell command is running"); a steer or follow-up still
  joins a running reply, as in pi's TUI. Output reaches the page as
  `bash_output` at most every 150 ms; a command done sooner shows its output
  from the answer. Output pi cut off is in `<tmpdir>/pi-bash-*.log`:
  `GET /api/agent/:id/bash-output` serves it only when the session's own
  `bashExecution` entry names that path, never through a symbolic link.
- **Images**: checked before pi sees them (at most 10, each valid base64 and
  10 MB or less); a refusal keeps the composer's draft (`prompt_rejected`).
- **Queue modes** (`queue-modes.ts`, Settings › General): read from pi's
  global `settings.json`; changed through pi's `set_steering_mode` /
  `set_follow_up_mode`, which apply the mode and save it under pi's own lock,
  sent to the control process and every open session.
- **Auto-retry**: the UI has no switch (Pi Web had none either); it shows pi's
  `auto_retry_start`/`auto_retry_end`. `/auto-compact` is the one switch.
- **`@` files** complete in the composer from `/api/file-index` (T5.1), then
  travel as plain text; pi reads the file when the model asks.

## Models, reasoning, statistics (T3.5)

`set_model`, `set_thinking_level` and `get_session_stats` go to pi unchanged.
Around them:

- **`GET /api/models`** (`models.ts`, `model-scope.ts`): pi's available models
  (`get_available_models`, from an open session of the folder or the control
  process), scoped by `enabledModels` with pi's own resolver (ported, see
  PROVENANCE.md; RPC has no call for the scope), ordered and defaulted as pi
  and Pi Web did, each with pi-ai's reasoning levels. Read from the global
  settings only; a project's `.pi/settings.json`, provider display names and
  pi's model-load error are not reachable over RPC (T6.1 looks again).
- **`POST /api/agent/new`** applies the bar's `provider`/`modelId` and
  `thinkingLevel` before the first command; pi's refusal ("Model not found")
  reaches the composer as a rejected prompt.
- **Live state** (`GET /api/agent/:id`, and the `get_state` command): pi's
  state plus what Pi Web's carried: `contextUsage` (from pi's
  `get_session_stats`), `totalActiveMs` (from the session file,
  `session-timing.ts`), `isPromptRunning`, `isBashRunning`, `queuedMessages`.
  pi's RPC state has no system prompt; the panel that shows it stays empty
  until the bridge (T7.1) can provide it.

## Fork and clone (T4.3)

pi's `fork` and `clone` copy the session into a new one and switch the
process to it, as `/fork` and `/clone` do in its TUI (`fork.ts`):

- **Refused while the session works** (a run, a compaction, a dialog, a `!`
  command): pi's fork tears the running session down first, which aborts the
  run. Pi Web kept a running source's run; that needs two pi processes on one
  file, so Pi2Web asks the user to wait instead.
- **While pi copies**, page commands are refused (`exclusive()`); a dialog's
  answer still passes, because a `session_before_fork` handler may ask one.
- **After**, `get_state` names the copy; `ProcessManager.replaceSession()`
  files the process under the copy's id, and the source's pages are closed so
  they reconnect to a pi of the source's own. The page that asked opens the
  copy, on the same pi. A fork at the first message gives an empty copy that
  pi writes with its first message, which is why the process cannot simply be
  closed and the copy reopened from its file.
- **Answers**: `{ cancelled, newSessionId, text? }`; a clone a
  `session_before_fork` handler cancelled is `{ cancelled: true, byExtension:
  true }`, so the composer says nothing more, as pi's /clone. A clone of a
  session pi has not written yet is `{ cancelled: true }` (Pi Web's check).
- **Clone and the branch shown**: RPC clones the branch pi is on. A page that
  shows another branch (the branch navigator) is refused with 409; moving pi's
  leaf is `navigate_tree` (through the bridge since T7.2). Fork from a
  message works on any branch: pi forks from the entry named.
- **Open:** an extension command can switch sessions itself
  (`ctx.newSession`, `ctx.fork`, `ctx.switchSession`); pi's RPC mode says
  nothing when it does. Following those switches the same way belongs with the
  bridge (T7.1), which can tell the server.

The sidebar's Fork is not this command: `POST /api/sessions/:id/fork` starts
a new pi with `--fork <file> --session-id <new>` (modules/sessions), which
never touches the source's pi.

