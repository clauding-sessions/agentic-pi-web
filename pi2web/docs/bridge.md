# The bridge

pi's RPC mode covers chat, but not everything Pi2Web needs: the system prompt,
moving pi's leaf in the session tree, subagents, side chats, tool approvals,
the provider list. pi's **extension API** reaches all of these. The bridge
(`packages/bridge`) is a pi extension Pi2Web loads into every pi it starts
(`pi --mode rpc --extension <bridge>`), and a private channel back to the
server. It uses only pi's public extension API (`docs/extensions.md` in pi's
package), so it works with the unmodified system pi.

Task T7.1 (PLAN §8 E29). Later tasks add methods: provider sign-in (T6.2,
E30), tree navigation (T7.2), subagents and side chats (T7.3), tool
approvals (T7.4).

## Channel

```
server ── BridgeHub (packages/server/src/bridge-hub.ts)
            listens on <tmp>/p2w-bridge-XXXXXX/bridge.sock   (folder 0700, socket 0600)
            per pi process: a BridgeSlot with a random 256-bit token
pi ────── bridge extension (packages/bridge/src/extension.ts)
            P2W_BRIDGE_SOCKET, P2W_BRIDGE_TOKEN in this one process's environment
            removed from process.env when the extension loads
```

- **Records**: one JSON object per line (LF only), at most 8 MiB
  (`packages/bridge/src/peer.ts`). Three shapes: `req` (`id`, `method`,
  `params`), `res` (`id`, `result` or `error`), `note` (`event`, `data`).
  Either end can ask and tell. Anything malformed or oversized ends the
  channel.
- **Hello**: the first request on a new connection must be `hello` with the
  token, the protocol version, pi's pid and the session pi started. Nothing
  else is answered before it. A wrong token, another protocol, a malformed
  hello, or no hello within 5 seconds closes the connection; the refusal says
  only "Refused.".
- **Slots**: the process manager registers a slot before it starts a pi
  (sessions and the control process; not the short one-off runs) and disposes
  of it when that pi exits. A slot takes one connection at a time; a disposed
  slot's token no longer works. A request made before the bridge connected
  waits up to 5 seconds for it.
- **Errors**: only a `BridgeError`'s text crosses the channel; any other
  failure is answered with `failed`.

## Lifecycle inside pi

pi replaces its extension runtime on `/reload` and when it switches sessions
(new, resume, fork, clone). The channel belongs to the process, so it lives on
`globalThis` and outlasts the extension instances. Each instance binds its
handlers and pi's current context; between `session_shutdown` and the next
`session_start` requests are answered with "pi is switching sessions.". The
first `session_start` connects (pi's docs: no sockets in the factory); later
ones send a `session` note. The channel closes on `session_shutdown` with
reason `quit`.

## Methods

| Direction | Name | Meaning |
| --- | --- | --- |
| server → bridge | `ping` | `{ pong: true }` |
| server → bridge | `session` | The session pi serves now: `reason`, `sessionId`, `sessionFile`, `cwd` |
| server → bridge | `system_prompt` | pi's current system prompt (`ctx.getSystemPrompt()`); the live state's `systemPrompt` |
| bridge → server | `hello` | See above |
| server → bridge | `auth_providers` (T6.2) | Every provider of pi's runtime (models of any kind, plus extension-registered ones): id, display name, login methods, `getProviderAuthStatus`, chat model count |
| server → bridge | `auth_login` (T6.2) | Runs the provider's own `auth.oauth.login` or `auth.apiKey.login` (with pi's `deviceId`); answers the credential, which the server stores in `auth.json` |
| server → bridge | `auth_cancel` (T6.2) | Aborts a login (the page left) |
| server → bridge | `provider_usage` (T6.2) | A provider's usage endpoint, requested by pi with the key pi resolves, only to the provider's official `https` origin, no redirects, 15 s, ≤ 64 KiB; the server gets the JSON, never the key |
| bridge → server | `auth_prompt` (T6.2) | A login's prompt (text, secret, select, manual code); only the bridge running that login may ask |
| bridge → server, note | `auth_event`, `auth_prompt_closed` (T6.2) | A login's events (browser URL, device code, progress); a prompt pi no longer waits for |
| server → pi (RPC `prompt`) | `/p2w-bridge <nonce>` (T7.2) | The bridge's hidden command: work only a command handler may do (`ctx.navigateTree`). The prompt names a one-time nonce, never the work; pi must answer `handled`, or the server stops waiting |
| bridge → server | `command_job` (T7.2) | The job for a nonce: valid once, only for the slot it was issued to |
| bridge → server, note | `command_done` (T7.2) | The job's result, or pi's refusal (≤ 300 characters) |
| bridge → server, note | `session` | pi started a runtime: reload, or a switch an extension command made (`ctx.newSession`, `ctx.switchSession`, `ctx.fork`); the chat module then files the process under the new session (as after Pi2Web's own fork) and the old session's pages reconnect |

## The hidden command (T7.2)

pi hands session controls such as `navigateTree` to extension command
handlers only. The bridge registers `p2w-bridge` and reports in every
`session` record the name pi invokes it by (pi appends `:1`, `:2` when
another extension registered the same name; the bridge finds its own by its
file). The server sends the command with a fresh 192-bit nonce as an RPC
`prompt`, inside the adapter's exclusive section, and only to a session that
is not working. The chat module removes the command from `get_commands` and
refuses a typed `/p2w-bridge`; a nonce the server did not issue gets no job,
so the command does nothing when typed in pi's terminal.

## Security

- The token is the only credential. It is created per process, passed only
  in that process's environment, and removed from pi's environment before pi
  runs any command, so `bash` tools and `!` commands do not inherit it
  (tested). The hub stores only its SHA-256 digest and compares in constant
  time.
- What the token does not protect against: code running as the same OS user
  outside a sandbox can read pi's initial environment (`/proc/<pid>/environ`)
  or pi's memory, and so could connect as that pi. Such code can already do
  everything the user can; the session sandbox (T8.1) hides both. Extensions
  pi loads before the bridge run inside pi and could read the variables
  before the bridge removes them; they are code the user installed into pi.
- What a connected bridge can do is limited to its own process's slot: it
  answers the server's requests about that pi, and asks the server only the
  methods the server registered (`BridgeHub.handle`), each validating its
  parameters. Everything a bridge sends is treated as untrusted input
  (records parsed by shape, session info with Zod, names limited to
  `[a-z][a-z0-9_.:-]{0,63}`).
- The socket's folder is created fresh with `mkdtemp`, `0700`, under the
  system temporary folder (short enough for macOS's 104-byte socket paths),
  and removed when the server stops. At most 16 connections may wait for
  their hello at once.
