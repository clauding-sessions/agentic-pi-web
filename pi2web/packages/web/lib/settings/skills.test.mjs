import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const { initialSkillPath, installUpdateKey, skillGroups, skillInstallPath, splitSkillPackage } = await jiti.import("./skills.ts");

const t = (key) => ({ "skills.scope.project": "Project", "skills.scope.global": "User", "skills.scope.path": "Path" })[key] ?? key;
const skill = (name, scope, extra = {}) => ({ name, filePath: `/${name}/SKILL.md`, sourceInfo: { scope }, ...extra });

test("the list groups skills by scope, skills.sh installs first, and leaves out empty groups", () => {
  const skills = [
    skill("a", "user"),
    skill("b", "project", { install: { skillsShUrl: "https://skills.sh/x" } }),
    skill("c", "project"),
    skill("d", undefined),
    skill("e", "user", { install: { skillsShUrl: "https://skills.sh/y" } }),
  ];
  assert.deepEqual(
    skillGroups(skills, t).map((group) => [group.label, group.skills.map((item) => item.name)]),
    [["Project / skills.sh", ["b"]], ["Project", ["c"]], ["User / skills.sh", ["e"]], ["User", ["a"]], ["Path", ["d"]]],
  );
  assert.deepEqual(skillGroups([skill("a", "user")], t).map((group) => group.label), ["User"]);
});

test("the first skill selected is the first one the model sees", () => {
  assert.equal(initialSkillPath([skill("a", "user", { disableModelInvocation: true }), skill("b", "user")]), "/b/SKILL.md");
  assert.equal(initialSkillPath([skill("a", "user", { disableModelInvocation: true })]), "/a/SKILL.md");
  assert.equal(initialSkillPath([]), null);
});

test("a skills.sh package splits into its repository and skill", () => {
  assert.deepEqual(splitSkillPackage("owner/repo@skill"), { repo: "owner/repo", skill: "skill" });
  assert.deepEqual(splitSkillPackage("owner/repo"), { repo: "owner/repo", skill: null });
});

test("install paths and update keys", () => {
  assert.equal(skillInstallPath("global", "/home/u/p", (path) => path), "~/.pi/agent/skills/");
  assert.equal(skillInstallPath("project", "/home/u/p", () => "~/p"), "~/p/.pi/skills/");
  assert.equal(installUpdateKey({ scope: "project", package: "o/r@s" }), "project\0o/r@s");
});
