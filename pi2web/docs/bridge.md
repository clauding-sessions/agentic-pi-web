# The bridge

pi's RPC protocol does not carry everything Pi2Web shows or controls (the
system prompt, tree navigation, subagents, tool approval). For those, Pi2Web
loads its own pi extension, the **bridge** (`packages/bridge`), into every pi
process it starts for a session and into the control process. The bridge uses
only pi's public extension API (`docs/extensions.md` in the pi package) and
talks to the server over a channel of its own.

## Channel

- The server listens on one Unix socket, `bridge.sock`, in a folder it creates
  with `mkdtemp` in the system temp folder (`0700`, removed at shutdown).
- For each pi process the server issues a random token (32 bytes) and starts
  pi with `--extension <bridge>` and two variables: `P2W_BRIDGE_SOCKET`,
  `P2W_BRIDGE_TOKEN`. The extension removes both from `process.env` when pi
  loads it, before any tool runs: pi's `bash` reads `process.env` for every
  command, so the agent's commands do not inherit them.
- The extension connects in `session_start` (pi's docs: no sockets from the
  factory) and sends `hello` with the token. The connection then speaks for
  that process only. The token stops working when the process ends.
- Frames are JSON objects, one per line (LF only, as in pi's RPC):

| Frame | From | Meaning |
| --- | --- | --- |
| `{ type: "hello", protocol, token, pid }` | bridge | First frame; at most 4 KiB, within 5 s |
| `{ type: "welcome", protocol }` | server | The hello was accepted |
| `{ type: "request", id, method, params }` | either | A question; ids are unique per side |
| `{ type: "response", id, result }` / `{ …, error }` | either | The answer; `error` at most 300 characters |
| `{ type: "event", event, data }` | bridge | Something happened in pi |

## Methods and events

| Name | Kind | Result / data |
| --- | --- | --- |
| `ping` | server → bridge | `{ sessionId }`: pi's current session, `null` between runtimes |
| `systemPrompt` | server → bridge | `{ systemPrompt }`: `ctx.getSystemPrompt()`; feeds `systemPrompt` in `GET /api/agent/:id` |
| `session` | event | `{ reason, sessionId, sessionFile, cwd }` on every `session_start` (startup, new, resume, fork, reload) |

The server can answer requests of the bridge (`BridgeHost.handle`); later
tasks add them (tool approval, workflow tools).

## Lifecycle

pi runs the extension factory again for every session runtime (new, resume,
fork, reload). The connection belongs to the process and survives that: it
lives in a process-wide store (`Symbol.for("pi2web.bridge")`). Each
`session_start` sets the current context, each `session_shutdown` clears it;
requests that need a session fail while none is active. `session_shutdown`
with reason `quit` closes the connection.

Without a server (pi started by hand with the extension, or the variables
missing) the extension does nothing. Without the bridge (the socket could not
be created) Pi2Web runs on and only the features that need it are missing.

## Limits

- Before the hello: at most 16 connections waiting, 4 KiB read, 5 s; anything
  but a valid hello closes the connection. A token answers to at most one open
  connection; after it closes, the same process may connect again.
- After the hello: frames up to 8 MiB (the sender answers with an error rather
  than send more), at most 64 open requests per side; invalid JSON or an
  unexpected frame closes the connection. Answers and events are checked with
  Zod per method (`host-schemas.ts`); an answer of the wrong shape is an error.
