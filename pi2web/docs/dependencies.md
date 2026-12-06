# Dependencies

Every package Pi2Web declares, and why. Rule: as few as possible. A new
package needs a reason here; what a few lines of our own code can do does not
get a package. Versions are exact; `package-lock.json` holds the whole tree.

## Server and runner (`packages/server`, `packages/pi-rpc`, `packages/remote-protocol`, `packages/remote-tls`, `packages/runner`, `packages/permissions`, `modules/*`)

| Package | Why |
| --- | --- |
| `hono`, `@hono/node-server` | HTTP server (plan: Hono replaces Next's API routes) |
| `zod` | Schema at every boundary (plan) |
| `js-yaml` | `modules/settings`, `modules/subagents`: the YAML frontmatter of a skill or an agent profile, read and edited line by line (Pi Web's code; the web app already ships it) |
| `mammoth` (`modules/files`) | The DOCX preview (T5.1, decided with the user 2026-12-01): Word's format is a ZIP of XML that only a real converter turns into readable HTML. Taken over from Pi Web at its version; used without access to files the document links to, images inlined, the page served with `default-src 'none'`. Brings `jszip`, `@xmldom/xmldom`, `lop`, `bluebird`, `underscore`, `xmlbuilder` and a few small ones |

Not taken over: `web-push` (Pi Web's push sender). `modules/notify` encrypts and
signs with `node:crypto` (RFC 8291 aes128gcm, RFC 8292 VAPID, about 150 lines,
tested against the RFC's own vector), since the package brings `http_ece`,
`asn1.js`, `jws` and `https-proxy-agent` for that.

Remote runners (Phase 12) need neither `ws` nor an X.509 library: the
transport is `node:tls` with our own length framing (decision Q1), and
`packages/remote-tls` writes its few certificates with a DER writer of about
70 lines. OpenSSL verifies everything it writes. `packages/runner` adds no
package: besides `zod` it uses only Pi2Web's own packages (bridge, files,
permissions, pi-rpc, remote-protocol, remote-tls, session-files).

pi itself is not a dependency: Pi2Web runs the `pi` installed on the system.

## Workflow engine (`packages/workflows`)

Taken over from Pi Web at its versions, with the nodes that need them (T9.1):

| Package | Why |
| --- | --- |
| `acorn` | Expressions (`expressions/parse.ts`): parses `{{ … }}` JavaScript so the sandbox can refuse what it does not allow before it runs |
| `jmespath` | The `$jmespath()` expression helper (n8n compatibility) |
| `luxon` | `DateTime` in expressions, the Date & Time and If/Filter nodes, schedule time zones |
| `croner` | Cron rules of the Schedule Trigger (time zones, next run) |
| `fast-xml-parser` | The XML node; the sheets inside XLSX/ODS files |
| `fflate` | The Compression node; XLSX/ODS are ZIP files |
| `marked`, `turndown` | The Markdown node in both directions |
| `node-html-parser` | The HTML node (extract by CSS selector) |
| `zod` | Workflow file schema (replaces Pi Web's `typebox`) |

Types only: `@types/jmespath`, `@types/luxon`, `@types/turndown`.

Dropped from Pi Web, on purpose: `typebox` (Zod, already a dependency),
`proper-lockfile` (`triggers/lock.ts`: an mkdir lock with a stale age and a
heartbeat, ~60 lines), `jiti` (static imports; Node strips the types).

## Web app (`packages/web`)

Runtime packages, all taken over from Pi Web with the code that uses them:
`react`, `react-dom`, `react-markdown`, `remark-gfm`, `remark-math`,
`remark-frontmatter`, `remark-cjk-friendly`, `rehype-katex`, `rehype-raw`,
`rehype-sanitize`, `katex`, `mermaid`, `react-syntax-highlighter`, `ansi_up`,
`js-yaml`, `@xyflow/react`.

Build tools:

| Package | Why |
| --- | --- |
| `vite`, `@vitejs/plugin-react` | Build and dev server (plan: Vite replaces Next) |
| `tailwindcss`, `@tailwindcss/vite` | Pi Web's stylesheets use Tailwind; the Vite plugin replaces its PostCSS plugin |

Types and test tools from Pi Web: `@types/react`, `@types/react-dom`,
`@types/react-syntax-highlighter`, `@types/js-yaml`, `@types/mdast`,
`@types/hast`, `unified`, `micromark-util-types` (type imports in
`lib/markdown/`; already in the tree under `react-markdown`, declared so the
imports do not rely on hoisting), `jiti` (the taken-over tests load TypeScript
with it).

Not packages, on purpose:

- Fonts: the five font files Pi Web loaded through `next/font` lie in
  `app/fonts/` with their licenses.
- `parseStreamingJson` (pi-ai, with `partial-json`): own code in
  `lib/transcript/streaming-json.ts`.
- pi's types: written out in `lib/pi-sdk-types.ts`.
- Routing: `lib/navigation/router.ts` on the History API instead of a router package (hooks in `hooks/useRouter.ts`).

## Tooling (repository root of Pi2Web)

`typescript` (one version, 6.0.3, for every package), `eslint`, `@eslint/js`,
`typescript-eslint`, `@types/node`.

## Version pins (`overrides`)

`mdast-util-gfm-autolink-literal` is no package of ours: `remark-gfm` uses it
to turn bare URLs and e-mail addresses into links. Its 2.1 release adds RegExp
lookbehinds, which iOS Safari before 16.4 cannot parse, and the app would be a
blank page there. The override keeps 2.0.1, the version Pi Web ships, whose one
lookbehind `build/gfm-autolink-email.ts` rewrites. If Pi2Web drops iOS 16.2,
both the pin and the plugin go.

`katex` is ours (`packages/web`), and `rehype-katex`, `remark-math`
(`micromark-extension-math`) and `mermaid` ask for `^0.16`. Before 0.18.2
KaTeX has GHSA-238p-pmpm-9mq7 (an existing prototype pollution can bypass
`trust`). The override gives all of them 0.18.10 (T14.14): 0.18 only prefixes
KaTeX's inner CSS classes, and the app's styles name only the outer `.katex`
and `.katex-display`. 0.18.11 is deprecated on npm (it was 0.19.0 published as
a patch); 0.19 reports missing glyph metrics through `strict`. Once the three
ask for 0.18 or later themselves, the override goes.
