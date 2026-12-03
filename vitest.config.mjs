import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// Single root config for all Node-based workspaces. Tests run offline and
// must not need provider credentials (see vitest.setup.mjs).
export default defineConfig({
  resolve: {
    alias: {
      // Lets tests under supabase/functions/research resolve the contracts
      // package from source, without a build step.
      "@problem-hunter/contracts": fileURLToPath(
        new URL("./packages/contracts/src/index.ts", import.meta.url),
      ),
    },
  },
  test: {
    environment: "node",
    include: [
      "packages/contracts/**/*.test.ts",
      "apps/web/**/*.test.{ts,tsx}",
      "scripts/**/*.test.{ts,mjs}",
      "supabase/functions/research/**/*.test.ts",
    ],
    exclude: [
      "**/node_modules/**",
      "**/dist/**",
      "**/.next/**",
      // Deno-native test; run by deno-portability.test.ts via `deno test`.
      "supabase/functions/research/mod.test.ts",
      // Opt-in Live_Provider_Check; run only via `pnpm test:providers:live`.
      "supabase/functions/research/testing/live/**",
    ],
    setupFiles: ["./vitest.setup.mjs"],
    passWithNoTests: true,
  },
});
