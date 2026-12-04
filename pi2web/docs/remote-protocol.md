# Remote protocol

The messages between a Pi2Web orchestrator and `pi2web-runner` (PLAN §7),
version **1.1**. Code and tests: `packages/remote-protocol` (only `zod`).
Security reasoning: `threat-model-remote.md`. Certificates, the listeners
and the runner's identity: `packages/remote-tls` (T12.2); the runner itself
follows in T12.3.

Transport (Q1, decided 2026-12-04): plain TLS 1.3 with mTLS and the framing
below, no WebSocket. Maintenance orders (Q2: only with the device's "remote
maintenance" switch, off by default) and WireGuard keys (Q3: made on the
remote PC) have no messages yet; they come with T12.6/T12.7 as a minor
version.

| Version | Adds |
| --- | --- |
| 1.0 (T12.1) | handshake, control, session and transfer channels |
| 1.1 (T12.2) | `device.key`, `device.certificate`, `listener.pins` |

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
| `status.get` | `{}` | the status: software, pi, platform, allowed folders, sessions (id, cwd, state, last `seq` sent) |
| `session.start` | `cwd`, `sessionId?` (resume), `provider?`, `modelId?`, `thinkingLevel?`, `toolNames?` | `{ sessionId }` |
| `session.stop` | `sessionId` | `{}` |
| `device.key` (1.1) | `{}` | `{ publicKey, proof }`: a new device key, signed over this connection's TLS exporter value |
| `device.certificate` (1.1) | `{ certificate }` | `{}`: the runner installs it if it is for the new key and names this device |
| `listener.pins` (1.1) | `{ pins }` (1–2) | `{}`: the listener keys to accept; refused unless the key of this connection stays in the list |

Renewing a device certificate: `device.key`, then `device.certificate` with
what the CA signed. The old certificate stays valid until it expires. A
change of the listener key: `listener.pins` with both keys, the switch on the
orchestrator, then `listener.pins` with the new key alone.

A method the runner does not know is answered with `unsupported_method`, not
a protocol error, so a minor version can add methods (files, Git, session
lists, models, maintenance follow in T12.3–T12.7). Error codes:
`unsupported_method`, `invalid_params`, `not_allowed`, `not_found`, `busy`,
`failed`. Paths are absolute remote paths, display data on the orchestrator,
never joined with a local path; the runner checks them against its allowed
folders.

## Session channel

| Direction | Message | Numbered |
| --- | --- | --- |
| both | `rpc { seq, frame }`: a pi command (to the runner) or record (to the orchestrator) | yes |
| runner → orchestrator | `dropped { seq, bytes }`: pi wrote a record over 64 MiB; it was not forwarded | yes |
| runner → orchestrator | `exit { seq, code, signal }`: pi ended; the last numbered frame | yes |
| runner → orchestrator | `resync { next }`: frames before `next` cannot be resent | no |

Each direction is a numbered stream (1, 2, 3, …) that lives as long as the
session, not the connection (`sequence.ts`):

- The sender keeps what it sent (`Outbox`, up to 64 MiB in memory; the runner
  also on disk, T12.3) until it is acknowledged.
- After a reconnect the hello's and welcome's `received` say what each side
  has; each resends the rest. The receiver (`Inbox`) drops a frame it already
  has and treats a gap as a protocol error.
- When the sender no longer has a frame the receiver missed, it sends
  `resync { next }` first; the orchestrator then reloads the transcript from
  the session file (PLAN §7.9).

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
