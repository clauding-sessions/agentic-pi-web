# Pi2Web (P2W)

A secure, auditable web UI for the [pi coding agent](https://github.com/earendil-works/pi) you already have installed.

> **Status: under construction.** Pi2Web is being rebuilt in this folder next to the
> current app. It is not usable yet. Progress: [`../docs/rewrite/TASKS.md`](../docs/rewrite/TASKS.md).

## What makes it different

- **Your pi, unmodified.** Each session runs the system `pi` as its own process
  (`pi --mode rpc`). `pi update` takes effect in the browser immediately; there is
  no bundled copy of pi.
- **Process isolation.** A hung extension stops one session, not the server, and
  extension code never sees the server's secrets.
- **Secure by default.** A random access token from the first start, optional
  password, no network binding without authentication, fail closed.
- **Tool approval** (planned): allow, ask or deny per tool and command pattern.
- **Optional OS sandbox** (planned): bubblewrap on Linux, `sandbox-exec` on macOS.
- **Workflows** (planned): a visual workflow editor with pi as an agent node.
- **Small code.** Every source file stays under 400 lines; CI enforces it.

## Requirements

- Linux or macOS
- Node.js 22.19 or newer
- `pi` on your `PATH` (or set `P2W_PI_BIN`)

## Development

```bash
cd pi2web
npm install
npm run check   # typecheck, lint, line budget, tests
```

Node runs the TypeScript sources directly (type stripping), so there is no build
step during development.

## Layout

```
packages/
  pi-rpc/    JSONL client for `pi --mode rpc`
  server/    Hono server: auth, security headers, SSE, process manager
  web/       Vite + React single-page app
  bridge/    pi extension for features RPC lacks (tree navigation, subagents, approvals)
modules/     One folder per feature area: routes, service, schemas, tests
```

## License

MIT, see [LICENSE](LICENSE). Pi2Web builds on [agegr/pi-web](https://github.com/agegr/pi-web);
see [docs/PROVENANCE.md](docs/PROVENANCE.md).
