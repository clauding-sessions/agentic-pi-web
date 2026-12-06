import assert from "node:assert/strict";
import { test } from "node:test";
import { globMatches, globProblem, isGlob } from "./path-glob.ts";

test("globMatches: `*` and `?` within one part, never across `/`, dot parts only when written", () => {
  assert.equal(isGlob("/home/u/.nvm/versions/*/bin"), true);
  assert.equal(isGlob("/home/u/.nvm"), false);
  assert.equal(globMatches("/home/u/.nvm/versions/*/bin", "/home/u/.nvm/versions/v22.1.0/bin"), true);
  assert.equal(globMatches("/home/u/.nvm/versions/*/bin", "/home/u/.nvm/versions/a/b/bin"), false);
  assert.equal(globMatches("/home/u/*", "/home/u/.ssh"), false, "a dot part needs a dot pattern");
  assert.equal(globMatches("/home/u/.*", "/home/u/.ssh"), true);
  assert.equal(globMatches("/home/u/.config/?it", "/home/u/.config/git"), true);
  assert.equal(globMatches("/home/u/a.b", "/home/u/axb"), false, "a dot is a dot");
  assert.equal(globMatches("/home/u/x", "/home/u/x"), true);
});

test("globProblem: no `**`, no wildcard in the first part", () => {
  assert.equal(globProblem("/home/u/*/bin"), undefined);
  assert.equal(globProblem("/plain/path"), undefined);
  assert.match(globProblem("/home/**/bin") ?? "", /\*\*/);
  assert.match(globProblem("/*/u") ?? "", /first folder/);
});
