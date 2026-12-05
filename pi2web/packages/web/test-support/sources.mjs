// Source-text tests read a component together with its parts: `readSources(import.meta.url, "./McpConfig.tsx", "./mcp/")`
// joins the files named and every .ts/.tsx file in a folder named with a trailing slash (not its tests), so a split
// within that folder cannot hide code from an assertion.
import { readFile, readdir } from "node:fs/promises";

export async function readSources(base, ...paths) {
  const texts = [];
  for (const path of paths) {
    const url = new URL(path, base);
    if (!path.endsWith("/")) {
      texts.push(await readFile(url, "utf8"));
      continue;
    }
    const names = (await readdir(url)).filter((name) => /\.tsx?$/.test(name) && !/\.test\./.test(name)).sort();
    for (const name of names) texts.push(await readFile(new URL(name, url), "utf8"));
  }
  return texts.join("\n");
}
