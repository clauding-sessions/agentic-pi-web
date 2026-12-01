# Proposal for pi: `ctx.ui.custom()` in RPC mode

Draft of an issue for [earendil-works/pi](https://github.com/earendil-works/pi).
Pi2Web does not file it on its own; a maintainer of Pi2Web submits it.

## Problem

In `--mode rpc`, `ctx.ui.custom()` returns `undefined`
([RPC Extension UI › Limitations](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/rpc-extension-ui.md)).
Extensions that build their own screen (pickers, multi-step forms, progress
views) therefore show nothing in any RPC client. Extensions that check
`ctx.mode === "tui"` fall back to dialogs; the others silently do nothing.

Every RPC client has this gap: IDE integrations, web UIs, other language
bindings. A client cannot fill it, because pi itself answers `custom()`.

## Proposal

Let pi host the component in RPC mode as it does in the TUI, and send its
rendered lines to the client. The client shows the lines as text and forwards
key input. The component code, the keybindings and `done()` stay unchanged,
so an extension works the same in both modes.

### Requests from pi

When `custom()` mounts a component, and again after every render the component
requests (`tui.requestRender()`, or after it handled input):

```json
{
  "type": "extension_ui_request",
  "id": "uuid-10",
  "method": "custom",
  "lines": ["┌ Pick a color ┐", "│ > red        │", "│   green      │", "└──────────────┘"],
  "width": 92,
  "overlay": false
}
```

- `lines` are ANSI-styled lines, rendered at `width` columns.
- `width` is the overlay width the extension asked for, or a default (80).
- `overlay` says whether the extension asked for an overlay, so the client can
  float it instead of replacing the editor.
- Repeated requests with the same `id` replace the previous lines.

When the component calls `done(value)`, or the client cancels it:

```json
{ "type": "extension_ui_request", "id": "uuid-10", "method": "custom", "closed": true }
```

### Input from the client

Key input, encoded as terminal input sequences (the same strings the TUI
passes to `handleInput()`):

```json
{ "type": "extension_ui_input", "id": "uuid-10", "data": "\u001b[B" }
```

Cancel (the extension's `custom()` promise resolves with `undefined`):

```json
{ "type": "extension_ui_response", "id": "uuid-10", "cancelled": true }
```

Optionally, a resize:

```json
{ "type": "extension_ui_input", "id": "uuid-10", "columns": 120 }
```

### Behaviour

- The headless TUI passed to the factory reports the requested width and has
  no terminal; `requestRender()` triggers a new `lines` request.
- `ui_prompt_start` / `ui_prompt_end` fire around the component as in the TUI,
  and the `blocked` option is passed through on the request (`"blocked":
  {"kind": "question", "message": "Pick a color"}`), so clients can show pi
  as waiting for the user.
- A render that throws closes the component and emits `extension_error`, as
  other extension errors do.
- Clients that do not know `method: "custom"` ignore it, as they ignore other
  unknown requests today. To keep old clients from blocking forever, pi could
  enable this only when the client opts in (for example a
  `set_client_capabilities` command with `{"customUi": true}`); without the
  opt-in, `custom()` keeps returning `undefined`.

## Prior art

[agegr/pi-web](https://github.com/agegr/pi-web) hosts `custom()` components this
way in-process (`requestExtensionCustomUi` in `lib/rpc-manager.ts`): a headless
TUI, `lines` re-sent on every render, `extension_ui_input` for keys, `closed`
when done. Users of that UI rely on it; moving such a UI onto `pi --mode rpc`
loses it.
