/**
 * Entry point of the Fake_Backend: `node --experimental-strip-types e2e/fake-backend/main.ts`.
 *
 * Node cannot resolve the workspace package `@problem-hunter/contracts` from the repository root,
 * so a resolve hook maps it to its TypeScript source before the server modules load. The server is
 * imported only after the hook is registered.
 */
import { registerHooks } from "node:module";
import { fileURLToPath } from "node:url";

const contractsUrl = new URL("../../packages/contracts/src/index.ts", import.meta.url).href;

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "@problem-hunter/contracts") {
      return { url: contractsUrl, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
});

const { startFakeBackend } = await import("./server.ts");

const port = Number(process.env.E2E_FAKE_BACKEND_PORT ?? "3101");
if (!Number.isInteger(port) || port < 1 || port > 65_535) {
  console.error("E2E_FAKE_BACKEND_PORT must be a port number.");
  process.exit(1);
}

const running = await startFakeBackend({ port });
console.log(`Fake_Backend listening on ${running.url} (${fileURLToPath(import.meta.url)})`);

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    void running.close().then(() => process.exit(0));
  });
}
