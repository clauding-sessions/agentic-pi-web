# Remote protocol

The messages between a Pi2Web orchestrator and `pi2web-runner` (PLAN §7),
version **1.2**. Code and tests: `packages/remote-protocol` (only `zod`).
Security reasoning: `threat-model-remote.md`. Certificates, the listeners
and the runner's identity: `packages/remote-tls` (T12.2); the runner itself:
`packages/runner`, command `pi2web-runner` (T12.3; see "The runner" below).

Transport (Q1, decided 2026-12-04): plain TLS 1.3 with mTLS and the framing
below, no WebSocket. Maintenance orders (Q2: only with the device's "remote
maintenance" switch, off by default) and WireGuard keys (Q3: made on the
remote PC) have no messages yet; they come with T12.6/T12.7 as a minor
version.

| Version | Adds |
| --- | --- |
| 1.0 (T12.1) | handshake, control, session and transfer channels |
| 1.1 (T12.2) | `device.key`, `device.certificate`, `listener.pins` |
| 1.2 (T12.4) | the UI's reads (`sessions.list`, `session.read`, `files.*`, `git.*`), `rights` in the status |

## Connections and framing

One TLS connection per channel, each with its own mTLS handshake:

| Channel | How many | Carries | Frame limit |
| --- | --- | --- | --- |
| `control` | one per device | requests, responses, the runner's status | 1 MiB |
| `session` | one per open session | pi's RPC records, unchanged | 64 MiB |
| `transfer` | one per file upload or download | chunks of ≤ 1 MiB (base64) | 2 MiB |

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
- `channel`: `{ kind: "control" }`, `{ kind: "session", sessionId, received }`
  or `{ kind: "transfer", transferId }`.
- **Version:** each side reads the peer's `protocol` before the rest of the
  hello. Another major version is refused with `reason: "version"`, the side
  to update in `update`, and a message such as
  `Protocol 2.0 of the orchestrator does not match 1.0 of this runner: update the runner.`
  The runner sends that refusal instead of its hello; the orchestrator
  instead of its welcome. There is no fallback.
- **Minor versions** only add. The welcome's `minor` is the lower of both;
  neither side sends a message, field or method the negotiated minor lacks.
- Other refusals: `busy` (the channel is already open), `unknown_session`,
  `unknown_transfer`, `protocol_error`.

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

Renewing a device certificate: `device.key`, then `device.certificate` with
what the CA signed. The old certificate stays valid until it expires. A
change of the listener key: `listener.pins` with both keys, the switch on the
orchestrator, then `listener.pins` with the new key alone.

A method the runner does not know is answered with `unsupported_method`, not
a protocol error, so a minor version can add methods (models and maintenance
follow in T12.6–T12.7). Error codes:
`unsupported_method`, `invalid_params`, `not_allowed`, `not_found`, `busy`,
`failed`. Paths are absolute remote paths, display data on the orchestrator,
never joined with a local path; the runner checks them against its allowed
folders.

The 1.2 reads go through the runner's file layer with `readOutsideRoots:
false` (`packages/files`): every path, links resolved, must lie in an allowed
folder; a refusal is `not_allowed` or `not_found` with a fixed text, never a
path. They only read. A runner before 1.2 answers `unsupported_method`, and
the orchestrator shows its sessions only once it ran them.

## The orchestrator's side (T12.4)

A remote session is a session of the orchestrator like a local one: the
process manager holds it with an RPC client whose transport is the session
channel (`modules/remote/src/transport.ts`), so the event stream, dialogs,
running flags and notifications are the local ones. Names, so the browser
treats them as ids and absolute paths:

- session id `remote.<deviceId>.<sessionId>` (at most 128 characters);
- folder `/@remote/<deviceId>/<path on the PC>`.

The server never joins such a path with a local one: the remote module answers
the file tree, file viewer, folder picker and Git for these paths before the
local modules (`workspace-routes.ts`) and hands every other path on. Remote
files are read only here.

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
(`modules/remote/src/delegation.ts`): opened through the process manager in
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
- **Waiting:** the call has no deadline. During a disconnect the run goes on
  on the PC; the session's stream hands its records over after the
  reconnect, and the answer follows.
- **Stopping:** Stop in the delegating session (or stopping the workflow
  execution) sends pi's `abort` on the session's stream. A reachable PC gets
  10 s to end the run, then the call is answered; a PC out of reach gets the
  stop after its reconnect, and the call is answered at once.
- **Audit:** `task.delegated` and `task.ended` with the session ids, never
  the task's text.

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
  (`--no-sandbox`, `--no-approvals`). With the sandbox on, the runner starts pi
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
- **Local control** (`status`, `pause`, `resume`, `unpair`) goes over a Unix
  socket in the runner's folder (`0700`, socket `0600`); the runner opens no
  TCP port. `pause` disconnects until `resume`; running sessions go on.
- Its folder: `P2W_RUNNER_DIR`, else `$XDG_CONFIG_HOME/pi2web-runner`
  (Linux) or `~/Library/Application Support/pi2web-runner` (macOS).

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
