// The server names a file's language for the source view (`/api/files
// ?type=read`); the viewer hands it to Prism as it is, and an unknown name
// renders plain without an error. Ported from Pi Web's language-route test.
import assert from "node:assert/strict";
import test from "node:test";
import { refractor } from "refractor/all";
import { EXT_TO_LANGUAGE, languageOf } from "@pi2web/shared/file-language";

// PDF and Word files are streamed, never shown as source.
const textExtensions = Object.keys(EXT_TO_LANGUAGE).filter((ext) => ext !== "pdf" && ext !== "docx");

test("every language a source file gets is a Prism grammar, or text", () => {
  const names = [...textExtensions.map((ext) => `sample.${ext}`), "Dockerfile", "Makefile", ".env.local"];
  for (const name of names) {
    const language = languageOf(`/p/${name}`);
    if (language !== "text") assert.equal(refractor.registered(language), true, `${name}: ${language}`);
  }
});

test("only HTML and Markdown files take a language that opens their Preview", () => {
  const preview = textExtensions.filter((ext) => ["html", "markdown"].includes(languageOf(`/p/sample.${ext}`)));
  assert.deepEqual(preview.sort(), ["htm", "html", "md", "mdx"]);
  for (const ext of ["vue", "svelte", "astro"]) assert.equal(languageOf(`/p/App.${ext}`), "markup");
});

test("JSX gets its tags colored and an ambiguous extension stays plain", () => {
  for (const name of ["App.tsx", "App.jsx"]) {
    const classes = JSON.stringify(refractor.highlight('const a = <a href="x">t</a>;', languageOf(`/p/${name}`)));
    assert.match(classes, /"tag"/, name);
    assert.match(classes, /"attr-name"/, name);
  }
  assert.equal(languageOf("/p/analysis.R"), "r");
  assert.equal(languageOf("/p/plot.m"), "text");
  assert.equal(languageOf("/p/nginx.conf"), "text");
});
