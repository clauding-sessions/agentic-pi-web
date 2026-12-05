// Settings › Skills: the loaded skills, one skill's Markdown, the model switch,
// skills.sh search, install and updates.
import type { SkillContentResponse, SkillInfo, SkillInstallScope, SkillSearchResult, SkillsResponse, SkillToggleResult, SkillUpdateResult } from "../api-types";
import { jsonRequest, readAnswer, readJsonOrThrow } from "./http";

export async function readSkills(cwd: string): Promise<Partial<SkillsResponse>> {
  return readJsonOrThrow<Partial<SkillsResponse>>(await fetch(`/api/skills?cwd=${encodeURIComponent(cwd)}`));
}

/** The skill's SKILL.md, or `document`, a Markdown file in its folder. */
export async function readSkillContent(cwd: string, filePath: string, document: string | undefined, signal: AbortSignal): Promise<string> {
  const params = new URLSearchParams({ cwd, filePath });
  if (document !== undefined) params.set("document", document);
  const response = await fetch(`/api/skills/content?${params}`, { signal });
  const data = await readJsonOrThrow<Partial<SkillContentResponse>>(response);
  if (typeof data.content !== "string") throw new Error(`HTTP ${response.status}`);
  return data.content;
}

/** Whether the model may invoke one skill on its own. */
export async function setSkillModelInvocation(filePath: string, disableModelInvocation: boolean) {
  return readAnswer<{ success: boolean }>(await fetch("/api/skills", jsonRequest("PATCH", { filePath, disableModelInvocation })));
}

/** The same switch for many skills; each one's outcome in `results`. */
export async function setSkillsModelInvocation(filePaths: string[], disableModelInvocation: boolean): Promise<SkillToggleResult[]> {
  const response = await fetch("/api/skills", jsonRequest("PATCH", { filePaths, disableModelInvocation }));
  const data = await readJsonOrThrow<{ results?: SkillToggleResult[] }>(response);
  if (!data.results) throw new Error(`HTTP ${response.status}`);
  return data.results;
}

/** skills.sh's search; a failed search comes as `error`. */
export async function searchSkills(query: string): Promise<{ results?: SkillSearchResult[]; error?: string }> {
  return (await fetch("/api/skills/search", jsonRequest("POST", { query }))).json() as Promise<{ results?: SkillSearchResult[]; error?: string }>;
}

export async function installSkill(pkg: string, scope: SkillInstallScope, cwd: string) {
  return readAnswer<{ success: boolean }>(await fetch("/api/skills/install", jsonRequest("POST", { package: pkg, scope, cwd })));
}

/** Update checks: one package's, or every installed one's when `package` is left out. */
export async function checkSkillUpdates(cwd: string, pkg?: string, scope?: SkillInstallScope): Promise<SkillUpdateResult[]> {
  const data = await readJsonOrThrow<{ updates?: SkillUpdateResult[] }>(await fetch("/api/skills/check", jsonRequest("POST", { cwd, package: pkg, scope })));
  return data.updates ?? [];
}

/** Updates an installed package; answers the updated skill. */
export async function updateSkill(cwd: string, pkg: string, scope: SkillInstallScope): Promise<SkillInfo | undefined> {
  const { ok, status, data } = await readAnswer<{ success: boolean; skill: SkillInfo }>(await fetch("/api/skills/update", jsonRequest("POST", { cwd, package: pkg, scope })));
  if (!ok || data.error || !data.success) throw new Error(data.error ?? `HTTP ${status}`);
  return data.skill;
}
