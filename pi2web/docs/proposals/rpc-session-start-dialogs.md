# Bug report for pi: a dialog in `session_start` cannot be answered in RPC mode

Draft of an issue for [earendil-works/pi](https://github.com/earendil-works/pi).
Pi2Web does not file it on its own; a maintainer of Pi2Web submits it.

## What happens

pi 1.7.0, `pi --mode rpc`, with an extension like:

```ts
export default function (pi) {
  pi.on("session_start", async (_event, ctx) => {
    const ok = await ctx.ui.confirm("Trust?", "asked at start");
    ctx.ui.notify(`trusted ${ok}`, "info");
  });
}
```

1. pi writes the `extension_ui_request` (`method: "confirm"`).
2. It answers no command (`get_state` stays unanswered): stdin is not read yet.
3. The client's `extension_ui_response` never reaches the dialog; pi exits
   with code 0 instead, and the session never starts.

## Why

`runRpcMode` attaches the stdin reader (`attachJsonlLineReader`) only after
`rebindSession()`, whose `bindExtensions()` runs the `session_start`
handlers. A dialog asked there waits for a response that only that reader
could deliver. Dialogs asked later (`new_session`, `fork`, a command) work.

## Expected

A `session_start` dialog behaves as in the TUI: the client shows it, answers
it, and the session starts. Commands sent meanwhile wait, as they do today.

## Suggested fix

Attach the reader before binding the extensions, and let it route
`extension_ui_response` at once while it holds other commands until startup
is done (or until `inputReady`). Projects that ask for trust on
`session_start` are the common case.

## Pi2Web until then

The server fails such a start at once and says why ("An extension asks a
question while the session starts …"); a dialog with a `timeout` resolves
itself in pi and is waited for.
