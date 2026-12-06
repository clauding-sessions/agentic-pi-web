# Remote protocol

The messages between a Pi2Web orchestrator and `pi2web-runner` (PLAN §7),
version **1.6**. Code and tests: `packages/remote-protocol` (only `zod`).
Security reasoning: `threat-model-remote.md`. Certificates, the listeners
and the runner's identity: `packages/remote-tls` (T12.2); the runner itself:
`packages/runner`, command `pi2web-runner` (T12.3; see "The runner" below).

Transport (Q1, decided 2026-12-04): plain TLS 1.3 with mTLS and the framing
below, no WebSocket. Maintenance orders (Q2: only with the device's "remote
maintenance" switch, off by default) came with T12.7 as version 1.4: see
"Maintenance" below. WireGuard keys (Q3: made on the remote PC) need no
message: see "WireGuard" below.

| Version | Adds |
| --- | --- |
| 1.0 (T12.1) | handshake, control, session and transfer channels |
| 1.1 (T12.2) | `device.key`, `device.certificate`, `listener.pins` |
| 1.2 (T12.4) | the UI's reads (`sessions.list`, `session.read`, `files.*`, `git.*`), `rights` in the status |
| 1.3 (T12.6) | the `model` channel, `models` in `session.start`, refusal reason `not_allowed` |
| 1.4 (T12.7) | `maintenance.pi`, `maintenance.run`, `install` in the status; the transfer channel from the orchestrator |
| 1.5 (T14.11) | methods on a running session, answered by its pi (`session.title`, `session.tools.*`, `session.sandbox.*`, `session.copy`, `session.action.*`), the PC's own models (`models.list`), `sessions.search` |
| 1.6 (T14.13) | changes in the allowed folders (`files.mkdir`, `files.move`, `files.delete`, `files.uploadCheck`, `files.upload`), the `@` index (`files.index`), Git worktrees (`worktree.*`); error code `conflict` |

## Connections and framing

One TLS connection per channel, each with its own mTLS handshake:

| Channel | How many | Carries | Frame limit |
| --- | --- | --- | --- |
| `control` | one per device | requests, responses, the runner's status | 1 MiB |
| `session` | one per open session | pi's RPC records, unchanged | 64 MiB |
| `transfer` | one per file upload or download | chunks of ≤ 1 MiB (base64) | 2 MiB |
| `model` | one per model request, opened by the runner | the request, then the response's events | 64 MiB |

A frame is a 4-byte big-endian length and that many bytes of UTF-8 JSON
(`frame.ts`). Before the welcome the limit is 16 KiB. The decoder refuses a
length over the limit from the header, before it buffers the body; an empty
frame, invalid UTF-8, invalid JSON or a frame the schema refuses closes the
connection (`bye` with `protocol_error` where possible). Nothing is skipped.

Every object is strict: an unknown field or type is refused. The one
exception is the record inside a session frame (`rpc.frame`), which passes
pi's fields through as pi wrote them; only its `type` is checked.

## Handshake

```
orchestrator → { type: "hello", role: "orchestrator", protocol: { major, minor }, software }
runner       → { type: "hello", role: "runner", protocol, software, pi, channel }
orchestrator → { type: "welcome", kind, minor, received? } | { type: "refuse", reason, message, update? }
```

- The orchestrator speaks first, after it has checked the device
  certificate against its device list: in TLS 1.3 the runner's handshake ends
  before that check.
- `channel`: `{ kind: "control" }`, `{ kind: "session", sessionId, received }`,
  `{ kind: "transfer", transferId }` or (1.3) `{ kind: "model", callId }`.
- **Version:** each side reads the peer's `protocol` before the rest of the
  hello. Another major version is refused with `reason: "version"`, the side
  to update in `update`, and a message such as
  `Protocol 2.0 of the orchestrator does not match 1.0 of this runner: update the runner.`
  The runner sends that refusal instead of its hello; the orchestrator
  instead of its welcome. There is no fallback.
- **Minor versions** only add. The welcome's `minor` is the lower of both;
  neither side sends a message, field or method the negotiated minor lacks.
- Other refusals: `busy` (the channel is already open, or too many),
  `unknown_session`, `unknown_transfer`, `protocol_error`, `not_allowed`
  (1.3: a model channel of a device that uses its own logins).

## Messages on every channel

| Message | Meaning |
| --- | --- |
| `ping { nonce }`, `pong { nonce }` | Heartbeat: ping after 15 s without sending; close after 45 s without receiving |
| `ack { seq }` | Cumulative: everything up to `seq` arrived (session and transfer channels). After 64 frames or 500 ms |
| `bye { reason, message? }` | Last frame before closing on purpose: `shutdown`, `pause`, `unpair` (runner), `revoked`, `replaced` (orchestrator), `protocol_error`, `timeout`, `limit` |

## Control channel

Orchestrator → runner: `request { id, method, params }`. Runner →
orchestrator: `response { id, ok: true, result }` or
`response { id, ok: false, error: { code, message } }`, and
`status { status }` after the welcome and on every change.

Requests are not numbered. The runner keeps the answers to recent request
ids and answers a repeated id with the same answer, so a request resent after
a reconnect does not run twice. What the orchestrator needs after a reconnect
comes as a full status.

| Method | Params | Result |
| --- | --- | --- |
| `status.get` | `{}` | the status: software, pi, platform, allowed folders, sessions (id, cwd, state, last `seq` sent); from 1.2 also `rights` (sandbox, approvals, maintenance) |
| `session.start` | `cwd`, `sessionId?` (resume), `provider?`, `modelId?`, `thinkingLevel?`, `toolNames?` | `{ sessionId }` |
| `session.stop` | `sessionId` | `{}` |
| `device.key` (1.1) | `{}` | `{ publicKey, proof }`: a new device key, signed over this connection's TLS exporter value |
| `device.certificate` (1.1) | `{ certificate }` | `{}`: the runner installs it if it is for the new key and names this device |
| `listener.pins` (1.1) | `{ pins }` (1–2) | `{}`: the listener keys to accept; refused unless the key of this connection stays in the list |
| `sessions.list` (1.2) | `{}` | `{ sessions, truncated }`: at most 500, newest first, only those whose folder is in an allowed one |
| `session.read` (1.2) | `{ sessionId, offset }` | `{ data, size, eof }`: the session file from `offset`, at most 512 KiB, base64 |
| `files.list` (1.2) | `{ path, hidden }` | `{ entries, truncated }`: at most 5 000; a folder link leading out of the allowed folders is left out |
| `files.text` (1.2) | `{ path, offset }` | `{ content, nextOffset, truncated, binary, size, mtime }`: a text chunk as the local file viewer reads it |
| `files.bytes` (1.2) | `{ path, offset }` | `{ data, size, mtime, eof }`: at most 512 KiB, base64 |
| `git.status` (1.2) | `{ cwd }` | the local Git status's shape; files outside the allowed folders and a repository root above them are left out |
| `git.diff` (1.2) | `{ cwd, path }` | `{ supported, status?, patch? }`; the patch cut at 512 KiB |
| `maintenance.pi` (1.4) | `{ command: list\|install\|update\|remove, source? }` | `{ exitCode, output, truncated }`: pi's own package command on the PC |
| `maintenance.run` (1.4) | `{ script: update-runner\|update-pi, version, sha256, size, transferId }` | `{ exitCode, output, truncated, restart }`: the script, fetched over the transfer channel, run on the PC |
| `session.title` (1.5) | `{ sessionId, message }` (at most 8 000 characters) | `{ title }` (or `null`): the running session's own model names it from its first message, through pi's model registry on the PC; no tools, no session entry |
| `session.tools.get` (1.5) | `{ sessionId }` | `{ tools }`: pi's tools of the session (name, description up to 2 000 characters, active), at most 500 |
| `session.tools.set` (1.5) | `{ sessionId, toolNames? }` | `{}`: pins the session's tools (`[]`: none), or clears the pin; recorded in the session and the runner's audit log |
| `session.sandbox.get` (1.5) | `{ sessionId }` | `{ enabled, network, state, reason? }`; the session's own folders stay on the PC |
| `session.copy` (1.5) | `{ sessionId, position: at\|before, entryId }` | `{ sessionId, text? }`: fork (before a message of the user) or clone (at an entry, null: the leaf) by pi's SessionManager on the PC; the copy is a new session beside the original; audit log |
| `session.action.prepare` (1.5) | `{ sessionId, action: { action: navigate_tree, targetId, summarize? } }` | `{ token }`: the bridge's command runs it when the orchestrator sends the prompt `/pi2web-bridge <token>` on the session channel (PLAN E31) |
| `session.action.outcome` (1.5) | `{ sessionId, token }` | `{ status: done, result } \| { status: failed, message } \| { status: unknown }` |
| `sessions.search` (1.5) | `{ query }` (1–200 characters) | `{ results, truncated }`: at most 30 hits in the sessions of the allowed folders, each with its session id, entry, block and 400 characters of text on each side |
| `models.list` (1.5) | `{}` | `{ offer, settings }`: the PC's available models (its own logins) in the offer's shape, and from pi's global settings there `enabledModels`, the default model and reasoning levels; a short pi with `--no-session`, kept 30 s |
| `session.sandbox.set` (1.5) | `{ sessionId, enabled, network }` | the same status; refused when the PC requires the sandbox and it would go off; recorded in the audit log |
| `files.mkdir` (1.6) | `{ parent, name }` | `{ path }`: a new folder; audit log |
| `files.move` (1.6) | `{ path, destination, name }` | `{ path }`: moved into `destination` under `name` (a rename keeps the folder); never replaces (`conflict`); audit log |
| `files.delete` (1.6) | `{ path }` | `{}`: a file, or a folder with everything in it; no allowed folder itself; audit log |
| `files.uploadCheck` (1.6) | `{ folder, paths }` (at most 200) | `{ conflicts, nonReplaceable }`: which upload paths exist, and which of them are folders or links |
| `files.upload` (1.6) | `{ folder, path, uploadId, offset, data, last, replace }` | `{}`: one chunk (at most 512 KiB, base64) in order from 0 into a staging folder beside the place; with `last` the file appears, new or (`replace`) over a regular file; 100 MB a file, 16 open, dropped after 2 minutes without a chunk; audit log |
| `files.index` (1.6) | `{ cwd }` | `{ files, truncated }`: relative paths (Git's list in a work tree, else a walk), protected folders left out, at most 600 KiB of paths |
| `worktree.list` (1.6) | `{ cwd }` | `{ isGit, mainPath, currentPath, worktrees }`: only worktrees in the allowed folders |
| `worktree.add` (1.6) | `{ cwd, branch }` | `{ path, branch }`: at `<repo>-worktrees/<branch>`, only when that lies in an allowed folder (`not_allowed` otherwise); audit log |
| `worktree.remove` (1.6) | `{ cwd, path, force }` | `{}`: a linked worktree in the allowed folders; with changes only with `force` (`conflict`); audit log |

Renewing a device certificate: `device.key`, then `device.certificate` with
what the CA signed. The old certificate stays valid until it expires. A
change of the listener key: `listener.pins` with both keys, the switch on the
orchestrator, then `listener.pins` with the new key alone.

A method the runner does not know is answered with `unsupported_method`, not
a protocol error, so a minor version can add methods (models and maintenance
follow in T12.6–T12.7). Error codes:
`unsupported_method`, `invalid_params`, `not_allowed`, `not_found`, `busy`,
`failed`, and from 1.6 `conflict` (an entry in the way, a worktree with
changes; sent only for 1.6 methods). Paths are absolute remote paths, display data on the orchestrator,
never joined with a local path; the runner checks them against its allowed
folders.

The 1.2 reads go through the runner's file layer with `readOutsideRoots:
false` (`packages/files`): every path, links resolved, must lie in an allowed
folder; a refusal is `not_allowed` or `not_found` with a fixed text, never a
path. They only read. A runner before 1.2 answers `unsupported_method`, and
the orchestrator shows its sessions only once it ran them.

The 1.6 changes (T12.4/3, PLAN E69) take the same file layer and the local
file tree's checks (`createDirectory`, `moveEntry`, `deleteEntry`, the upload
path rules), and never a path in a protected folder (`protected.ts`), even
inside an allowed one or through a link. Each change goes into the runner's
audit log with its path. They run as the runner's user, like a session there:
whoever is logged in to the orchestrator changes the PC's allowed folders.

## The orchestrator's side (T12.4)

A remote session is a session of the orchestrator like a local one: the
process manager holds it with an RPC client whose transport is the session
channel (`modules/remote/src/services/transport.ts`), so the event stream, dialogs,
running flags and notifications are the local ones. Names, so the browser
treats them as ids and absolute paths:

- session id `remote.<deviceId>.<sessionId>` (at most 128 characters);
- folder `/@remote/<deviceId>/<path on the PC>`.

The server never joins such a path with a local one: the remote module answers
the file tree, file viewer, folder picker and Git for these paths before the
local modules (`workspace-routes.ts`; the changes: `workspace-write-routes.ts`)
and hands every other path on. A remote PC's files are changed through the
local routes' requests and answers: an upload is checked in batches of 200
and sent file by file in 512 KiB chunks; the `@` index is kept 10 s and
searched here; the DOCX preview is made here from the PC's bytes (10 MB).
Not offered: live refresh of a remote file, the HTML preview, approving a
link out of the allowed folders. A worktree at `<repo>-worktrees/<branch>`
groups under its repository in the session list and the picker
(`remoteProjectRoot`), read from the path alone.

The transport prefixes the ids of its own commands (`o<random>-…`) and
ignores responses without its prefix, so a run taken over after an
orchestrator restart never answers a request of this client with an older
client's response. A dialog's answer keeps pi's id. A run the runner still
has and the orchestrator does not know is taken over as soon as its channel
comes back; a run started here is not taken over twice.

When the PC is out of reach, the session stays open and pi works on there
(PLAN §7.9); `/api/agent/running` lists it in `remoteDisconnectedSessionIds`
and the sidebar marks it. Stopping the orchestrator leaves remote runs alone.

## Delegation (T12.5)

A task for a remote PC is a new remote session like any other
(`modules/remote/src/services/delegation.ts`): opened through the process manager in
one of the PC's allowed folders, named after the task, sent the task as its
first prompt, and followed to pi's `agent_settled`. The assistant messages
of the run make the answer, by the same rule as a subagent's
(`@pi2web/shared/run-outcome`). The session shows in the sidebar under the
PC, so its dialogs and approvals are answered there; it stays on the PC
afterwards.

- **Who delegates:** the tool `remote_task` (bridge, `remote.tools`,
  `remote.call`, `remote.cancel`) for this machine's own sessions while
  orchestrator mode is on and a PC is paired; never for a subagent, side
  chat, workflow agent or builder, a remote session or the control process.
  The workflow node "Remote agent" (`pi.remoteAgent`) runs one task per item.
- **Where:** the PC by name (case ignored) or device id; a folder of its
  allowed folders or one inside them, optional when it has one. A PC that is
  not connected gets no new task (the runner takes new work only while
  connected, PLAN §7.9).
- **Waiting:** the workflow node has no deadline; `remote_task` waits up to
  `wait_timeout` seconds (default 1800), or not at all with
  `run_in_background`. During a disconnect the run goes on on the PC; the
  session's stream hands its records over after the reconnect, and the
  answer follows. A run that outlives its call reports to the delegating
  session as a custom message (`pi2web:remote-task-notification`, through
  the bridge's `subagent.report`), which restarts that session's pi if it
  stopped. The open runs are kept in `delegations.json` beside the device
  list until their result was answered or reported; after an orchestrator
  restart they are followed again once their PC is back (a run still going is
  taken over, one that ended is read with `get_messages`) and report the
  same way.
- **Stopping:** Stop in the delegating session while its call still waits
  (or stopping the workflow execution) sends pi's `abort` on the session's
  stream; a run that outlived its call is stopped in its own session. A reachable PC gets
  10 s to end the run, then the call is answered; a PC out of reach gets the
  stop after its reconnect, and the call is answered at once.
- **Audit:** `task.delegated` and `task.ended` with the session ids, never
  the task's text.

## The orchestrator's models (T12.6)

Per device, Settings › Remote chooses whose LLM credentials its sessions
use: its **own logins** (from the start) or **this orchestrator's models**.
The orchestrator's keys never leave it (PLAN §7.6).

- **Offer.** In the orchestrator mode, `session.start` carries `models`
  (only on a 1.3 connection; an older runner gets a 409 asking to update it):
  the orchestrator's available models (providers with a working login),
  grouped by provider, with what pi needs to list and size them: id, name,
  reasoning and its level map, inputs, prices, context window, output limit.
  Never a key, header, base URL or api. At most 100 providers and 1000
  models. A new session starts with the orchestrator's default model if it is
  offered, else the first.
- **On the PC** the bridge registers each offered provider under its own id
  with a stream function of its own (api `pi2web-orchestrator`, a placeholder
  key), so the model ids read the same as on the orchestrator. A resumed
  session's model, which pi could not restore before the providers existed,
  is restored after they are registered.
- **A request** goes from pi through the bridge to the runner (the
  transcript in pieces of 512 Ki characters, at most 64 Mi), which opens a
  `model` channel and sends one `call`:

  ```
  runner       → { type: "call", provider, modelId, options, context: { messages } }
  runner       → { type: "cancel" }                     (Stop)
  orchestrator → { type: "event", event }               (pi-ai's stream events without `partial`)
  orchestrator → { type: "refused", message }           (no such model, no working login, own logins)
  ```

  `options` are provider-neutral only: `temperature`, `maxTokens`,
  `reasoning`, `cacheRetention`, `sessionId`, `thinkingBudgets`,
  `toolChoice`; a key, header, URL or environment is refused by the schema.
  The last event is `done` or `error` with the final message; the bridge on
  the PC rebuilds pi's partial message from the events.
- **On the orchestrator** the request runs in the control process's pi
  (bridge `model.context`, `model.stream`, `model.abort`, events
  `model.event`): pi resolves the credential there. The model must be in the
  current offer. The final message's usage is recorded for the device per
  month (`model-usage.json`); Settings › Remote shows this month's cost.
- **Budget:** optional, per device and calendar month (UTC), in the price
  unit of pi's model list. Once the month's cost has reached it, a new
  `model` channel is refused with `not_allowed` and a message naming the
  budget; a call already running finishes. Calls that run at once can go
  past it by what they cost.
- **Limits:** 8 calls per device at once (more wait on the runner); the call
  must arrive within 10 s of the welcome.
- **Connection loss:** a call is not resumed. The PC's pi gets an error
  starting with "Connection lost", which it retries like a provider's
  network error. Without a connection a call waits for the next one.

## WireGuard (T12.6)

For PCs outside the LAN (PLAN §7.5). Pi2Web makes keys and wg-quick files;
the system's WireGuard builds the tunnel (`wg-quick up`), so nothing runs as
root. No protocol message is involved.

1. Settings › Remote › WireGuard: tunnel network (private IPv4, /16 to /29,
   default `10.77.0.0/24`), UDP port, and the endpoint the PCs reach. The
   orchestrator's X25519 key is made on first use and stays in
   `wireguard.json` (0600); the page shows its public key and offers this
   machine's file `p2w0.conf` (with that private key) as a download. The
   orchestrator's tunnel address is the network's first host.
2. On the PC, `pi2web-runner wireguard key` makes the PC's key (in the
   runner's folder, 0600) and prints its public key.
3. That public key becomes a peer in Settings › Remote with the next free
   address. Its setup line `p2w-wg:…` (base64url JSON: the orchestrator's
   public key, endpoint, the PC's and the orchestrator's tunnel addresses,
   the remote port) holds no secret.
4. `pi2web-runner wireguard setup <line>` writes the PC's `p2w0.conf` with
   its own private key (keepalive 25 s), and, if the runner is paired, puts
   the orchestrator's tunnel address first among the addresses it tries.
   Unpaired, the PC pairs over the tunnel; the address that answered the
   pairing is tried first from then on, the LAN one after it (T12.8).
5. The orchestrator's `p2w0.conf` names every peer. While its tunnel runs, a
   peer added or removed takes effect once the file is downloaded again and
   applied (`wg syncconf p2w0 <(wg-quick strip ./p2w0.conf)`, shown in
   Settings › Remote).

Every value written into a wg-quick file is checked to its exact shape
first, so none can add a line or section (`PostUp`). The remote and pairing
listeners bind the tunnel address too, on the same ports; while the tunnel
is down it is tried again every 30 s, and turning WireGuard on or off binds
or releases only that address. A peer is tied to the device that connects
from its address.

Router setup and Tailscale/Headscale instead: `remote-tunnel.md`.

## Session channel

| Direction | Message | Numbered |
| --- | --- | --- |
| both | `rpc { seq, frame }`: a pi command (to the runner) or record (to the orchestrator) | yes |
| runner → orchestrator | `dropped { seq, bytes }`: pi wrote a record over 64 MiB; it was not forwarded | yes |
| runner → orchestrator | `exit { seq, code, signal }`: pi ended; the last numbered frame | yes |
| runner → orchestrator | `resync { next }`: frames before `next` cannot be resent | no |

Each direction is a numbered stream (1, 2, 3, …) that lives as long as the
session, not the connection (`sequence.ts`):

- The sender keeps what it sent (`Outbox`, up to 64 MiB in memory) until it
  is acknowledged. A run does not outlive its runner (stopping the runner
  stops its pi), so there is no buffer on disk.
- After a reconnect the hello's and welcome's `received` say what each side
  has; each resends the rest. The receiver (`Inbox`) drops a frame it already
  has and treats a gap as a protocol error.
- When the sender no longer has a frame the receiver missed, it sends
  `resync { next }` first; the orchestrator then reloads the transcript from
  the session file (PLAN §7.9).

A session channel carries one **run**: one pi process of the session. When
pi exits, the runner sends `exit` as the last numbered frame and forgets the
run once the orchestrator has acknowledged it; the orchestrator drops its
stream when it receives `exit`. Resuming the session (`session.start` with its
id) starts a new run with a new stream from 1; until the old run's `exit` is
acknowledged, the runner answers `busy`. A session channel for a run the
orchestrator does not know (it restarted) continues from what the runner
says it has received.

## The runner

`pi2web-runner` (`packages/runner`) runs on the remote PC, as a user service
(templates for systemd and launchd: `pi2web-runner service systemd|launchd`).
Everything that grants rights is set there, never by the orchestrator:

- **Folders.** `session.start` only in the folders named at pairing (or
  later with `pi2web-runner folders add`), compared as real paths, so a link
  out of a folder does not count as inside it. A resumed session must have
  been in the same folder.
- **Sandbox and tool approval** are on unless turned off when pairing
  (`--no-sandbox`, `--no-approvals`) or later on the PC (`pi2web-runner
  sandbox off`, `approvals off`; the sandbox from a session's next start,
  approvals at once). The sandbox grants each session its project and what
  `pi2web-runner sandbox folders` lists (`runner.json` › `sandboxFolders`),
  and asks before tools outside it unless `sandbox outside-tools allow`; the
  runner answers the bridge's `sandbox.folders` from its settings and, after a
  local change, has every running sandbox set up again. With the sandbox on, the runner starts pi
  with `P2W_BRIDGE_SANDBOX=required`: the bridge turns the sandbox on for
  every session, and a request to turn it off fails. With approval on, the
  runner's own `tool-permissions.json` decides (same rules as the server's,
  `packages/permissions`); an asked call is pi's select dialog and goes to the
  orchestrator like any dialog. It waits, also while the connection is down.
- **Commands.** The runner passes pi's session commands unchanged and refuses
  the rest with a pi-style failed response: unknown commands,
  `switch_session`, `export_html`, `new_session` with `parentSession`
  (paths pi would open or write outside the session), and ids starting with
  `p2w-runner-` (the runner's own).
- **Audit.** Starts, stops, refusals, the type of each acting command and
  each tool decision (tool and action, never the command or a prompt) go to
  the runner's audit log.
- **Connection loss** (PLAN §7.9): pi works on; its records wait in the
  stream; the runner reconnects with a backoff (1 s, doubling, capped at a
  minute, with jitter) and resends what was not acknowledged. Requests the
  orchestrator sent wait on its side and go again with the same id.
- **Certificate renewal**: when a control connection shows a device
  certificate past two thirds of its life, the orchestrator calls
  `device.key` and `device.certificate` on that connection. If the connection
  drops first, the renewal ends with it and the next connection starts over.

From 1.4 the orchestrator sends maintenance scripts this way. Its side offers the
bytes under a random `transferId` for 5 minutes, only to the device the order
went to. The runner opens the channel with `hello { kind: "transfer",
transferId }`, receives the chunks (1 MiB) and acknowledges `end`.
- **Local control** (`status`, `pause`, `resume`, `unpair`) goes over a Unix
  socket in the runner's folder (`0700`, socket `0600`); the runner opens no
  TCP port. `pause` disconnects until `resume`; running sessions go on.
- Its folder: `P2W_RUNNER_DIR`, else `$XDG_CONFIG_HOME/pi2web-runner`
  (Linux) or `~/Library/Application Support/pi2web-runner` (macOS).

## Maintenance (T12.7)

Everything runs only while the PC's switch "remote maintenance" is on
(`pi2web-runner maintenance on`, PLAN §7.8). It is off from the pairing on
and can be set only on the PC. `maintenance.pi` with `list` is always allowed. Any other
order is refused with `not_allowed` and the fixed text `MAINTENANCE_OFF`, which names the
command for the PC. The runner logs each order and each refusal to its audit log.

- **pi's packages.** `maintenance.pi` runs pi's own `pi list`, `install`,
  `update` or `remove` (with `--no-approve`) and returns the merged output
  (last 64 KiB, ANSI removed). One order at a time, 10 minutes at most. A
  source is `npm:`, `git:`, `https://`, `ssh://`, `git@` or an absolute path:
  never a relative one (pi would resolve it in the runner's folder) and never
  one that starts with `-`.
- **Scripts.** `maintenance.run` names a script, the version it installs and
  its SHA-256 and size. The runner opens the transfer channel with
  `transferId`, receives the file (32 MiB at most), and keeps it only if
  size and hash match the order and the file names that version
  (`VERSION='…'` or `PI_VERSION='…'`). Otherwise it answers `invalid_params`
  and runs nothing. It refuses `update-runner` with `not_allowed` when it is
  not an installed copy (`install-runner.sh`) or has no service to start it
  again, and refuses both scripts with `busy` while a session runs.
- **Runner update.** `update-runner.sh --from-runner` unpacks and checks the new
  version next to the old one and stages it (`next`). The answer says
  `restart: true`; the runner then ends with exit code 75, and its service
  starts it again. The launcher starts the staged version on trial. Once that version
  reaches an orchestrator (or, unpaired, starts at all), it becomes `current`.
  If it stops before that, or does not confirm within 2 minutes, the launcher
  goes back to the old version, and the status reports `install.failedUpdate`.
- **Status.** From 1.4 the status has `install { installed, service,
  failedUpdate }`.

The scripts (`install-runner.sh`, `update-runner.sh`, `update-pi.sh`) are
plain `sh` with a fixed version and SHA-256. They can be downloaded from
Settings › Remote (`GET /api/remote/scripts/:name`, header `X-Content-SHA256`)
and run by hand on the PC. `printf '%s\n' '<invitation>' | sh install-runner.sh --folder <path>`
installs and pairs in one step; the invitation comes on stdin, so the process
list never shows it. The runner scripts carry the runner
(its packages and `zod`) as a deterministic tar.gz inside the script.
`update-pi.sh` fetches pi's npm package, checks its SHA-256 and installs it
with `npm install -g --ignore-scripts`.

## Transfer channel

The same messages both ways: the sender sends `chunk { seq, data }` and
finally `end { seq, size, sha256 }`; the receiver acknowledges and checks
size and hash before it keeps the file. `abort { message }` from either
side discards it. A transfer is not resumed: after a disconnect it starts
over.

## Pairing

A separate listener, open only while an invitation is (threat model §5.3).
It asks for no client certificate; the main listener never accepts a
connection without one. Frames as above, limit 16 KiB.

The invitation is one line, `p2w-invite:` and base64url JSON:
`{ v: 1, addresses: [{ host, port }], pin, code, expiresAt }` (the pairing
listener's addresses, the SHA-256 pin of the listener's key, a 128-bit
one-time code, at most 10 minutes). The runner checks the listener's key
against `pin` before it sends anything.

```
runner       → { type: "pair", protocol, software, code, name, publicKey, proof }
orchestrator → { type: "pending" }
orchestrator → { type: "paired", deviceId, certificate, addresses } | { type: "refuse", reason, message, update? }
```

- `publicKey`: the new device key (Ed25519 SubjectPublicKeyInfo, base64url);
  `proof`: its signature over the TLS exporter value of this connection
  (label `EXPORTER-pi2web-remote`, 32 bytes). No CSR.
- After `pending` both sides show an eight-digit verification code derived
  from the listener key, the device key and the exporter value. The admin
  confirms it in Settings › Remote; only then does the CA sign.
- `addresses`: where the main listener answers. `certificate`: the device
  certificate (30 days, EKU clientAuth), CN = `deviceId`.
- Refusals: `version`, `code` (no open invitation has this code, or it was
  used), `expired`, `rejected`, `protocol_error` (also a proof that does not
  hold; the invitation is then spent).
