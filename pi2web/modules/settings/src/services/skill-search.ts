// The Skills panel's search: skills.sh's API (Pi Web's search route). Pi Web
// fell back to `npx skills find` and parsed its text; here an unreachable
// skills.sh is reported, so a search never starts a process.
import { readCapped } from "./http-fetch.ts";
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
