# Contributing

Thanks for helping. Pi2Web aims to stay as small and readable as pi itself.

## Ground rules

- **pi stays pi.** Pi2Web controls the system `pi` over its documented RPC
  protocol, CLI and files. No imports of pi internals. If something is missing
  in pi, prefer a small change upstream or a pi extension in `packages/bridge`.
- **Extensions behave as in the terminal.** Never add web-only options to the
  extension API.
- **Layers.** Every file is a controller, service, model or view, and its
  folder says which ([docs/architecture.md](docs/architecture.md)). Only
  controllers speak HTTP; services hold the logic; models hold data.
- **Small files.** Source files stay under 400 lines (`npm run loc`).
- **Modules are independent.** A module under `modules/` may import from
  `packages/*`, never from another module.
- **Validate every boundary.** Each route has a Zod schema for its input.
  Error responses carry a short message, never `String(error)` or a stack.
- **Comments explain why**, not what.

## Workflow

```bash
cd pi2web
npm install
npm run check
```

- Tests use `node:test` and live next to the code as `*.test.ts`.
- Keep commits focused; describe the reason in the message.
- Security-relevant changes need a test that shows the attack fails.

## Reporting security issues

See [SECURITY.md](SECURITY.md).
