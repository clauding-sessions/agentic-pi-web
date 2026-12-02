# Proposal for pi: machine-readable MCP commands

Draft of an issue for [earendil-works/pi](https://github.com/earendil-works/pi).
Pi2Web does not file it on its own; a maintainer of Pi2Web submits it.

## Problem

A client that runs pi as a child process (a web UI, an IDE) manages MCP
servers through `pi mcp …`. With pi 1.7 these gaps remain (Pi2Web T6.5):

1. **Testing one server.** `pi mcp list --json` connects every enabled server
   of both files. There is no way to connect one entry, or an entry that is not
   saved yet. Pi2Web writes the entry alone into a private agent dir and runs
   `pi mcp list --json` there (`PI_CODING_AGENT_DIR`), with links to
   `mcp-auth.json`, `auth.json` and `models.json`. The OAuth refresh lock then
   lives in that temporary dir, not in the user's agent dir.
2. **What a test found.** The JSON names the tools only: no description, no
   annotations (`readOnlyHint`), no `serverInfo`, no stderr tail apart from
   what `error` carries after its first line.
3. **Sign-in without a terminal.** `pi mcp login` prints the authorization
   URL as text and accepts a pasted redirect URL only on a TTY; it always tries
   to open a browser on the machine it runs on. A client must parse
   "Sign in to MCP server … in your browser:" and forward a pasted address to
   pi's loopback callback itself; Pi2Web puts an `xdg-open`/`open` that does
   nothing first on pi's `PATH`.
4. **Changes besides add and remove.** Enabling, disabling, exposure and the
   project override ("Enable / Disable in this project") exist only in the
   TUI's `/mcp`; a client writes `mcp.json` itself.
5. **Session state.** RPC reports no MCP connection state of a running
   session, so a client cannot show what sessions see.

## Proposal

1. `pi mcp test <server> [-l] --json`, and `--config <file>` (or `--entry
   <json>`) for an unsaved entry: connect once, print `{ state, error,
   stderr, tools: [{ name, description, annotations, exposure }], resources,
   serverInfo }`.
2. `pi mcp login <server> --json --no-browser`: print JSON lines
   (`{ "type": "authorize", "url", "redirectUri" }`, `{ "type": "done" }`,
   `{ "type": "error", "message" }`) and read a pasted redirect URL as a JSON
   line on stdin, without a TTY.
3. `pi mcp enable|disable <server> [-l] [--project-override]` and
   `pi mcp exposure <server> <mode> [-l]`, with the edit semantics `/mcp` uses.
4. An RPC command `get_mcp_status` (and an event on change) with each server's
   state, tool count and error, as `/mcp` shows them.
