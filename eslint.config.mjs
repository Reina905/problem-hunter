import js from "@eslint/js";
import tseslint from "typescript-eslint";

export default tseslint.config(
  {
    ignores: [
      "**/node_modules/**",
      "**/.next/**",
      "**/dist/**",
      "**/out/**",
      "**/coverage/**",
      "**/next-env.d.ts",
      "supabase/.branches/**",
      "supabase/.temp/**",
    ],
  },
  {
    files: ["**/*.mjs"],
    languageOptions: {
      globals: { process: "readonly", console: "readonly", URL: "readonly" },
    },
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ["**/*.{ts,tsx,mts,cts}"],
    rules: {
      "@typescript-eslint/no-explicit-any": "error",
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_" },
      ],
    },
  },
  // Web_App restrictions (Requirements 32.4, 36.6, 21.7).
  {
    files: ["apps/web/**/*.{ts,tsx,mts,cts,js,jsx,mjs}"],
    rules: {
      "no-console": ["error", { allow: ["error"] }],
      "no-eval": "error",
      "no-implied-eval": "off",
      "no-new-func": "error",
      "no-restricted-properties": [
        "error",
        { property: "innerHTML", message: "innerHTML is forbidden in the Web_App." },
        { property: "outerHTML", message: "outerHTML is forbidden in the Web_App." },
      ],
      "no-restricted-syntax": [
        "error",
        {
          selector: "JSXAttribute[name.name='dangerouslySetInnerHTML']",
          message:
            "dangerouslySetInnerHTML is allowed only in components/theme/ThemeBootstrap.tsx.",
        },
        {
          selector: "Property[key.name='innerHTML'], Property[key.value='innerHTML']",
          message: "innerHTML is forbidden in the Web_App.",
        },
        {
          selector: "NewExpression[callee.name='Function'], CallExpression[callee.name='Function']",
          message: "The Function constructor is forbidden in the Web_App.",
        },
      ],
    },
  },
  // The one place allowed to use dangerouslySetInnerHTML: drop only that selector.
  {
    files: ["apps/web/components/theme/ThemeBootstrap.tsx"],
    rules: {
      "no-restricted-syntax": [
        "error",
        {
          selector: "Property[key.name='innerHTML'], Property[key.value='innerHTML']",
          message: "innerHTML is forbidden in the Web_App.",
        },
        {
          selector: "NewExpression[callee.name='Function'], CallExpression[callee.name='Function']",
          message: "The Function constructor is forbidden in the Web_App.",
        },
      ],
    },
  },
);
