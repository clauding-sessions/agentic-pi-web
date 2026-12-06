# Pi2Web (P2W)

A secure, auditable web UI for the [pi coding agent](https://github.com/earendil-works/pi) you already have installed.

> **Status: pre-release.** The features below are complete and tested; the npm package and
> the Docker image are not published yet. Progress: [`../docs/rewrite/TASKS.md`](../docs/rewrite/TASKS.md).

## What makes it different

- **Your pi, unmodified.** Each session runs the system `pi` as its own process
  (`pi --mode rpc`). `pi update` takes effect in the browser immediately; there is
  no bundled copy of pi.
- **Process isolation.** A hung extension stops one session, not the server, and
  extension code never sees the server's secrets.
- **Secure by default.** A random access token from the first start, optional
  password, no network binding without authentication, fail closed.
- **Tool approval:** allow, ask or deny per tool and command pattern, asked in the browser (Settings › Permissions).
- **Optional OS sandbox** for the agent's commands and file tools: bubblewrap on Linux, `sandbox-exec` on macOS; per session in the composer, per project and with granted folders in Settings › Sandbox.
- **Workflows:** a visual workflow editor with pi as an agent node, triggers (schedule, webhooks, forms, chats) on a public listener of their own, and Build with pi.
- **Small code.** Every source file stays under 400 lines, the UI taken over from Pi Web included;
  CI enforces it (`npm run loc`).

## Requirements

- Linux or macOS
- Node.js 22.21 or newer
- `pi` 1.8.0 or newer on your `PATH` (or set `P2W_PI_BIN`)
- For the session sandbox and the workflow Code node: bubblewrap (`bwrap`) on Linux, with user namespaces allowed; `sandbox-exec` is part of macOS. Without it the Code node runs unsandboxed and says so

## Development

```bash
cd pi2web
npm install
npm run check   # typecheck, lint, line budget, tests
npm run build   # the web app, into packages/web/dist
```

To work on the UI, rebuild and restart `pi2web`, or run
`npm run dev -w @pi2web/web` (Vite on port 5173, forwarding `/api` to `P2W_DEV_API`,
default `http://127.0.0.1:31415`).

Node runs the TypeScript sources directly (type stripping), so there is no build
step during development.

## Layout

```
src/         The `pi2web` command: configuration, startup, the list of modules
packages/
  pi-rpc/    JSONL client for `pi --mode rpc`, plus test helpers (fake pi, mock model)
  remote-protocol/ Messages between an orchestrator and `pi2web-runner`: schemas, version, framing, sequence numbers
  remote-tls/ Pairing and mTLS for remote runners: certificates without a dependency, invitations, the listeners, the runner's identity, links and numbered streams
  runner/    `pi2web-runner`, the service on a remote PC: pairing, pi sessions in the allowed folders, sandbox and tool approval, reconnects
  server/    Hono server: auth, request guard, security headers, SSE, pi processes
  shared/    Pure functions for browser and server (display rules, formats)
  session-files/ Reads pi's session files (never writes them)
  pi-config/ pi's config files (settings.json, models.json, trust.json) under pi's own locks; its model-scope rules
  files/     File access inside a set of root folders (also for the remote runner)
  git/       Hardened git: status, diff, worktrees; never runs what a repository's config names
  web/       Vite + React single-page app: Pi Web's components, hooks and design layer
  bridge/    pi extension for features RPC lacks (tree navigation, subagents, approvals, the sandbox), and its channel to the server (`@pi2web/bridge/host`)
  permissions/ Tool approval rules: matching, shell parsing, the rules file (server and runner)
  sandbox/   The tool sandbox: bubblewrap (Linux) or sandbox-exec (macOS) for a session's commands, and the same rule for pi's file tools
  workflows/ The workflow engine: nodes, expressions, runner, database, credentials, triggers; knows nothing of pi or HTTP
modules/     One package per feature area (chat, sessions, files, …): routes, schemas, tests
```

## Configuration

| Variable | Default | Meaning |
| --- | --- | --- |
| `P2W_HOST` | `127.0.0.1` | Address to listen on |
| `P2W_PORT` | `31415` | Port |
| `P2W_PUBLIC_HOST` | `127.0.0.1` | Address of the public listener (webhooks, hosted forms and chats); no login, no admin routes |
| `P2W_PUBLIC_PORT` | `P2W_PORT` + 1 (`31416`) | Port of the public listener; `off` turns it off (webhook, form and chat links then stay empty) |
| `P2W_PUBLIC_URL` | unset | Base of public links when a proxy or tunnel serves the public listener; else Workflows › Settings, else the listener's address |
| `P2W_PASSWORD` | unset | Use a password instead of the access token (12+ characters off loopback) |
| `P2W_AUTH` | `token` | `token`, `password`, or `none` (loopback only) |
| `P2W_ALLOWED_HOSTS` | unset | Extra host names the browser may use, comma-separated |
| `P2W_FRAME_ANCESTORS` | unset | Origins that may embed the UI in a frame |
| `P2W_STATE_DIR` | `~/.pi/pi2web` | Server key and access token (mode 0700), the push key and subscriptions (`push.json`); also the workflow data (`workflows.db`, `workflows/`, `workflow-data/`, `workflows.key`) |
| `P2W_IDLE_TIMEOUT_MS` | `600000` | Stop an idle session's pi after this long; `0` never |
| `P2W_MAX_PROCESSES` | `20` | Most pi session processes at once; workflow agent nodes have their own limit (Workflows › Settings, default 5) |
| `P2W_PI_BIN` | `pi` on `PATH` | The pi executable |
| `P2W_WEB_DIR` | `packages/web/dist` when built | The built web app; without one, a placeholder page |
| `P2W_APP_NAME` | `Pi2Web` | Name of the installed web app (PWA manifest) |
| `P2W_PUSH_SUBJECT` | `https://www.npmjs.com/package/pi2web` | VAPID contact the push services see (`mailto:` address or https URL) |
| `P2W_PUSH_HOSTS` | unset | Extra push service hosts browsers may subscribe with, comma-separated (FCM, Mozilla, Apple and Windows are allowed) |
| `P2W_DEV` | `0` | `1` adds a bare chat page at `/dev/chat` |
| `P2W_ENCRYPTION_KEY` | unset | Key for workflow credentials (32 bytes, Base64 or hex); without it, `workflows.key` in the state folder |
| `P2W_WORKFLOW_SHUTDOWN_GRACE_MS` | `30000` | On shutdown, running workflow executions get this long to finish before they are canceled |
| `P2W_WORKFLOWS` | unset | `0` starts no workflow triggers (schedules, webhooks, forms, session and file events) |
| `P2W_WEBHOOK_SYNC_TIMEOUT_MS` | `300000` | How long a webhook that answers with the workflow's result waits for it |
| `P2W_WORKFLOW_ENV_ALLOW` | unset | Environment variables a workflow may read as `$env`, comma-separated; none otherwise |
| `P2W_WORKFLOW_JS_ALLOW` | unset | Modules the JavaScript Code node may `require()`, comma-separated |
| `P2W_WORKFLOW_JS_MODULES_DIR` | the server's folder | Where those modules are resolved from |
| `P2W_WORKFLOW_PYTHON` | `python3` | The interpreter of the Python Code node |

`pi2web rotate-secrets` replaces the server key and access token, which logs every browser out.
`pi2web workflows backup <folder> [--no-binary]` copies the workflow data into a new folder (never the
credential key); `pi2web workflows rotate-key [--new-key <key>]` re-encrypts the workflow credentials
with a new key. Run them with the server stopped.

A proxy set in Settings › General (pi's `httpProxy`, http or https) applies to pi and, after a restart,
to Pi2Web and the programs it starts: Pi2Web then runs once more with Node's proxy support
(`NODE_USE_ENV_PROXY`) and `HTTP(S)_PROXY`; `localhost`, `127.0.0.1` and `::1` stay direct. Your own
`HTTP_PROXY`/`HTTPS_PROXY` win over the setting.

## Remote runner

`pi2web-runner` (`packages/runner`) runs pi sessions on another PC for an orchestrator
(PLAN §7). On the orchestrator, Settings › Remote turns orchestrator mode on (a LAN or WireGuard
address), invites a PC and shows the paired PCs with their folders and rights:

```bash
printf '%s\n' '<invitation>' | pi2web-runner pair --folder ~/projects   # confirm the same code on both sides
pi2web-runner start                                     # or: pi2web-runner service systemd|launchd
pi2web-runner status | pause | resume | unpair | folders [add|remove <dir>]
```

Sandbox and tool approval are on unless `pair` gets `--no-sandbox` or `--no-approvals`; later
`pi2web-runner sandbox on|off` and `approvals on|off` switch them, on the PC only. What the sandbox
grants besides the project is set there too: `pi2web-runner sandbox folders add <path> [--write]`,
and `sandbox outside-tools ask|allow` for tools outside it (other extensions', MCP). Its folder
(identity, settings, audit, `tool-permissions.json`, the local socket) is `P2W_RUNNER_DIR`, else
`$XDG_CONFIG_HOME/pi2web-runner` on Linux and `~/Library/Application Support/pi2web-runner` on macOS.
A PC's sessions then show in the sidebar under its name and are led like local ones; the folder
picker offers its allowed folders, and the file tree and Git read them (read only). A session
whose PC is out of reach is marked and goes on there. A session can hand a task to a PC with the
tool `remote_task`, a workflow with the node "Remote agent"; both wait for the answer, also across
a disconnect. `remote_task` can also run in the background (or past its wait): the result then
arrives in the session as a report, also after a restart of Pi2Web.

Per PC, Settings › Remote chooses its LLM credentials: its own logins, or this orchestrator's
models, whose requests run in the orchestrator's pi (the keys stay there) and whose cost is shown
per PC and month. For a PC outside the LAN, Settings › Remote › WireGuard makes the orchestrator's
key and `p2w0.conf`; the system's WireGuard builds the tunnel:

```bash
pi2web-runner wireguard key            # on the PC: its public key for Settings › Remote
pi2web-runner wireguard setup p2w-wg:… # the PC's p2w0.conf from the peer's setup line
sudo wg-quick up ~/.config/pi2web-runner/p2w0.conf
```

Router setup (port forwarding, dynamic DNS, carrier-grade NAT) and Tailscale or Headscale instead
of Pi2Web's WireGuard: `docs/remote-tunnel.md`.

On a PC without the runner, `install-runner.sh` from Settings › Remote installs it (Node.js 22.21
or newer must be there; the script says how to get it on that system) and pairs it in one step; every script names one version and its SHA-256:

```bash
printf '%s\n' '<invitation>' | sh install-runner.sh --folder ~/projects   # installs, pairs, sets up the user service
pi2web-runner maintenance on                              # let the orchestrator update pi and the runner
```

With remote maintenance on (off from the pairing on, set only on the PC), Settings › Remote updates
the runner and pi and runs `pi list|install|update|remove` there. A new runner version starts on
trial and the old one comes back if it does not reach the orchestrator. With the switch off, the
card offers `update-runner.sh` and `update-pi.sh` to run on the PC by hand.

The protocol: `docs/remote-protocol.md`.

## License

MIT, see [LICENSE](LICENSE). Pi2Web builds on [agegr/pi-web](https://github.com/agegr/pi-web);
see [docs/PROVENANCE.md](docs/PROVENANCE.md).
