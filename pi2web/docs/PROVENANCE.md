# Provenance

Pi2Web is a rebuild of the web UI in this repository, which started as a fork of
[agegr/pi-web](https://github.com/agegr/pi-web) (MIT, Copyright (c) 2026 agegr).
The UI components, styles, design layer, translations and the workflow system are
taken over from that code and adapted; the server, process model and security
layer are new.

## Source state

| What | Commit |
| --- | --- |
| Source tree copied from (root of this repository) | `fc5d14d7d0981841cef09885a73676e9a8984562` |
| Workflow system (branch `ccr-bc3c3c42-ecjjxh`) merged in | `47c1d5c2562cdffacf6fb15a54b454cea8784cd1` via merge `dd8ca0d` |
| Design fix (from `ccr-c0092c00-tk27m9`) | `d7ed4dc`, applied as `b6220f7` |

Files copied later name their origin in the commit that copies them
(`copied from <path> at fc5d14d`), so `git log` leads back to the original
history until the cutover moves Pi2Web to the repository root.

## License

The original MIT notice is kept in [LICENSE](../LICENSE), next to the line for
Pi2Web's contributors. Third-party code and assets keep their own licenses;
those copied with the UI are listed here as they arrive:

| Component | License | Source |
| --- | --- | --- |
| Catppuccin file icons (`packages/web/public/icons/catppuccin/`) | MIT, its `LICENSE` beside them | [catppuccin/vscode-icons](https://github.com/catppuccin/vscode-icons) |
| Provider icons (`packages/web/public/provider-icons.svg`) | MIT, notice in the file | [@lobehub/icons](https://github.com/lobehub/lobe-icons) |
| Model scope resolver (`packages/pi-config/src/model-scope.ts`), ported from pi-coding-agent 1.7.0 `core/model-resolver.js`, and pi-ai's `getSupportedThinkingLevels` | MIT (package.json) | [earendil-works/pi](https://github.com/earendil-works/pi) |
| Package resource discovery and filter rules (`modules/settings/src/services/plugin-resources.ts`), ported from pi-coding-agent 1.7.0 `core/package-manager.js` | MIT (package.json) | [earendil-works/pi](https://github.com/earendil-works/pi) |
| MCP entry validation and value parsing (`modules/settings/src/services/mcp/validate.ts`), ported from pi-coding-agent 1.7.0 `core/mcp-servers.js`, `core/resolve-config-value.js` and pi-mcp `config.js` | MIT (package.json) | [earendil-works/pi](https://github.com/earendil-works/pi) |
| Inter, Source Serif 4, Noto Sans Mono (`packages/web/app/fonts/`) | SIL OFL 1.1, `LICENSE-*.txt` beside them | the font projects, files as [Fontsource](https://fontsource.org) packages them |
