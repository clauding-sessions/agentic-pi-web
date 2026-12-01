# Proposal for pi: argument completions in RPC mode

Draft of an issue for [earendil-works/pi](https://github.com/earendil-works/pi).
Pi2Web does not file it on its own; a maintainer of Pi2Web submits it.

## Problem

An extension command can complete its arguments in the TUI:
`pi.registerCommand(name, { getArgumentCompletions(prefix) { … } })`
([Extensions › registerCommand](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/extensions.md)).
RPC clients cannot offer the same: `get_commands` lists the commands without
their completions, and no command asks for them. Nor can another extension:
`pi.getCommands()` returns the same entries, without the function.

So a web or IDE client shows `/deploy ` and then nothing, where the TUI lists
`production`, `staging`, … as the user types.

## Proposal

One RPC command, answered by the command's own `getArgumentCompletions`:

```json
{"id": "req-1", "type": "get_argument_completions", "name": "deploy", "prefix": "pr"}
```

```json
{
  "id": "req-1",
  "type": "response",
  "command": "get_argument_completions",
  "success": true,
  "data": [{"value": "production", "label": "production", "description": "Live servers"}]
}
```

- `data` is the function's result as the TUI receives it (`AutocompleteItem[]`),
  awaited when it returns a promise; `null` when the command has no
  completions or returned `null`.
- An unknown command name fails like other unknown targets
  (`success: false`, `error`).
- A completion that throws fails the request with its message; pi stays up.
- Prompt templates and skills have no argument completions: `null`.

`get_commands` could also say which commands complete their arguments
(`"argumentCompletions": true`), so a client asks only for those.

## Why it belongs in pi

The completions are functions in the extension; only pi can call them. The
TUI already does, so the change exposes an existing capability without new
extension API.
