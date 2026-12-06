// Settings › Skills' model (components/SkillsConfig.tsx): a skill's scope and the list's groups,
// what a group switch changes, update keys, and reading a skill's instructions and the documents they link.
import type { SkillInfo as Skill, SkillToggleResult } from "@/lib/api-types";
import type { ResourceDiagnostic } from "@/lib/pi-sdk-types";
import { parseFrontmatter } from "@/lib/markdown/frontmatter";
import { itemsToSwitch } from "@/lib/settings/settings-ui";
import type { Translate } from "@/lib/i18n/types";

export type SkillScope = "global" | "project" | "path";

export function skillScope(skill: Skill): SkillScope {
  const src = skill.sourceInfo?.source;
  const scope = skill.sourceInfo?.scope;
  if (scope === "user" || src === "user") return "global";
  if (scope === "project" || src === "project") return "project";
  return "path";
}

export function skillScopeLabel(scope: SkillScope, t: Translate): string {
  if (scope === "project") return t("skills.scope.project");
  if (scope === "global") return t("skills.scope.global");
  return t("skills.scope.path");
}

export function orderSkillsByDormancy<
  T extends Pick<Skill, "disableModelInvocation">,
>(skills: T[]): T[] {
  return [
    ...skills.filter((skill) => !skill.disableModelInvocation),
    ...skills.filter((skill) => skill.disableModelInvocation),
  ];
}

/**
 * The skills a group switch would change: those of the group not already in
 * the requested state.
 */
export function skillsToSwitch<
  T extends Pick<Skill, "disableModelInvocation">,
>(skills: T[], enabled: boolean): T[] {
  return itemsToSwitch(skills, enabled, (skill) => !skill.disableModelInvocation);
}

/** Applies a bulk toggle's results; a skill whose file reported an error keeps its state. */
export function applySkillToggleResults<
  T extends Pick<Skill, "filePath" | "disableModelInvocation">,
>(skills: T[], results: SkillToggleResult[], disableModelInvocation: boolean): T[] {
  const changed = new Set(results.filter((result) => !result.error).map((result) => result.filePath));
  return skills.map((skill) =>
    changed.has(skill.filePath) ? { ...skill, disableModelInvocation } : skill,
  );
}

export function skillUpdateKey(skill: Skill): string | null {
  return skill.install ? installUpdateKey(skill.install) : null;
}

/** An installed package's key in the update checks: its scope and package. */
export function installUpdateKey(install: Pick<NonNullable<Skill["install"]>, "scope" | "package">): string {
  return `${install.scope}\0${install.package}`;
}

/** The packages that skills were installed from, in one scope. */
export function installedPackages(skills: Skill[], scope: NonNullable<Skill["install"]>["scope"]): Set<string> {
  return new Set(skills.flatMap((skill) => (skill.install?.scope === scope ? [skill.install.package] : [])));
}

export function shortVersion(version: string | undefined, unknown: string): string {
  return version ? version.slice(0, 8) : unknown;
}

/**
 * The Markdown under a skill's frontmatter. Given the skill's name, a first
 * heading that only repeats it is dropped: the pane already shows the name.
 */
export function skillInstructionsBody(content: string, name?: string): string {
  const body = parseFrontmatter(content).rest.trim();
  if (!name) return body;
  const firstLine = body.match(/^#{1,6}[ \t]+(.*?)[ \t]*#*[ \t]*(?:\r?\n|$)/);
  if (!firstLine || firstLine[1].trim().toLowerCase() !== name.trim().toLowerCase()) return body;
  return body.slice(firstLine[0].length).trim();
}

/**
 * A link in a skill document: a path in the skill folder, from the linking
 * document's folder as pi resolves a skill's relative paths, and a heading.
 * An absolute path or a `..` past the folder stays, for the route to refuse.
 */
export function resolveSkillLink(href: string, fromDocument: string): { document: string; anchor: string } {
  const hash = href.indexOf("#");
  const [linkPath, anchor] = [hash < 0 ? href : href.slice(0, hash), hash < 0 ? "" : href.slice(hash + 1)]
    .map((part) => { try { return decodeURIComponent(part); } catch { return part; } });
  if (!linkPath) return { document: fromDocument, anchor };
  if (linkPath.startsWith("/")) return { document: linkPath, anchor };
  const parts = fromDocument.split("/").slice(0, -1);
  for (const part of linkPath.split("/")) {
    if (part === ".." && parts.length && parts[parts.length - 1] !== "..") parts.pop();
    else if (part && part !== ".") parts.push(part);
  }
  return { document: parts.join("/"), anchor };
}

/** The skill selected first: the first one the model sees, else the first one. */
export function initialSkillPath(skills: readonly Skill[]): string | null {
  return (skills.find((skill) => !skill.disableModelInvocation) ?? skills[0])?.filePath ?? null;
}

/**
 * The list's groups, in order: the project's skills installed from skills.sh,
 * its other skills, the same two for the user's, then skills from a path. A
 * group's label is also its key (group switch, its status line).
 */
export function skillGroups(skills: readonly Skill[], t: Translate): { label: string; skills: Skill[] }[] {
  const fromSkillsSh = (skill: Skill) => Boolean(skill.install?.skillsShUrl);
  const definitions: { label: string; matches: (skill: Skill) => boolean }[] = [
    { label: `${skillScopeLabel("project", t)} / skills.sh`, matches: (skill) => skillScope(skill) === "project" && fromSkillsSh(skill) },
    { label: skillScopeLabel("project", t), matches: (skill) => skillScope(skill) === "project" && !fromSkillsSh(skill) },
    { label: `${skillScopeLabel("global", t)} / skills.sh`, matches: (skill) => skillScope(skill) === "global" && fromSkillsSh(skill) },
    { label: skillScopeLabel("global", t), matches: (skill) => skillScope(skill) === "global" && !fromSkillsSh(skill) },
    { label: skillScopeLabel("path", t), matches: (skill) => skillScope(skill) === "path" },
  ];
  return definitions
    .map(({ label, matches }) => ({ label, skills: skills.filter(matches) }))
    .filter((group) => group.skills.length > 0);
}

/** A skills.sh package `owner/repo@skill` as its repository and skill name (null without `@`). */
export function splitSkillPackage(pkg: string): { repo: string; skill: string | null } {
  const at = pkg.indexOf("@");
  return at > -1 ? { repo: pkg.slice(0, at), skill: pkg.slice(at + 1) } : { repo: pkg, skill: null };
}

/** Where skills.sh installs into for a scope (the add pane's save target). */
export function skillInstallPath(scope: "global" | "project", cwd: string, shorten: (path: string) => string): string {
  return scope === "global" ? "~/.pi/agent/skills/" : `${shorten(cwd)}/.pi/skills/`;
}

/** One of pi's skill diagnostics as the footer lists it: its kind, pi's message and the file it is about. */
export function skillDiagnosticText(diagnostic: ResourceDiagnostic): string {
  return `${diagnostic.type}: ${diagnostic.message}${diagnostic.path ? ` (${diagnostic.path})` : ""}`;
}
