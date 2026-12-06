# Threat model: remote runners

Draft from T12.0 (2026-12-04). It covers Phase 12: a Pi2Web **orchestrator**
that drives pi on other machines through `pi2web-runner`. The plan's design is
in `docs/rewrite/PLAN.md` §7 (outside `pi2web/`); this file is the part that
ships with the product, and T11.1 reviews it together with the local threat
model (`threat-model.md`). The user answered the checkpoint's questions on
2026-12-04 (§7); pairing, certificates and the listeners are implemented in
T12.2 (`packages/remote-tls`, `modules/remote`). Items still marked
**(proposed)** are open deviations in `docs/rewrite/ABWEICHUNGEN.md`.

## 1. Scope and roles

- **Orchestrator:** a Pi2Web server with "Orchestrator mode" switched on. Its
  admin UI stays on `127.0.0.1:30141` (or behind its own token login). A
  separate **remote listener** accepts runners.
- **Runner:** `pi2web-runner`, a service of a normal user on a Linux or macOS
  machine (the **remote PC**). It starts `pi --mode rpc` with the bridge for
  each session, serves the session list, the file tree and Git of its
  **allowed folders**, and runs the fixed package commands of pi's CLI.
- Exactly one orchestrator per runner. The runner never listens on the
  network; it only dials the orchestrator it was paired with.
- Out of scope: Windows, an orchestrator reachable from the internet without
  WireGuard, relays or brokers between the two (there is no third party).

## 2. Assets

| Asset | Where | Why it matters |
| --- | --- | --- |
| Device CA key | orchestrator | Signs device certificates: whoever has it can add devices |
| Remote listener key | orchestrator | Whoever has it can pose as the orchestrator to every runner |
| Device private key | each remote PC | Identifies the device; never leaves it |
| The runner user's account | each remote PC | The agent works with these rights (less with the sandbox) |
| Provider keys | orchestrator (`auth.json`), remote PC if it uses its own logins | Money and access to the model accounts |
| Session contents | both | Prompts, code, tool output, file contents |
| Audit logs | both | Evidence after an incident |

## 3. Trust boundaries

1. Network between orchestrator and remote PC (LAN or WireGuard).
2. Remote listener ↔ orchestrator server: everything a runner sends is
   untrusted input, even from a paired device.
3. Runner ↔ the pi processes it starts and the agent inside them (bash,
   extensions, MCP servers): the agent is untrusted; prompt injection is
   assumed.
4. Runner ↔ other local users of the remote PC.
5. Orchestrator admin UI ↔ browser (as in the local threat model).

## 4. Actors

- **A1 Network attacker** in the LAN: reads, injects, replays, poses as
  either side, floods the listener.
- **A2 Holder of a leaked invitation** (a screenshot or a copied command
  someone saw).
- **A3 Compromised remote PC** or stolen device key: speaks the protocol as a
  paired device.
- **A4 Compromised orchestrator** (or its admin login): controls every
  connected runner by design.
- **A5 The agent** on a remote PC, steered by injected content.
- **A6 Another local user** on the remote PC or the orchestrator.

## 5. Design decisions with security impact

### 5.1 Transport (decided 2026-12-04, Q1)

**TLS 1.3 with mutual authentication, using `node:tls` only, and a small
framing of our own: no WebSocket.** Checked in T12.0 with Node 22.23
(OpenSSL 3.5):

| Check | Result |
| --- | --- |
| `tls.createServer({ minVersion: "TLSv1.3", requestCert: true, rejectUnauthorized: true, ca })` with a valid device certificate | Handshake succeeds, `socket.authorized`, peer CN readable |
| No client certificate | Refused in the handshake (`certificate required`) |
| Certificate from another CA, expired certificate | Refused |
| Client limited to TLS 1.2 | Refused (`protocol version`) |
| A device certificate (EKU clientAuth) used as server certificate | The client refuses it (`unsuitable certificate purpose`) |
| The server certificate used as client certificate | Refused |
| A second valid server certificate, runner pins the first by fingerprint (`checkServerIdentity`) | Refused (`pin mismatch`) |
| Node's built-in `WebSocket` (client) | Has no option for a client certificate or an own CA (only an undici dispatcher, which Node does not export) |
| WebSocket server in Node core | None |

A WebSocket would therefore need a dependency (`ws`) on both ends or our own
implementation of RFC 6455. Both ends are our own programs, no browser and no
HTTP proxy sits between them (mTLS ends at the orchestrator anyway), so
WebSocket's HTTP upgrade only adds a parser to the pre-authentication attack
surface. A length-prefixed frame (4-byte length, UTF-8 JSON, checked against
a Zod schema) is about 100 lines and is tested in `packages/remote-protocol`.

**Connections (proposed):** one TLS connection per channel, each with mTLS:
a control connection, one data connection per open session (RPC frames
unchanged, as in pi-tower), and short-lived connections for file transfers.
TCP gives each channel its own back-pressure, so a large download does not
hold up a session's events. Every connection opens with a `hello` frame from
each side (protocol version; the runner's also names the channel); a
different major version is refused with a message that names the side to
update. TLS 1.3 session resumption keeps the extra handshakes cheap. The
messages are in `docs/remote-protocol.md`.

In TLS 1.3 the client finishes the handshake before the server has checked
its certificate (seen in the test: the client gets `secureConnect`, then the
server resets). The orchestrator therefore speaks first: it sends its
`hello` only after it has checked the device, and the runner sends nothing
before that `hello`.

### 5.2 Certificates without a dependency (implemented in T12.2)

Node can create keys but not X.509 certificates. A minimal DER encoder for
the few fields we need (version 3, serial, Ed25519, names, validity, basic
constraints, key usage, extended key usage, key identifiers) is about 80
lines; a prototype in T12.0 produced certificates that `X509Certificate`
parses and OpenSSL accepts in the checks above. It only writes; all
verification stays with OpenSSL. A malformed certificate fails the handshake
(fail closed). No CSR: the runner sends its public key and proves possession
by signing the TLS exporter value of the pairing connection
(`socket.exportKeyingMaterial`).

**Keys:** Ed25519 everywhere. Files `0600` in a `0700` folder: on the
orchestrator in Pi2Web's state folder, on the remote PC in the runner's
config folder (hidden inside the sandbox, since the whole home is).

**Server identity:** the runner pins the remote listener's public key (SHA-256
of its SPKI), not only a CA; the listener's certificate is self-signed. The
device CA signs device certificates only; the server certificate carries EKU
serverAuth, device certificates carry EKU clientAuth (OpenSSL enforces both,
see 5.1). Rotating the listener key: the orchestrator announces the next pin
over the authenticated control channel, the runner accepts both until the
switch.

**Device certificates** live 30 days and are renewed over the control channel
after two thirds. Revocation does not rely on expiry or a CRL: after the
handshake the server looks the certificate's fingerprint up in its device
list and closes the connection unless the device is active. Revoking a device
closes all its connections at once.

### 5.3 Pairing (implemented in T12.2)

1. The admin creates an invitation: listener addresses, the listener's key
   pin, a 128-bit one-time code, expiry ≤ 10 minutes. Shown as text, in a command
   to copy (no QR code, T12.4/9).
   The orchestrator keeps only a hash of the code.
2. **A separate pairing listener** runs only while an invitation is open. It
   asks for no client certificate. The main listener always runs with
   `rejectUnauthorized: true`, so without a valid device certificate nothing
   gets past the handshake there: OpenSSL enforces it, not our code.
3. `pi2web-runner pair` reads the invitation from stdin (never an argument,
   which the process list would show), creates the device key, connects to the
   pairing listener with the pin, and sends the code, its name, its public key
   and the signature over the exporter value.
4. The code is compared in constant time. A wrong code closes the connection;
   after 5 wrong codes the invitation is void. A correct code claims the
   invitation (single use).
5. Both sides show a **verification code** derived from the listener key, the
   device key and the exporter value. Only when the admin confirms it in
   Settings › Remote does the CA sign the device certificate. Rejecting or
   expiry voids the invitation.
6. The allowed folders are set on the remote PC during pairing and can only be
   changed in its local configuration.

### 5.4 Protocol handling

- Every frame is parsed with a Zod schema; unknown fields and kinds are
  refused. Per-channel frame limits (control small, data large enough for
  pi's RPC responses, which may carry images; bigger payloads in chunks).
- Rate limits per device; limits on unauthenticated connections per address,
  handshake timeout.
- Sequence numbers and acknowledgements per channel. Commands carry ids, and
  the runner ignores an id it has already run, so a prompt resent after a
  reconnect does not run twice. The replay after a reconnect is bounded (disk
  buffer size, then the session file).
- Remote ids are namespaced by device (`remote.<device>.<session>`, done in
  T12.4): a runner cannot collide with or replace local sessions, pins, read
  marks or workflow triggers. A session id a runner reports that does not fit
  the pattern or the length is dropped.
- Paths a runner reports are display data on the orchestrator; they are never
  joined with local paths. Done in T12.4: a remote folder is
  `/@remote/<device>/<path>`; `.`/`..` segments, NUL and a malformed device are
  refused; the remote module answers files, Git, the folder picker and the
  model list for these paths, and the local file scope drops them as roots, so
  no local route opens `/@remote/…` on the orchestrator's disk.
- The UI's reads (protocol 1.2, T12.4) go through the runner's file layer with
  `readOutsideRoots: false`: only inside the allowed folders, links resolved;
  session lists and files only for sessions whose folder is allowed; Git
  results cut to the allowed folders; chunks of at most 512 KiB. The changes
  of protocol 1.6 (T14.13: new folder, move, delete, upload, worktrees) take
  the same layer and the local file tree's checks, and each goes into the
  runner's audit log (R30).
  Inside an allowed folder the runner's own folder, pi's agent folder,
  `~/.ssh`, `~/.gnupg`, the install folder and pi's session folder stay out of
  the file tree and Git (T14.1), so `--folder ~` does not hand over
  `auth.json` or the device key, nor changes them; pairing warns about such a
  folder.
  The orchestrator puts a download together up to 64 MiB and serves remote
  files with `nosniff` and, for SVG and HTML, a CSP sandbox without script.

### 5.5 Network placement

The remote listener binds to one chosen LAN or WireGuard address (an IP
literal in 10/8, 172.16/12, 192.168/16, 100.64/10, fc00::/7, or loopback),
never to `0.0.0.0`, `::` or a public address. It is separate from the admin UI
and the public workflow listener, speaks no HTTP and reads no cookies.
WireGuard keys of a remote PC are created on that PC (X25519 in `node:crypto`);
only public keys are exchanged (decided 2026-12-04, Q3; PLAN §7.5 first had
the orchestrator create the keys for both sides). Implemented in T12.6: the
orchestrator's WireGuard private key stays in `wireguard.json` (0600) and
leaves only in its own `p2w0.conf` download (behind the web password,
`no-store`, audited); the PC's setup line carries public values only; every
value in a wg-quick file is checked to its exact shape (no `PostUp` or
second section through a name, endpoint or address). With WireGuard on, the
listeners also bind the tunnel address; mTLS stays on inside the tunnel.

## 6. Threats

| # | Actor | Threat | Mitigation | Remaining risk |
| --- | --- | --- | --- | --- |
| R1 | A1 | Read or change traffic | TLS 1.3 only, mTLS, pinned listener key | None known |
| R2 | A1 | Pose as the orchestrator to a runner | Runner dials only the pinned address and key; it never listens | A1 can block the connection (sessions keep running, §7.9 of the plan) |
| R3 | A1 | Connect as an unknown runner | Main listener refuses in the handshake; pairing only with an open invitation | — |
| R4 | A1 | Flood the listener | Bound to a LAN/WireGuard address, connection limits, handshake timeout, pairing listener only while invited | DoS from inside the LAN |
| R5 | A2 | Pair with a leaked invitation | Single use, ≤ 10 min, attempt limit, admin confirms the verification code and sees name, address and key | An admin who confirms without comparing |
| R6 | A3 | Send malformed, huge or many frames | Zod, frame limits, rate limits, bounded replay | — |
| R7 | A3 | Use its certificate as the orchestrator's | EKU clientAuth only, listener key pinned (tested) | — |
| R8 | A3 | Reach other devices or local sessions | Ids namespaced per device; no channel between devices | — |
| R9 | A3 | Attack the admin through content (transcripts, file previews, HTML, dialog texts, device and session names) | Same rendering rules as local content (S3, S4: sandboxed HTML, text only in dialogs); remote files with `nosniff` and a CSP sandbox; names shown as text (T12.4); a remote DOCX is turned into the local preview's page here (mammoth, no outside files, a document CSP that runs nothing; at most 10 MB, T14.13) | A flaw in mammoth's parsing, as for a local DOCX |
| R10 | A3 | Inject instructions into a delegating session through a `remote_task` result | The result is tool output, like any fetched content (T12.5) | Prompt injection is not solved in general |
| R24 | — | Injected instructions in a delegating session send tasks to a PC (a chain to a device with full rights) | `remote_task` only in this machine's own sessions, never in subagents, side chats or workflow agents; the PC's sandbox and approvals apply to the task; a permission rule for `remote_task` makes each delegation ask; audit `task.delegated` (T12.5) | The default rules allow `remote_task` |
| R25 | — | Public or outside workflow data runs tasks on a PC | The Remote agent node does not run behind public data unless it is set to Run (an error at validation, a refusal at run time; no read-only fallback, the PC decides its tools); outside data from file and session triggers is flagged; refused on an instance without a password like a writing agent (T12.5) | Nodes set to Run |
| R11 | A3 | Spend the orchestrator's model budget through the model proxy | Per-device switch (own logins from the start; the model channel is refused with `not_allowed` otherwise), only offered models, 8 calls per device at once, cost per device and month in Settings › Remote, an optional budget per device and month after which every new call is refused (T14.11), revocation; the request runs in the orchestrator's pi, so keys, headers and base URLs never leave it; the call's options are a strict list without key, header, URL or environment (T12.6) | Without a budget, spending is bounded only by the 8 calls at once; with one, calls running at once can pass it by what they cost |
| R26 | A3 | Read the orchestrator's provider keys through the offer or a response | The offer is built field by field (ids, names, prices, limits); events are checked by schema and carry the model's output only; usage and errors come from pi-ai (T12.6) | A provider's error text that quotes a key would reach the PC |
| R27 | A2 | Use a WireGuard setup line or peer entry to change the orchestrator's tunnel | A peer needs the web password; the setup line holds public values only; wg-quick values checked to their exact shape; the orchestrator's file is downloaded only by the admin (T12.6) | Whoever runs `wg-quick up` with the file trusts its content |
| R12 | A4 | Run anything on every runner | By design. Sandbox and tool approvals on by default per device; allowed folders; local `pause`/`unpair`; local audit log | Devices with full rights are fully exposed; see R13 |
| R13 | A4 | Bypass the sandbox through maintenance: `pi install` of any npm package (extensions run in pi, outside the sandbox, T8.1) and update scripts the runner executes itself | Q2, decided 2026-12-04: a separate per-device switch "remote maintenance", off by default and independent of full rights; while off the runner refuses every maintenance order except `pi list`, and the orchestrator shows the script and command for the user of the remote PC. Done in T12.7: the switch is set only with `pi2web-runner maintenance on`; refusals carry a fixed text and go to the runner's audit log; a script is kept only if its SHA-256, size and version match the order, and only over a transfer channel bound to the device and the order; `pi` sources are absolute or URL-like and never start with `-`; updates wait until no session runs | Devices with the switch on: code execution as the runner user, sandbox or not |
| R28 | A1, A4 | Swap a downloaded install or update script | Each script names one version and one SHA-256; the download shows `X-Content-SHA256`; the runner archive's hash is checked before unpacking; `update-pi.sh` checks the hash of npm's package file and installs with `--ignore-scripts` (T12.7) | pi's dependencies are resolved by npm at install time and not pinned by the hash; a user who runs a script from elsewhere without comparing the hash |
| R29 | A4 | Leave a PC without a working runner through an update | The new version is checked (`version`) before it is staged, starts on trial, and is confirmed only after it reached an orchestrator; otherwise the launcher goes back to the old version and the status shows `failedUpdate`; only an installed copy under a service updates itself (T12.7) | A new version that connects and then fails later |
| R14 | A5 | Read the device key, the bridge key or the model proxy token and act as the device | Sandbox on by default hides the home and pi's folders; the bridge key is deleted after reading (as local) | With full rights the agent can do what the device can: forge results, spend its model budget |
| R15 | A5 | Change or delete the local audit log | Log outside the allowed folders, hidden in the sandbox | With full rights the log is not tamper-proof |
| R16 | A5 | Reach the orchestrator's listener from the remote PC | Needs the device key (R14) | As R14 |
| R30 | A4 | Change or delete files on the PC from the orchestrator's file tree (new folder, move, delete, upload, worktrees) | Only in the allowed folders with links resolved, never in a protected folder (also not through a link), never an allowed folder itself; the local file tree's checks (`packages/files`); a worktree only at `<repo>-worktrees` inside an allowed folder; uploads staged privately and put in place only complete; each change in the runner's audit log with its path (1.6, T14.13, PLAN E69) | Whoever is logged in to the orchestrator changes the allowed folders as the runner's user, like a session there with full rights; no trash |
| R17 | A5 | Leave the allowed folders | The runner enforces them with resolved paths (reusing `packages/files`); the sandbox limits bash. Done in T12.3: `session.start` only in allowed folders (real paths), resume only in the same folder, pi commands that name paths outside the session refused, the sandbox required by the device unless turned off on the remote PC | Without sandbox bash is not limited (plan §7.4.7) |
| R18 | A6 | Read keys or talk to the runner on the remote PC | Key files `0600`; local control over a Unix socket in a `0700` folder; no TCP port (done in T12.3: `runner.sock`, `0600`, a second runner on the same folder is refused) | root on the remote PC |
| R19 | A6 | Use the runner's local model proxy | Loopback only, a random token per pi process | Processes of the same user (as R14) |
| R23 | A3 | Answer the orchestrator's requests for another session, or with a stale response after a takeover | Each orchestrator-side client prefixes its command ids and drops responses without its prefix (T12.4); a run is matched to its device's stream only | — |
| R20 | — | Commands run twice or are lost on reconnect | Command ids, acknowledgements, idempotent replay (done in T12.3: the runner keeps the answers to its last 256 request ids; numbered session streams resent after a reconnect; tested with a connection cut in the middle of a run) | — |
| R21 | — | Version skew between orchestrator and runner | Protocol version in `hello`, clear refusal, no fallback | — |
| R22 | — | Clock skew makes certificates invalid | Validity starts a few minutes back; a clear message on expiry | — |

## 7. Questions of the T12.0 checkpoint (answered 2026-12-04)

- **Q1 Transport:** plain TLS 1.3 with mTLS and our own framing (5.1), no
  WebSocket.
- **Q2 Maintenance from the orchestrator (R13):** a separate per-device switch
  "remote maintenance", off by default and independent of full rights. While
  it is off the runner refuses `pi install`/`update`/`remove` and update
  scripts; the orchestrator shows the script and the command for the user of
  the remote PC to run.
- **Q3 WireGuard keys:** the remote PC creates its own key (5.5); only public
  keys are exchanged.

## 8. Checklist for T11.1

Worked through on 2026-12-05 ([threat-model.md](threat-model.md)). "Live"
is `e2e/security-remote.test.ts`: the real server in its own process, a
runner paired over TCP, raw TLS connections.

- [x] Main listener: TLS 1.3 only, `rejectUnauthorized: true`, device list
      checked after the handshake, revocation closes connections.
      Live, and `packages/remote-tls/src/listener.test.ts`.
- [x] Pairing listener only while an invitation is open; code hashed, single
      use, attempt limit, verification code confirmed by the admin.
      Live (closed without an invitation, closed after five wrong codes, the
      code in no answer, a second confirm refused, the same digits on both
      ends), and `pairing.test.ts`.
- [x] Runner pins the listener key and dials only the pinned address.
      `listener.test.ts` and `pairing.test.ts` (wrong pin: the runner sends
      nothing), `extra-hosts.test.ts` (the order of the addresses, T12.8/2).
- [x] Every frame checked by Zod with limits; rate limits per device.
      Live (an oversized header closes before the body; an unknown field is
      `protocol_error`), `packages/remote-protocol/src/*.test.ts`. The
      limits per device are caps on what runs at once (sessions, waiting
      requests, 8 model calls), with connections per address and a
      handshake timeout before the device is known; there is no limit per
      unit of time (T11.1/6).
- [x] Ids namespaced per device; no remote path joined with a local one.
      `packages/shared/src/remote-ids.test.ts`, `modules/remote/src/*.test.ts`;
      a refused remote path answers the file layer's status (fixed in T11.1).
- [x] Sandbox and tool approvals on by default per device; full rights only
      by an explicit switch. `packages/runner/src/runner.test.ts` (local
      settings), `src/sandbox.integration.test.ts`, `e2e/remote.test.ts`.
- [x] Allowed folders enforced on the runner, changeable only locally.
      `runner.test.ts`, `modules/remote/src/services/runner-control.integration.test.ts`.
- [x] `remote_task` only in this machine's own sessions; the Remote agent
      node refused behind public data unless set to Run.
      `src/remote-delegation.integration.test.ts`,
      `packages/workflows/src/nodes/remote-agent.test.mjs`.
- [x] Model proxy: a device on its own logins gets `not_allowed`; no key,
      header or URL in the offer, the options or a PC file (acceptance test
      in `src/remote-models.integration.test.ts`); usage per device.
- [x] WireGuard: the PC's private key never leaves the PC; no wg-quick value
      can add a line; the listener binds only the tunnel address extra.
      Across real networks (`e2e/remote.test.ts`, T12.8): the PC reaches the
      orchestrator's TCP ports only through the tunnel, and its key is in no
      file of the orchestrator.
- [x] Key files `0600`, folders `0700`; nothing secret in arguments or logs.
      Live: no group or other bits on any file or folder of the orchestrator's
      remote state or the runner's folder; no code or key in the server's
      output. Exception: the invitation is an argument of
      `pi2web-runner pair` and `install-runner.sh` (T11.1/7).
- [x] Audit on both sides: pairing, sessions, prompts, tool calls,
      disconnects, maintenance orders. Live (invitation, wrong codes, claim,
      confirmation, refused connections, revocation); the runner's sessions,
      commands, tool checks and connections in
      `modules/remote/src/services/runner.integration.test.ts`.
- [x] Maintenance: off by default and switched only on the PC; a wrong
      SHA-256, size or version runs nothing (acceptance test in
      `src/remote-maintenance.integration.test.ts`); scripts not run as root:
      the scripts refuse root, and since T11.1 so do `pair` and `start` of
      the runner, whose orders skip that check (T11.1/4).
- [x] Bypass attempts repeated live: no certificate, foreign CA, expired,
      revoked, device certificate as server, wrong pin, oversized frame,
      replayed command id, wrong protocol version. Live against the
      orchestrator: all but the runner-side three; those run over real
      sockets in `listener.test.ts` (wrong pin), `pairing.test.ts` (a
      listener with another key) and `packages/runner/src/runner.test.ts`
      ("a request id runs once"). Also live: an unknown device of the same
      CA, the listener's certificate as a client's, TLS 1.2.
