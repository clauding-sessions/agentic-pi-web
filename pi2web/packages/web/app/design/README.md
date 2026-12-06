# Design layer

This fork's look ("warm and calm": pi-web × Filament × Claude Desktop) lives in
this folder. Upstream's stylesheets stay untouched; `app/layout.tsx` imports
`index.css` after them, so these rules restyle what is already there.

| File | What it covers |
| --- | --- |
| `tokens.css` | The design system's scales (below); Light ("paper") and Dark ("graphite") palettes; derived tokens for the other 12 themes |
| `typography.css` | Inter for the UI, Source Serif 4 for headings, brand and welcome screen |
| `base.css` | Focus ring, selection, scrollbars, icon stroke, reduced motion, 16px fields on touch |
| `controls.css` | The button system (sizes, variants, states), switches, text fields, small icon buttons |
| `shell.css` | Window, top bar (icon-only actions, stats capsule), right panel, tabs |
| `sidebar.css` | Header, New, session rows, files section, footer |
| `transcript.css` | Markdown rhythm, user bubble, reply meta, thinking, tool calls, code, tables |
| `composer.css` | The composer card, Send, popovers |
| `overlays.css` | Notices, dialogs, settings |

## Tokens

Everything visual in this folder comes from `tokens.css`; a raw number is a
dimension (an icon's box, the tool status dot), never spacing or type.

| Scale | Tokens | Values |
| --- | --- | --- |
| Spacing | `--space-1` … `--space-9` | 4, 8, 12, 16, 24, 32, 48, 64, 96 px |
| Type | `--fs-caption`, `--fs-small`, `--fs-control`, `--fs-body`, `--fs-h4` … `--fs-h1`, `--fs-display` | 11, 12, 13, 14, 15, 17, 20, 22–26 (fluid), 24–34 (fluid) px |
| Line height | `--lh-tight`, `--lh-snug`, `--lh-body`, `--lh-prose`; `--measure` | 1.2, 1.35, 1.55, 1.68; 70ch |
| Controls | `--control-sm/md/lg`, `--control-pad-*`, `--control-fs-*`, `--control-gap`, `--icon-sm/md` | 28 / 32 / 40 px high (44 / 44 / 48 on touch), 12 / 16 / 24 px padding, 12 / 13 / 14 px type, 8 px icon gap |
| Targets | `--tap-min`, `--target-min` | 44 px on touch, 24 px with a pointer |
| Inline controls | `--control-inline`, `--control-inline-touch`, `--hit-gap` | 28 px; on touch drawn 32 px, 12 px apart, with an invisible `::after` to 44 px |
| Radius | `--r-xs` … `--r-2xl`, `--r-pill`; `--radius-control`, `--radius-row`, `--radius-card`, `--radius-dialog`, `--radius-bubble` | 4, 6, 8, 12, 16, 20 px |
| Elevation | `--shadow-lifted`, `--shadow-raised`, `--shadow-pop` | a selected row, the composer, menus and dialogs |
| Lines and focus | `--border-w`, `--border-w-mark`, `--border-field`, `--focus-w`, `--focus-offset`, `--focus-color`, `--field-ring` | 1, 2 px; a field's edge at 3:1 in every theme; 2, 2 px |
| Motion | `--t-fast`, `--t`, `--t-slow`, `--ease` | 150, 200, 250 ms |

**Breakpoints** (media queries cannot read custom properties, so these are
the only ones written here): `(max-width: 380px)` narrow phones,
`(max-width: 640px)` phones, `(min-width: 960px)` wide desktop,
`(max-width: 640px), (pointer: coarse)` touch (upstream's own query for its
row sizes), `(hover: hover)` for every `:hover` rule.

## Buttons

Settings' `ConfigButton` (`components/SettingsUi.tsx`) is the system's
component: `variant` is `primary | secondary | ghost | danger`, `size` is
`small | default | large`. `controls.css` gives the buttons other surfaces
draw themselves (the trust dialog, the login page, the menu forms and
questions) the same sizes and states: hover only on pointer devices, a
pressed `scale(0.98)`, one focus ring, one disabled look, a pulse while
`aria-busy`. A solid red is only for confirming what cannot be undone.

## Rules

- **Components only get hooks.** A component change is limited to a `pw-*`
  class or a `data-*` state attribute on an existing element. No handlers,
  state, markup order or props change, so upstream merges stay trivial.
- **Inline styles are overridden here**, with `!important` where upstream
  sets them inline. Dynamic values (heights, positions, `display` toggles)
  are left alone.
- **Colors come from tokens.** Raw colors belong in `tokens.css` only.
- **Touch first.** Anything tappable is at least `--tap-min` under the touch
  query; text fields are 16px there (iOS zooms into smaller ones); hover
  effects live in `@media (hover: hover)`, so a tap leaves none behind.
  Controls inside content (message actions, chips, Copy) stay small to the
  eye and reach 44px through an invisible `::after`; bars and lists grow for
  real. Touch rows of the sidebar are 44px in `app/globals.css` and
  `ROW_SIZES` (`lib/session-tree/types.ts`), kept equal by `SessionTree.test.mjs`.
- **Fields** draw their edge in `--border-field` (3:1, WCAG 1.4.11); cards
  and dividers keep the quieter `--border`.
- **Line length:** a reply's running text stops at `--measure`; anything
  wider (code, tables, diagrams) keeps the column, which is the user's.
- **Contrast:** `--text-dim` stays ≥ 4.5:1 on `--bg`, `--bg-panel`,
  `--bg-card` and `--user-bg` in Light and Dark. Check new values before
  changing them.

## Hooks used by the CSS

| Hook | Element |
| --- | --- |
| `pw-main` | `components/AppShell.tsx` |
| `pw-topbar`, `pw-topbar-row` | `components/app-shell/TopBar.tsx` |
| `pw-stats` | `components/app-shell/SessionStatsButton.tsx` |
| `pw-sidebar-footer` | `components/app-shell/SidebarFooter.tsx` |
| `pw-panel-head` | `components/app-shell/RightPanel.tsx` |
| `pw-user-msg`, `pw-user-bubble[data-editing]`, `pw-msg-actions`, `pw-asst-head`, `pw-tps`, `pw-msg-meta`, `pw-alert(-error/-warning)`, `pw-thinking[data-expanded]`, `pw-tool[data-tool-error][data-expanded]`, `pw-tool-head`, `pw-tool-name`, `pw-tool-arg` | `components/MessageView.tsx` |
| `pw-process`, `pw-process-toggle` | `components/ChatWindow.tsx` |
| `pw-composer[data-streaming][data-bash]`, `pw-send` | `components/ChatInput.tsx` |
| `pw-file-chips` | `components/TurnWrittenFiles.tsx` |
| `[data-minimap-lock]` (upstream's own attribute) | `components/ChatMinimap.tsx` |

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
