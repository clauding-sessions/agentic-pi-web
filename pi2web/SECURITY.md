# Security Policy

Pi2Web drives a coding agent that can read, write and execute on your machine.
Anyone who can use the web UI can do the same. We treat every bypass of
authentication, origin checks or isolation as a vulnerability.

## Reporting a vulnerability

Please report privately through GitHub's
[private vulnerability reporting](https://docs.github.com/en/code-security/security-advisories/guidance-on-reporting-and-writing-information-about-vulnerabilities/privately-reporting-a-security-vulnerability)
on this repository. Do not open a public issue.

Include the version, your platform, and steps to reproduce. We aim to confirm
receipt within 3 days and to publish a fix or mitigation within 30 days.

## Supported versions

Only the latest release receives security fixes.

## Security model (summary)

- The server binds to `127.0.0.1` by default and requires a token or password.
  It refuses to bind to a network address without authentication.
- Every request passes one central check: allowed `Host`, same-origin
  `Origin`/`Sec-Fetch-Site`, and authentication.
- Each pi session runs in its own child process with a cleaned environment;
  server secrets are never passed to pi or its extensions.
- The bridge extension Pi2Web loads into each pi talks to the server over a
  Unix socket in a folder only the user can open, with a secret per process
  that dies with the process. The bridge removes the secret from pi's
  environment before any tool runs; what it sends is trusted no more than
  pi's RPC output.
- Foreign HTML (session exports, file previews) is served with
  `Content-Security-Policy: sandbox`, so it cannot call the API. A session
  export may also load nothing from the network and cannot be framed.
- File access (`/api/files`) is limited to a working area: the folders of
  pi's sessions and their projects, and folders the user chose. That keeps the
  explorer and its writes inside the projects in use; it is not a boundary
  against the logged-in user, who can run pi (and so bash) in any folder.
  Single files elsewhere are readable by path. An SVG or a DOCX preview opened
  as a document may run and load nothing.
- Git runs hardened: no fsmonitor, hooks, filter drivers of the repository,
  diff drivers or textconv, and no `GIT_*` variable that redirects it. A
  remote is asked from outside any repository, over network protocols only,
  so a clone's `core.sshCommand` or credential helper never runs. A
  repository's own config makes Pi2Web run nothing.
- Programs Pi2Web starts (pi, git, npm, the skills CLI) never see `P2W_*`
  variables, and run in their own process group, stopped as a whole.
- Error responses never contain internal error text or stack traces.

The full threat model follows in `docs/threat-model.md`.
