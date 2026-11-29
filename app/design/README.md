# Design layer

This fork's look ("warm and calm": pi-web × Filament × Claude Desktop) lives in
this folder. Upstream's stylesheets stay untouched; `app/layout.tsx` imports
`index.css` after them, so these rules restyle what is already there.

| File | What it covers |
| --- | --- |
| `tokens.css` | Light ("paper") and Dark ("graphite") palettes, radii, shadows, motion; derived tokens for the other 12 themes |
| `typography.css` | Inter for the UI, Source Serif 4 for headings, brand and welcome screen |
| `base.css` | Focus ring, selection, scrollbars, icon stroke, reduced motion |
| `shell.css` | Window, top bar (icon-only actions, stats capsule), right panel, tabs |
| `sidebar.css` | Header, New, session rows, files section, footer |
| `transcript.css` | Markdown rhythm, user bubble, reply meta, thinking, tool calls, code, tables |
| `composer.css` | The composer card, Send, popovers |
| `overlays.css` | Notices, dialogs, terminal header, settings |

## Rules

- **Components only get hooks.** A component change is limited to a `pw-*`
  class or a `data-*` state attribute on an existing element. No handlers,
  state, markup order or props change, so upstream merges stay trivial.
- **Inline styles are overridden here**, with `!important` where upstream
  sets them inline. Dynamic values (heights, positions, `display` toggles)
  are left alone.
- **Colors come from tokens.** Raw colors belong in `tokens.css` only.
- **Contrast:** `--text-dim` stays ≥ 4.5:1 on `--bg`, `--bg-panel`,
  `--bg-card` and `--user-bg` in Light and Dark. Check new values before
  changing them.

## Hooks used by the CSS

| Hook | Element |
| --- | --- |
| `pw-main`, `pw-topbar`, `pw-topbar-row`, `pw-stats`, `pw-sidebar-footer`, `pw-panel-head` | `components/AppShell.tsx` |
| `pw-user-msg`, `pw-user-bubble[data-editing]`, `pw-msg-actions`, `pw-asst-head`, `pw-tps`, `pw-msg-meta`, `pw-alert(-error/-warning)`, `pw-thinking[data-expanded]`, `pw-tool[data-tool-error][data-expanded]`, `pw-tool-head`, `pw-tool-name`, `pw-tool-arg` | `components/MessageView.tsx` |
| `pw-process`, `pw-process-toggle` | `components/ChatWindow.tsx` |
| `pw-composer[data-streaming][data-bash]`, `pw-send` | `components/ChatInput.tsx` |

If an upstream change drops one of these elements, the matching rules simply
stop applying; re-add the hook to the new element.

## Preview

`scripts/design-preview/capture.mjs` renders the real UI against seeded
fixtures (no model, no keys) and writes static pages; the
`Design preview` workflow publishes them to GitHub Pages.

```sh
npm run build
node scripts/design-preview/capture.mjs design-preview-out
```
