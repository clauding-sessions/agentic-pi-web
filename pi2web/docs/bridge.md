# The bridge

pi's RPC protocol covers chat, models and session commands, but not
everything Pi2Web needs (the system prompt, tree navigation, subagents, tool
approval, workflow tools). The bridge fills that gap without touching pi: a
small pi extension (`packages/bridge`) that Pi2Web loads into every pi process
it starts, sessions and the control process alike, with `--extension`. It uses
only pi's public extension API and has no dependencies.

## Channel

```
Pi2Web server ── BridgeHub (packages/server/src/bridge-hub.ts)
   │  listens on <tmpdir>/p2w-XXXXXX/bridge.sock   (folder 0700, socket 0600)
   │
   ├─ pi --mode rpc … --extension <bridge>   env: P2W_BRIDGE_SOCKET, P2W_BRIDGE_TOKEN
   │     └─ bridge: at session_start connects, says hello with the token
   └─ …one secret per process
```

- **Framing:** JSON records, one per LF-terminated line, split on bytes (as
  pi's RPC). A record that is not JSON, or one over the limit (4 KiB before
  the handshake, 16 MiB after), ends the connection.
- **Handshake:** the bridge sends `{ type: "hello", protocol, token, pid }`;
  the server answers `{ type: "welcome", protocol }` or hangs up. No hello
  within 5 s, an unknown or revoked token, or another protocol version: the
  connection closes. At most 32 connections may wait for their hello.
- **Messages:** `request` (`id`, `method`, `params`), `response` (`id`, `ok`,
  `result` or a one-line `error`) and `event` (`name`, `data`), in both
  directions. Each side answers at most 64 requests at once and refuses more.
  The server checks every answer against the method's Zod schema.
- **Methods (T7.1):** `ping` → `{ pid, sessionId }`, `system_prompt` →
  `{ systemPrompt }` (pi's `ctx.getSystemPrompt()`; shown in the live state,
  `GET /api/agent/:id` unless `?systemPrompt=0`).
- **Methods (T6.2), asked of the control process:** `auth_providers` →
  `{ providers }` (pi's model registry: name, API key and account login,
  auth status, the stored credential's kind, model count, whether an
  extension registers it); `provider_usage` `{ providerId }` → the usage
  endpoint's JSON, `auth-unavailable` or `query-failed`. The bridge resolves the
  provider's credential with `getProviderAuth` and asks only the fixed
  official endpoint (`USAGE_ENDPOINTS` in `providers.ts`): no redirect,
  15 s, at most 64 KiB. The key never leaves pi.
- **Command (T7.2):** pi gives `ctx.navigateTree()` only to extension
  commands, so the bridge registers `/p2w-navigate-tree`. `tree_arm`
  (`{ targetId, summarize?, customInstructions?, replaceInstructions?,
  label? }`) keeps the move and answers the prompt line with a one-time nonce;
  the server sends that line as an RPC `prompt` (pi runs extension commands
  before anything else: no run, no input hooks) and then asks `tree_outcome`
  (`{ nonce }` → `{ cancelled }` or `{ error }`). A nonce is valid for 60 s,
  runs once and is read once; at most 8 wait. Typed by hand the command finds
  nothing to run. The server hides it from `get_commands` and sends a line
  only if it is exactly the command and a nonce.
- **Lifecycle:** pi awaits the bridge's `session_start` handler, and reads
  its RPC input only after it, so the bridge is connected (or has failed,
  after 2 s) before the server's first answer from pi. pi loads extensions
  afresh on `/reload`, fork and clone; the old load closes its connection at
  `session_shutdown`, the new one connects with the same token and replaces
  it. When the process ends its token is revoked.
- **Without a connection** (a pi that cannot load the bridge) the features
  that need it are missing; chat keeps working. The bridge writes one line to
  pi's stderr.

## Security

The token identifies the process a connection comes from; the socket's
folder keeps other users out. The bridge takes both variables out of pi's
environment when it loads (later loads find them in a `globalThis` slot), so
the commands the agent runs do not inherit them. Without a sandbox those
commands run as the same user and could still find the socket; the sandbox
(T8.1) keeps the socket's folder out of reach.

Everything a bridge sends is input from the pi process, which runs
extensions and the agent's code: the server validates it, bounds it and
never executes it. See PLAN §8 E29.
