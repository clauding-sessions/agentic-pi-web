# @pi2web/web

Pi2Web's browser app: Pi Web's interface (components, hooks, client libraries,
design layer, workflow editor) on Vite and React instead of Next.js.

## Taken over from Pi Web

`src/components`, `src/hooks`, `src/lib` and `src/app` (stylesheets) are copies
of the files Pi Web's pages import, at the commit in
[`../../docs/PROVENANCE.md`](../../docs/PROVENANCE.md), with the same paths so the
`@/` imports stay as they were. Only these changes were made:

| Pi Web | Here |
| --- | --- |
| `next/navigation`, `next/link` | `src/lib/router.tsx`: the History API, same calls |
| `next/dynamic` | `src/lib/lazy-component.tsx` (`React.lazy` in `Suspense`) |
| `next/image` | `<img>` |
| `next/font/google` | `src/app/fonts.css` (Fontsource, self-hosted) |
| `app/layout.tsx`, `app/page.tsx`, `app/login`, `app/workflows` | `index.html`, `src/main.tsx`, `src/pages/` |
| `process.env.NEXT_PUBLIC_*` | `src/lib/versions.ts`; pi's version comes from `/api/status` |
| Type imports from pi packages | `src/lib/pi-sdk-types.ts` |
| `parseStreamingJson` from pi-ai | `src/lib/streaming-json.ts` |
| Server files imported only for types | the same paths, holding just those types |
| `lib/gfm-autolink-email-loader.cjs` | `build/gfm-autolink-email.ts` (Vite plugin) |

## Build

```bash
npm run build      # vite build, then build/check-legacy-syntax.ts
npm run typecheck
```

The build targets iOS Safari 16.2, as Pi Web did. Vite lowers class static
blocks; a RegExp lookbehind it cannot lower, so `build/check-legacy-syntax.ts`
fails the build when one reaches a chunk as a literal. `mdast-util-gfm-autolink-literal`
is pinned to 2.0.1 (root `overrides`): 2.1 adds lookbehinds the plugin does not rewrite.
