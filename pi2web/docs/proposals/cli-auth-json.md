# Proposal for pi: machine-readable provider login

Draft of an issue for [earendil-works/pi](https://github.com/earendil-works/pi).
Pi2Web does not file it on its own; a maintainer of Pi2Web submits it.

## Problem

A client that runs pi as a child process (a web UI, an IDE) cannot offer
pi's `/login` without pi's SDK in its own process. With pi 1.7:

- `pi auth login <provider>` refuses to run without a terminal
  (`process.stdin.isTTY && process.stdout.isTTY`), for an API key
  (`--api-key`) as well as for an account sign-in. A client can drive it only
  through a pseudo-terminal and by parsing the human text it prints
  ("Open … and enter code: …", "Enter … API key: ", "Select 1-3: ").
- No command lists the providers one can log in to with what they offer: the
  display name, whether they sign in with an account (OAuth, device code),
  take an API key, or both, and whether a credential is stored and of which
  type. `pi auth login <unknown>` prints the ids in an error message;
  `pi auth check --provider <id> --json` answers for one provider at a time.
- RPC mode has no login command either.

`pi auth logout`, `pi auth check` and `pi auth print-api-key` already work
without a terminal.

## Proposal

1. `pi auth providers --json`: one JSON document listing every provider of
   the model runtime (extensions included) with `id`, `name`, `oauth`
   (`{ name }` or absent), `apiKeyLogin` (boolean), `status`
   (`ready | not_ready | invalid`), `credentialType` (`api_key | oauth` or
   absent) and `source` (where a configured key comes from).
2. `pi auth login <provider> --json`: the same flow as today, but events as
   JSON lines on stdout and answers as JSON lines on stdin, so no terminal is
   needed:

   ```json
   {"type":"auth_url","url":"https://…","instructions":"…"}
   {"type":"device_code","verificationUri":"https://…","userCode":"ABCD-1234"}
   {"type":"prompt","id":"p1","kind":"select|text|secret","message":"…","options":[{"id":"…","label":"…"}]}
   {"type":"done","credentialType":"oauth"}
   {"type":"error","message":"…"}
   ```

   An answer: `{"type":"answer","id":"p1","value":"…"}`. Closing stdin or
   SIGTERM cancels, as Esc does in `/login`.

The same two as RPC commands (`get_auth_providers`, `login` with
`extension_ui_request`-style prompts) would serve RPC clients equally well.

## Until then

Pi2Web's bridge extension (T7.1, T6.2) does it inside pi. The extension
context's `modelRegistry` answers names and auth status. `getProvider(id).auth`
runs the provider's own login, with its questions and events sent to the page.
The credential it returns is written to auth.json under pi's lock, the way
pi's `/login` stores it. A CLI or RPC command would let any client do the same
without an extension, and without writing pi's file itself.
