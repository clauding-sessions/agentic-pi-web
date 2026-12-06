# @pi2web/web

Pi2Web's browser app: Pi Web's interface (components, hooks, client libraries,
design layer, workflow editor) on Vite and React instead of Next.js.

## Taken over from Pi Web

`components`, `hooks`, `lib`, `app` (stylesheets) and `public` are copies
of the files Pi Web's pages import, at the commit in
[`../../docs/PROVENANCE.md`](../../docs/PROVENANCE.md), with the same paths so the
`@/` imports stay as they were. Only these changes were made:

| Pi Web | Here |
| --- | --- |
| `next/navigation`, `next/link` | `lib/navigation/router.ts` (the History API), `hooks/useRouter.ts`, `components/Link.tsx`: same calls |
| `next/dynamic` | `components/LazyComponent.tsx` (`React.lazy` in `Suspense`) |
| `next/image` | `<img>` |
| `next/font/google` | `app/fonts.css` and the font files in `app/fonts/` (SIL OFL) |
| `app/layout.tsx`, `app/page.tsx`, `app/login`, `app/workflows` | `index.html`, `app/main.tsx`, `app/pages/` |
| `process.env.NEXT_PUBLIC_*` | `lib/versions.ts`; pi's version comes from `/api/status` (`lib/api/status.ts`, `hooks/usePiVersion.ts`) |
| Type imports from pi packages | `lib/pi-sdk-types.ts` |
| `parseStreamingJson` from pi-ai | `lib/transcript/streaming-json.ts`, own code |
| Server files imported only for types | the same paths, holding just those types |
| `lib/gfm-autolink-email-loader.cjs` | `build/gfm-autolink-email.ts` (Vite plugin) |

## Tests

```bash
npm test           # Pi Web's browser-side tests, run as in Pi Web (node:test, jiti)
```

Which of Pi Web's tests are here, what changed in them, and where the others
go: [`../../docs/tests-takeover.md`](../../docs/tests-takeover.md). Six tests compile source excerpts with TypeScript 6, which prefixes `"use strict"`;
they drop it. Pi2Web has one TypeScript version for all packages.

## Build

```bash
npm run build      # vite build, then build/check-legacy-syntax.ts
npm run typecheck
```

The build targets iOS Safari 16.2, as Pi Web did. Vite lowers class static
blocks; a RegExp lookbehind it cannot lower, so `build/check-legacy-syntax.ts`
fails the build when one reaches a chunk as a literal. `mdast-util-gfm-autolink-literal`
is pinned to 2.0.1 (root `overrides`): 2.1 adds lookbehinds the plugin does not rewrite.
