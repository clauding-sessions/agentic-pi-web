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
- Foreign HTML (session exports, file previews) is served with
  `Content-Security-Policy: sandbox`, so it cannot call the API. A session
  export may also load nothing from the network and cannot be framed.
- The file API serves only the folders pi sessions work in and folders the
  user chose, by real path; links out of them need the user's click. This
  bounds what the page reads by itself, not what a logged-in user can do
  (`docs/file-access.md`).
- Pi2Web's own git runs no hook, fsmonitor or filter a repository configures.
- Error responses never contain internal error text or stack traces.

The full threat model follows in `docs/threat-model.md`.
