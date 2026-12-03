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
- `pi auth login` and `pi auth logout` compose the providers without
  extensions, so a provider an extension registers (pi's own llama.cpp
  included) answers `Unknown provider` to `pi auth login`; only the
  interactive `/login` reaches it. A client without pi's SDK cannot sign in
  to it at all. (`pi auth logout` still finds its stored credential by id.)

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
3. Both with the extensions pi would load in the folder it runs in (as
   `/login` does), or with a flag that loads them.

The same two as RPC commands (`get_auth_providers`, `login` with
`extension_ui_request`-style prompts) would serve RPC clients equally well.

## Until then

Pi2Web (T6.2) lists the providers through its bridge extension: the
extension context's `modelRegistry` answers names, sign-in methods and auth
status for the providers it can name (those with models, those extensions
registered, and the ids pi prints after `Unknown provider` plus those
`auth.json` holds). The login runs `pi auth login` in a pseudo-terminal
(`script`) and reads pi's English lines; a provider an extension registers
cannot sign in from Pi2Web, and the page says so.
