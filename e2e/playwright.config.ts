import { defineConfig, devices } from "@playwright/test";

const webPort = process.env.E2E_WEB_PORT ?? "3100";
const fakeBackendPort = process.env.E2E_FAKE_BACKEND_PORT ?? "3101";

export default defineConfig({
  testDir: ".",
  testMatch: "**/*.spec.ts",
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 90_000,
  reporter: "list",
  use: {
    baseURL: `http://127.0.0.1:${webPort}`,
    trace: "off",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: [
    {
      command: "node --experimental-strip-types e2e/fake-backend/main.ts",
      cwd: "..",
      url: `http://127.0.0.1:${fakeBackendPort}/__health`,
      env: { E2E_FAKE_BACKEND_PORT: fakeBackendPort },
      reuseExistingServer: false,
      timeout: 30_000,
    },
    {
      command: "node e2e/start-web.mjs",
      cwd: "..",
      url: `http://127.0.0.1:${webPort}`,
      env: { E2E_WEB_PORT: webPort, E2E_FAKE_BACKEND_PORT: fakeBackendPort },
      reuseExistingServer: false,
      timeout: 600_000,
    },
  ],
});
