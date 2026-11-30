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
    },
  },
);
