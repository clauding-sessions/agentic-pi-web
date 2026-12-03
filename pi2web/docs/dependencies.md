# Dependencies

Every package Pi2Web declares, and why. Rule: as few as possible. A new
package needs a reason here; what a few lines of our own code can do does not
get a package. Versions are exact; `package-lock.json` holds the whole tree.

## Server (`packages/server`, `packages/pi-rpc`, `packages/bridge`, `modules/*`)

| Package | Why |
| --- | --- |
| `hono`, `@hono/node-server` | HTTP server (plan: Hono replaces Next's API routes) |
| `zod` | Schema at every boundary (plan) |
| `js-yaml` | `modules/settings`: a skill's YAML frontmatter, read and edited line by line (Pi Web's code; the web app already ships it) |
| `mammoth` (`modules/files`) | The DOCX preview (T5.1, decided with the user 2026-12-01): Word's format is a ZIP of XML that only a real converter turns into readable HTML. Taken over from Pi Web at its version; used without access to files the document links to, images inlined, the page served with `default-src 'none'`. Brings `jszip`, `@xmldom/xmldom`, `lop`, `bluebird`, `underscore`, `xmlbuilder` and a few small ones |

pi itself is not a dependency: Pi2Web runs the `pi` installed on the system.
The bridge extension (`packages/bridge/src/extension.ts`) runs inside pi and
imports nothing but Node built-ins and its own files; `zod` is used only by its
server end.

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
`lib/markdown.ts`; already in the tree under `react-markdown`, declared so the
imports do not rely on hoisting), `jiti` (the taken-over tests load TypeScript
with it).

Not packages, on purpose:

- Fonts: the five font files Pi Web loaded through `next/font` lie in
  `app/fonts/` with their licenses.
- `parseStreamingJson` (pi-ai, with `partial-json`): own code in
  `lib/streaming-json.ts`.
- pi's types: written out in `lib/pi-sdk-types.ts`.
- Routing: `lib/router.tsx` on the History API instead of a router package.

## Tooling (repository root of Pi2Web)

`typescript` (one version, 6.0.3, for every package), `eslint`, `@eslint/js`,
`typescript-eslint`, `@types/node`.

## Version pin (`overrides`)

`mdast-util-gfm-autolink-literal` is no package of ours: `remark-gfm` uses it
to turn bare URLs and e-mail addresses into links. Its 2.1 release adds RegExp
lookbehinds, which iOS Safari before 16.4 cannot parse, and the app would be a
blank page there. The override keeps 2.0.1, the version Pi Web ships, whose one
lookbehind `build/gfm-autolink-email.ts` rewrites. If Pi2Web drops iOS 16.2,
both the pin and the plugin go.
