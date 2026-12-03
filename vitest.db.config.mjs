import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// Database test project. Kept separate from the default unit run
// (vitest.config.mjs does not include supabase/tests), so `vitest run`
// never touches a database. Run with: vitest run --config vitest.db.config.mjs
//
// Location decision: database tests live under supabase/tests/db/ because
// they verify the Supabase schema and migrations. The setup file refuses to
// run unless DATABASE_URL is classified as local or isolated.
export default defineConfig({
  resolve: {
    alias: {
      // The Supabase implementations under test import the shared contracts package.
      "@problem-hunter/contracts": fileURLToPath(
        new URL("./packages/contracts/src/index.ts", import.meta.url),
      ),
    },
  },
  test: {
    environment: "node",
    include: ["supabase/tests/db/**/*.test.ts"],
    exclude: ["**/node_modules/**"],
    setupFiles: ["./supabase/tests/db/setup.ts"],
    // Tests provision their own databases; run files serially to keep load low.
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
});
