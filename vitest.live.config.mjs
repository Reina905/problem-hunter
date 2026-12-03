import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
// Opt-in Live_Provider_Check config. Deliberately has no setupFiles so the
// real fetch and shell credentials are available. Never part of `pnpm test`.
export default defineConfig({
  resolve: {
    alias: {
      "@problem-hunter/contracts": fileURLToPath(
        new URL("./packages/contracts/src/index.ts", import.meta.url),
      ),
    },
  },
  test: {
    environment: "node",
    include: ["supabase/functions/research/testing/live/**/*.live.test.ts"],
    exclude: ["**/node_modules/**", "**/dist/**", "**/.next/**"],
    passWithNoTests: false,
  },
});
