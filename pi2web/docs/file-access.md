# File access

How the file API (`/api/files/…`, `/api/file-index`) decides what it may
read and write, and what that protects. Code: `packages/file-access`
(shared with the remote runner), `modules/files` (the routes),
`packages/git` (every git command).

## What the allowed folders mean

The file API reads and writes only inside **allowed folders**:

- every folder a pi session works in (from pi's session files, and sessions
  pi runs that have no file yet), and the main folder of its project;
- what the user chose while the server runs: a folder picked as a project,
  a worktree, the target of a directory link the user allowed.

The folder picker (`/api/cwd/browse`) is how a folder is reached the first
time: it lists the subfolder names of any folder the server's user can read,
never files or their contents. Selecting one (`/api/cwd/validate`) adds it.

This is **not a wall against the logged-in user.** Whoever is logged in can
pick any folder as a project, and pi runs any command they ask for. The list
keeps what the *page* reads by itself to the folders the user works in, so
content cannot widen it without the user's click:

- a directory link committed to a repository (to `~/.ssh`, to `/`) is listed
  with its target, but nothing below it is served until the user allows it;
  a link to a folder holding the project or the home folder asks first;
- a path in a transcript or a model's Markdown is served only if it lies in an
  allowed folder, or the session itself names exactly that path (below).

With the session sandbox (T8.1) the folders also stay where the agent's
sandbox ends: Pi2Web's own file API runs outside it.

## The check

One function decides (`FileRoots.locate`): the path must be absolute, without
a NUL and without a `..` segment, and its **real path** (links resolved) must
lie inside the real path of an allowed folder. Only the canonical answer
counts: a link may lead out of a folder, or from one folder into another. A
path that does not exist yet is placed by its nearest existing folder. The
URL's segments are decoded one by one; a segment that decodes to `/` is
refused, since it would smuggle a `..` back in.

What the listing hides (`node_modules`, Git-ignored entries, …) is visibility,
not access: hidden entries stay readable by path. `.git` and `.DS_Store` are
never listed.

## Reading a file outside the folders

A chat link to a file outside the allowed folders (a file pi wrote to `/tmp`)
opens when the link's session names that exact path in its transcript:
`?sessionId=` on a read, never on a listing. Not every text counts. Left out:
system messages, the codemode script store, `context_edit` replacements, and
the results of tools other than pi's coding tools and the subagent tools,
since MCP, codemode and extension tools relay text a remote party controls.

## Writes

New folder, rename, move, delete and uploads:

- the target folder passes the same check, and neither it nor any segment
  below the project is `.git` (also `.GIT`, `.git.`);
- an entry is handled by name inside its real parent: a link is moved or
  deleted itself, never what it points to; a folder that is or holds an
  allowed folder (the project, a worktree) is refused;
- a move never replaces, and across disks it is refused, not copied;
- an upload's folders are created one segment at a time and a segment that
  is a file or a link is refused, so a link in the project never sends a
  write outside; new files are written `wx`, a replaced file goes through a
  private staging folder and keeps its mode;
- one upload totals at most 100 MB and 10,000 files.

Delete has no trash. Errors are short and never carry a server path.

## Documents in our origin

Files are served as their type with `nosniff`. Two kinds are framed by the
viewer and get their own policy:

- SVG and the DOCX preview: `default-src 'none'; img-src data:;
  style-src 'unsafe-inline'; …; sandbox; frame-ancestors 'self'`: no script,
  no request, an opaque origin.
- PDF: `frame-ancestors 'self'` only, since the browser's PDF viewer does not
  run in a sandbox. It runs no script in our origin.

HTML files are never served as a page: the viewer previews them from their
text in a `sandbox="allow-scripts"` frame without `allow-same-origin`.

## Git

Every git command in a project folder goes through `runGit()`. Pi2Web's git
runs outside any session sandbox while the folder is the agent's, so nothing
the repository configures may run:

- `core.fsmonitor=false`, `core.hooksPath=/dev/null`;
- the clean, smudge and process filters the repository's own config defines
  (with its includes) are switched off by name, through `--config-env`
  (a driver's name may contain `=`); the user's own global filters, such as
  Git LFS, stay;
- submodules are not entered; diffs take `--no-ext-diff --no-textconv`;
- no shell, arguments as an array; the environment drops Pi2Web's settings
  and every `GIT_*` variable; read-only commands take no optional locks.

Through it run the changes view (`/api/git/status`), a file's diff
(`/api/git/diff`), the worktrees (`/api/worktrees`; `worktree add` would run
post-checkout and smudge filters), what the tree hides (`check-ignore`,
`ls-files`) and the `@` index (`ls-files`). The project's own fsmonitor
does not run either, unlike in Pi Web: on a large repository the changes
view may be slower, which is the price of running nothing the folder says.

`packages/git/src/run.test.ts` plants a working fsmonitor, filters (one named
with `=`, one from an included file) and a hook, and shows that none runs;
`src/git-routes.test.ts` does the same through every route that runs git.
