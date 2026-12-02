import js from "@eslint/js";
import tseslint from "typescript-eslint";

export default tseslint.config(
  {
    ignores: [
      "**/dist/**",
      "packages/ui/assets/ux.js", // browser script sharing globals with index.html; covered by the e2e tests
      "packages/evolvekit/{demo,assets}/**", // build output: copies made by packages/evolvekit/build.mjs
      "**/node_modules/**",
      "**/.agentlearn/**",
      "demo/**",
      "coverage/**",
      "scripts/vce-experiment/{repo,hidden,reference}/**",
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ["**/*.ts"],
    rules: {
      "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_", varsIgnorePattern: "^_" }],
      "@typescript-eslint/no-explicit-any": "error",
      "no-console": "error",
    },
  },
  {
    // browser code shipped as plain scripts (no build step)
    files: ["packages/ui/assets/**/*.js"],
    languageOptions: {
      globals: { window: "readonly", document: "readonly", setInterval: "readonly", clearInterval: "readonly" },
    },
  },
  {
    files: ["scripts/trace-evidence.mjs", "scripts/vce-experiment/*.mjs"],
    languageOptions: {
      globals: { process: "readonly", URL: "readonly", console: "readonly", document: "readonly" },
    },
  },
);
