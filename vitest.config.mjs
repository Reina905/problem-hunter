import { defineConfig } from "vitest/config";

// Single root config for all Node-based workspaces. Tests run offline and
// must not need provider credentials (see vitest.setup.mjs).
export default defineConfig({
  test: {
    environment: "node",
    include: [
      "packages/contracts/**/*.test.ts",
      "apps/web/**/*.test.{ts,tsx}",
      "scripts/**/*.test.{ts,mjs}",
    ],
    exclude: ["**/node_modules/**", "**/dist/**", "**/.next/**"],
    setupFiles: ["./vitest.setup.mjs"],
    passWithNoTests: true,
  },
});
