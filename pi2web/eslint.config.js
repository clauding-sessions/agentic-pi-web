import js from "@eslint/js";
import tseslint from "typescript-eslint";

export default tseslint.config(
  { ignores: ["**/node_modules/**", "**/dist/**", "packages/web/**"] },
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
    files: ["**/*.test.ts"],
    rules: { "@typescript-eslint/no-non-null-assertion": "off" },
  },
);
