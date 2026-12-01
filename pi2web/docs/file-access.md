# File access: what the allowed folders mean (S7)

The explorer, the file viewer, uploads and the composer's `@` list reach the
disk through `/api/files/*` and `/api/file-index`. Both answer only inside the
**allowed folders**. This page says honestly what that boundary is and what it
is not. Code: `packages/files` (the rules, reused by the remote runner),
`modules/files` (the routes).

## What is allowed

1. **Every folder pi has a session in**, and that folder's project root (the
   main checkout its worktrees share). Taken from pi's session files through the
   same catalog as the sidebar, plus sessions pi runs but has not written yet.
2. **Folders the operator chose in this server run**: a linked folder's target
   after a click on "Allow" in the explorer (and, with T5.4, a folder picked for
   a new session). These last until the server stops; nothing is stored.
3. **Read-only, one file at a time:** a file outside the folders that the
   session the viewer came from names by its exact path (a screenshot the agent
   saved to `/tmp`). Only text written by the user, the model and pi's own coding
   tools counts; results of MCP servers, code mode and third-party extensions
   relay text a remote party controls and authorize nothing. Never a listing,
   never a write.

A path is checked twice: as asked (absolute, no `..` segment, inside a folder)
and as its real path once links are resolved (inside a folder's real path). A
link in a project that leads outside it is listed with its target, but nothing
beneath it opens until the operator allows that target. Reads open the real
path without following a link at the last step, and only a regular file.
Writes (upload, new folder, move, delete) always handle an entry by name inside
its real parent: a link is moved or deleted itself, never followed. `.git` (in
any case and with trailing dots) cannot be written, and a folder that holds a
project belongs to the sidebar, not to the explorer.

## What it is not

- **No boundary for pi.** pi runs as the same user. Its `bash`, `read` and
  `write` tools reach everything that user can; the allowed folders do not
  limit them. Only the sandbox (T8.1) does.
- **No boundary against whoever is logged in.** The web UI controls pi; anyone
  who can use it can ask pi to read any file. The allowed folders are not an
  access control between people.

## What it is for

- **Content cannot widen the browser's reach on its own.** A cloned repository
  with a link to `~` or `/`, a path in a transcript or an extension's output,
  a crafted link the operator clicks: none of them make the file routes serve a
  file outside the folders without the operator's explicit choice.
- **The explorer shows the project, not the disk.** It is the scope the UI is
  built around, so a mistake (a wrong path, a stray link) stays inside it.
- **The remote runner reuses it as a real limit for the file routes** (PLAN
  §7.4.7): a remote PC's list of allowed folders bounds what the orchestrator
  browses there. The same caveat applies: it does not bound the agent without
  the sandbox.

## Simplified compared with Pi Web

- Linux and macOS only: one path form; Windows drives, UNC paths, junctions and
  case-folding are gone.
- The roots, the chosen folders and the cache are one object (`FileRoots`)
  owned by the module, not three globals.
- A refusal is a `FileError` with a status and a short text; errno messages and
  server paths never reach the browser (B8).
