# Threat model and security review

The security review of Pi2Web (T11.1, 2026-12-05): each finding of the review
of the old Pi Web (S1–S13, W1–W4) with how Pi2Web meets it, the tests that
show it, and what remains. The remote runners have their own model in
[threat-model-remote.md](threat-model-remote.md); its checklist (§8) was
worked through in the same review.

The review of the old code (REVIEW.md) is not in the repository. The finding
names below follow the plan (`docs/rewrite/PLAN.md` §4) and the code
comments that cite them.

## What Pi2Web protects

Pi2Web drives a coding agent that can read, write and execute as the user
who runs it. Whoever gets past the login can do the same: that is by design.
The review therefore asks one question: can anyone who is not logged in, or
any content (a web page, a repository, a transcript, a file, a workflow
payload, a remote PC), get the rights of the logged-in user, or more?

Trust boundaries: the browser (authenticated user) / the network; the server
/ pi and its extensions (child processes); the server / foreign content it
serves; the admin listener / the public workflow listener; the orchestrator /
remote PCs.

## How the review was done

- Every finding was traced to the code and to its tests.
- The bypass attempts were repeated live against the assembled program
  (`node src/main.ts` in its own process, over TCP): `e2e/security.test.ts`
  and, for the remote listeners, `e2e/security-remote.test.ts` (both in
  `npm run test:slow`).
- `npm audit`, with and without dev dependencies.

## Findings

| # | Rule | Implementation | Evidence | Status |
| --- | --- | --- | --- | --- |
| S1, S2 | A random token by default, a password optional; no network bind without authentication; guessing throttled; no start with a state folder others can read | `packages/server` (config, auth, throttle, request guard) | Live: no start on `0.0.0.0` with `P2W_AUTH=none`, with a short password or a group-readable state folder; the default token on `0.0.0.0`; odd paths (`//api`, `%2e%2e`, `%00`, upper case) never past the login; a token in the URL sets no cookie for a wrong token; forged cookies, wrong Basic refused; throttling ends in 429, also for the right password while blocked. Unit: `packages/server/src/*.test.ts` | Met. Docker fail closed belongs to the image (T11.2) |
| S1, S2 | One central request check: allowed `Host`, same-origin `Origin`/`Sec-Fetch-Site`, JSON only for writes | `packages/server/src/http.ts` | Live: foreign `Host` 403, cross-site `Origin` or `Sec-Fetch-Site` 403, `text/plain` POST 415 | Met |
| S3 | Exports and foreign HTML always with `Content-Security-Policy: sandbox` | headers, files and sessions modules | Live: an HTML file downloads as an attachment with `nosniff`, never as `text/html`; SVG with `default-src 'none'`; API answers with a sandbox CSP. Unit: `modules/sessions/src/controllers/export-routes.test.ts` | Met |
| S4 | A page CSP for the SPA | `packages/server/src/headers.ts` (`pageCsp`) | Live: the login page's CSP (`default-src 'self'`, `script-src 'self'` without `'unsafe-inline'`); unit: `packages/server` header tests | Met. Remote images are not loaded by the page (`img-src 'self' data: blob:`); a Markdown image or an image block from another server shows as a link that opens it in a new tab (T11.1/2, T14.14) |
| S5 | Git always hardened (`core.fsmonitor=false`, `hooksPath=/dev/null`, `--no-ext-diff --no-textconv`, the repository's filter drivers off) | `packages/files` git runner (T5.2, PLAN §8 E19) | Live: a repository with `core.fsmonitor`, a `clean` filter and `diff.external` that each touch a marker: status and diff touch none | Met |
| S6 | pi and its extensions only in child processes; the server secret is its own random key, not the password | `packages/pi-rpc`, `packages/server/src/secrets.ts` | Live: the session runs in a child process of the server | Met (W4: workflow plugins, below) |
| S7 | File access honest and simple: allowed roots, links resolved | `packages/files` (T5.1, PLAN §8 E18) | Live: listing outside, through a link out, `..` and encoded slashes refused; new folders through a link or into `.git` refused | Met. Found and fixed: an encoded slash in a path answered 500 on a server with the remote module (fixed in T11.1) |
| S8 | Exact versions, lockfile, `skills@<version>` with `--` | every `package.json`; `SKILLS_CLI = "skills@1.9.0"`; `--` before package names in `npm`/`skills` calls | `tools/exact-versions.test.ts` (new): no range in any `package.json` of the workspace, its plugins or examples | Met for the code. Actions per SHA and Dependabot come with the CI (T11.3) |
| S9 | Server key separate from the password, with rotation | `packages/server/src/secrets.ts`, `pi2web rotate-secrets` | Live: a cookie from before `rotate-secrets` is refused afterwards; the cookie is `HttpOnly`, `SameSite` and holds no password | Met |
| S10 | — | — | — | Not assignable: REVIEW.md is not in the repository and nothing else names S10; dropped (T11.1/1, decided 2026-12-06) |
| S11 | Short error texts, no internals | central error handler, `process-errors.ts` | Live: broken JSON, missing files, odd session ids, paths with markup: 4xx, under 300 characters, no stack, no server path, no `ENOENT`, nothing echoed | Met |
| S12 | Push only to known push services, over https | `modules/notify/src/services/push-endpoints.ts` | Live: a foreign host, `http`, user info, a port, an IP refused (400); FCM accepted | Met |
| S13 | A cleaned environment for child processes | `packages/server/src/child-env.ts`, `packages/workflows/src/command-env.ts` | Live: pi's environment holds no `P2W_`/`PI_WEB_` variable (except the bridge's own) and none of the server's secret values | Met |
| W1 | The public workflow listener is separate | `modules/workflows` (T9.4, PLAN §8 E41) | Live: on the public port no API, page, login or workflow route answers, credentials or not (404) | Met |
| W2 | Agent nodes behind public triggers read-only or chat-only by default | `packages/workflows` (T9.4) | `packages/workflows/src/**/*.test.mjs` (validation and run time) | Met |
| W3 | The Code node in its own process or clearly marked as trusted | JavaScript and Python: a process per run in the OS sandbox sessions use (bubblewrap, sandbox-exec): the system read-only, an empty folder of its own, no homes, pi or Pi2Web state, no network unless the node allows it (T14.10, PLAN §8 E67). Without a sandbox program: its own process, an environment without `P2W_*`, and a warning on the node | `code-actions.test.mjs`, "W3": code that leaves the `vm` context cannot read the state folder or the home, sees no `P2W_*`, reaches a local server only with "Network access" (both languages) | Met where bubblewrap or sandbox-exec runs; otherwise marked. The expression sandbox (`{{ }}`) held against every escape tried |
| W4 | Foreign workflow plugins in their own process or clearly marked as trusted | Every workflow plugin runs in one child process of the server, without Pi2Web's own variables; the server holds proxies, and each call back is bound to an open call and checked (T14.9, PLAN §8 E66). Installing a package is still the trust decision: the process separates failures, it is no sandbox | `packages/workflows/src/plugins/process/*.test.ts`: a crash, an endless loop and a stuck synchronous call end only the plugin process, which starts again and activates its triggers again; `P2W_*` is absent there | Met (process); same user, files and network |

## Fixed in this review

- **Remote module, 500 on an encoded slash.** With the remote
  module loaded, `GET /api/files/<dir>%2f..%2f<x>` answered 500: the remote
  routes run before the local file routes and let the path error escape.
  Now they answer the file layer's own status (403), as the local routes do.
  Test: `modules/remote/src/remote.test.ts`; live in `e2e/security.test.ts`.
- **T11.1/3, Code node (W3).** The JavaScript fields carry the same notice as
  Python's. A test shows that the `vm` context is no boundary, so the notice
  stays true if the runner changes.
- **T11.1/4, the runner as root.** `pi2web-runner pair` and `start` refuse to
  run as root unless `P2W_RUNNER_ALLOW_ROOT=1` (as the install scripts do);
  as root, the orchestrator's sessions and maintenance scripts would have run
  as root.
- **S8 test.** `tools/exact-versions.test.ts` keeps every `package.json`
  on exact versions.
- **Dependencies.** `typescript-eslint` 8.74.0 and `minimatch` 11.0.10 (dev):
  the high and moderate findings of `npm audit` are gone.

## Fixed in the follow-up review

The whole-code review before packaging (2026-12-05) found two more:

- **Open redirect after the token login.** `GET //evil.example/?token=<valid>`
  set the cookie and redirected to `//evil.example/`, another site. The
  redirect now keeps one leading slash. Test: `packages/server/src/app.test.ts`.
- **Remote folder check without the JSON content type.** The remote
  module's `POST /api/cwd/validate` read any body; it now refuses one that is
  not `application/json` with 415, as `readJson` does everywhere else.
  Test: `modules/remote/src/remote.test.ts`.

## Remote runners

All points of [threat-model-remote.md](threat-model-remote.md) §8 are
checked there, with evidence. Live (`e2e/security-remote.test.ts`): the
listeners refuse `0.0.0.0`, `::`, public addresses and names; the pairing
listener is closed without an invitation and closes again after five wrong
codes; the code is not kept or shown; an invitation is single use; the
verification codes match on both ends. In the TLS handshake: no
certificate, another CA, an expired certificate, an unknown device, the
listener's own certificate, TLS 1.2 and a revoked device get no byte. From a
paired device: an oversized frame header closes the connection before the
body; another major version gets `refuse`/`version`; an unknown field gets
`refuse`/`protocol_error`. Key files are private (no group or other bits),
the audit holds every step, the server's output no code or key. Across real
networks (WireGuard, sandbox, maintenance, model proxy): `e2e/remote.test.ts`
(T12.8).

## npm audit

`npm audit` and `npm audit --omit=dev`: no findings. The 5 low ones of
T11.1 had one cause, KaTeX before 0.18.2 (GHSA-238p-pmpm-9mq7: an existing
prototype pollution can bypass `trust`), pulled in by `rehype-katex`,
`remark-math` and `mermaid`; an override gives all of them KaTeX 0.18.10
without a Mermaid major (T11.1/5, T14.14; `dependencies.md`).

## Remaining risks

- Whoever is logged in has the agent's rights, and the Code node's and
  plugins' too: Pi2Web is a single-user tool.
- Prompt injection through content the agent reads is not solved in general;
  the defaults (read-only agents behind public triggers, approvals and the
  sandbox on remote PCs) limit what follows from it.
- W4: a workflow plugin runs in its own process, but as the same user with the same files and network (T14.9).
- Login cookies are signed, not stored: logging out deletes the browser's
  cookie, but a copied cookie stays valid until it expires (30 days).
  `pi2web rotate-secrets` (or a new password) ends every session at once.
- One login throttle for every caller (`AuthThrottle`): whoever reaches the
  admin port can keep the operator's next attempt waiting up to a minute.
  That is the price of having no trustworthy client address to key on.
