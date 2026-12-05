import js from "@eslint/js";
import tseslint from "typescript-eslint";
import reactHooks from "eslint-plugin-react-hooks";
import globals from "globals";

export default tseslint.config(
  { ignores: ["**/node_modules/**", "**/dist/**", "packages/web/public/**"] },
  js.configs.recommended,
  ...tseslint.configs.strict,
  {
    rules: {
      // Errors reach clients only through the central handler (see SECURITY.md).
      "no-console": ["error", { allow: ["warn", "error"] }],
      "@typescript-eslint/consistent-type-imports": "error",
      // `{ type: _type, ...rest }` drops a field on purpose.
      "@typescript-eslint/no-unused-vars": ["error", { ignoreRestSiblings: true, argsIgnorePattern: "^_" }],
    },
  },
  {
    // JavaScript that runs in Node: tests taken over from Pi Web and the bundled workflow plugins (as in packages/web).
    files: ["**/*.test.mjs", "workflow-plugins/**/*.js", "packages/workflow-sdk/examples/**/*.js"],
    languageOptions: {
      globals: { AbortController: "readonly", AbortSignal: "readonly", Response: "readonly", URLSearchParams: "readonly", Buffer: "readonly", URL: "readonly", process: "readonly", setTimeout: "readonly", clearTimeout: "readonly", TextDecoder: "readonly", TextEncoder: "readonly", Request: "readonly", setInterval: "readonly", clearInterval: "readonly", structuredClone: "readonly" },
    },
  },
  {
    // The workflow E2E scripts (Node, with callbacks Playwright runs in the page).
    files: ["e2e/**/*.mjs"],
    languageOptions: {
      globals: { Buffer: "readonly", URL: "readonly", fetch: "readonly", process: "readonly", setTimeout: "readonly", clearTimeout: "readonly", setInterval: "readonly", Request: "readonly", document: "readonly", localStorage: "readonly" },
    },
  },
  {
    // The web app's tests and their helpers run in Node and stand in for the browser (a DOM shim, events, File).
    files: ["packages/web/**/*.mjs"],
    languageOptions: { globals: { ...globals.node, ...globals.browser } },
  },
  {
    // The web app: hooks are called by React's rules, and an effect or memo names everything it reads.
    files: ["packages/web/**/*.{ts,tsx}"],
    plugins: { "react-hooks": reactHooks },
    rules: {
      "react-hooks/rules-of-hooks": "error",
      "react-hooks/exhaustive-deps": "error",
    },
  },
  {
    files: ["**/*.test.ts"],
    rules: { "@typescript-eslint/no-non-null-assertion": "off" },
  },
);
