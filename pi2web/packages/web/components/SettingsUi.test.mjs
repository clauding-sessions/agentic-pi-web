import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { readSources } from "../test-support/sources.mjs";

const configSources = await Promise.all(
  ["SkillsConfig", "PluginsConfig"].map(async (name) => [
    name,
    await readFile(new URL(`./${name}.tsx`, import.meta.url), "utf8"),
  ]),
);
// The agents panel and its parts in agents/.
configSources.push(["AgentsConfig", await readSources(import.meta.url, "./AgentsConfig.tsx", "./agents/AgentProfileForm.tsx", "./agents/AgentProfileList.tsx", "./agents/SubagentSettingRow.tsx")]);
// The MCP panel and its parts in mcp/, but not its add pane, which is checked as a pane of its own.
configSources.push(["McpConfig", await readSources(import.meta.url, "./McpConfig.tsx", "./mcp/McpConfigView.tsx", "./mcp/McpConfigNotices.tsx", "./mcp/McpServerList.tsx", "./mcp/McpServerDetail.tsx", "./mcp/McpServerStatus.tsx", "./mcp/McpCodemodeDetail.tsx", "./mcp/McpSignIn.tsx")]);

test("every add pane chooses its scope in one place: the save target under its title", async () => {
  const sources = Object.fromEntries(configSources);
  const panes = {
    SkillsConfig: await readFile(new URL("./skills/AddSkillPanel.tsx", import.meta.url), "utf8"),
    PluginsConfig: await readFile(new URL("./plugins/AddPluginPanel.tsx", import.meta.url), "utf8"),
    AgentsConfig: sources.AgentsConfig,
    McpAddServer: await readFile(new URL("./mcp/McpAddServer.tsx", import.meta.url), "utf8"),
  };
  for (const [name, source] of Object.entries(panes)) {
    assert.ok(source, name);
    assert.match(source, /<ConfigSaveTarget[\s\S]*?label=\{t\("config\.saveTo"\)\}[\s\S]*?path=\{/, name);
    assert.doesNotMatch(source, /<ConfigScopeSwitch/, `${name} uses the shared row, not a switch of its own`);
  }
});

test("the MCP panel's reasons are visible text, never only a tooltip", () => {
  const mcp = Object.fromEntries(configSources).McpConfig;
  // The panel's own title is the only one: no reason hides in a tooltip.
  assert.deepEqual(mcp.match(/\btitle=\{[^}]*\}/g), ['title={t("settings.mcp")}']);
});
