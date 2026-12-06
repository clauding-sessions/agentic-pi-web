// The Skills panel's search: skills.sh's API, and when it does not answer the
// pinned skills CLI's `find` (T6.3/2), as Pi Web's search route did. Origin of
// the API reading and of parseFindOutput(): Pi Web's app/api/skills/search/route.ts
// (MIT, Copyright (c) 2026 agegr).
import { readCapped } from "./http-fetch.ts";
import type { RunSkillsCli } from "./skills-cli.ts";
import { SKILLS_SH } from "./skill-updates.ts";

export interface SkillSearchResult {
  package: string;
  installs: string;
  url: string;
}

const MAX_BYTES = 4 * 1024 * 1024;

function formatInstalls(count: unknown): string {
  if (typeof count !== "number" || !Number.isFinite(count) || count <= 0) return "";
  if (count >= 1_000_000) return `${(count / 1_000_000).toFixed(1).replace(/\.0$/, "")}M installs`;
  if (count >= 1_000) return `${(count / 1_000).toFixed(1).replace(/\.0$/, "")}K installs`;
  return `${count} install${count === 1 ? "" : "s"}`;
}

const str = (value: unknown) => (typeof value === "string" ? value.trim() : "");

export async function searchSkills(doFetch: typeof fetch, query: string, limit: number): Promise<SkillSearchResult[]> {
  const url = `${SKILLS_SH}/api/search?q=${encodeURIComponent(query)}&limit=${limit}`;
  const response = await doFetch(url, { headers: { Accept: "application/json" }, redirect: "error", signal: AbortSignal.timeout(15_000) });
  if (!response.ok) throw new Error(`skills.sh answered HTTP ${response.status}`);
  const data = JSON.parse(await readCapped(response, MAX_BYTES)) as { skills?: unknown };
  const skills = Array.isArray(data.skills) ? (data.skills as Record<string, unknown>[]) : [];
  return skills
    .flatMap((skill) => {
      const name = str(skill?.name);
      const source = str(skill?.source);
      const slug = str(skill?.id);
      if (!name || (!source && !slug)) return [];
      const installs = typeof skill.installs === "number" ? skill.installs : 0;
      return [{ result: { package: `${source || slug}@${name}`, installs: formatInstalls(installs), url: slug ? `${SKILLS_SH}/${slug}` : "" }, installs }];
    })
    .sort((a, b) => b.installs - a.installs)
    .slice(0, limit)
    .map((entry) => entry.result);
}

/** `skills find`'s text: a package line ("owner/repo@skill  12K installs"), then its address on the next line. */
export function parseFindOutput(text: string): SkillSearchResult[] {
  const lines = text.split("\n").map((line) => line.trim());
  const results: SkillSearchResult[] = [];
  lines.forEach((line, i) => {
    const match = /^([\w.-]+\/[\w.@:-]+)\s+([\d.,]+[KMB]?\s+installs?)$/.exec(line);
    if (!match?.[1] || !match[2]) return;
    const next = lines[i + 1]?.replace(/^└\s*/, "") ?? "";
    results.push({ package: match[1], installs: match[2], url: next.startsWith(`${SKILLS_SH}/`) ? next : "" });
  });
  return results;
}

/** The search through the skills CLI, the query after `--`; nothing readable means it found nothing it could say. */
export async function searchWithCli(runCli: RunSkillsCli, query: string, limit: number, cwd: string): Promise<SkillSearchResult[]> {
  const { output } = await runCli(["find", "--", query], { cwd, timeoutMs: 20_000 });
  const results = parseFindOutput(output).slice(0, limit);
  if (results.length === 0) throw new Error("The skills CLI found nothing it could list");
  return results;
}
