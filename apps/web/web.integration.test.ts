import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { createServer, get } from "node:http";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { SessionStatusSchema, type SessionStatus } from "@problem-hunter/contracts";

// Integration test: builds the app, runs `next start` on a free localhost port,
// and talks to it through node:http (global fetch is stubbed in vitest.setup.mjs).
// No network beyond localhost is used.

const webDir = dirname(fileURLToPath(import.meta.url));
const nextBin = createRequire(import.meta.url).resolve("next/dist/bin/next", {
  paths: [webDir],
});
const tscBin = createRequire(import.meta.url).resolve("typescript/bin/tsc", {
  paths: [resolve(webDir, "../..")],
});

const securityHeaders = {
  "x-content-type-options": "nosniff",
  "referrer-policy": "strict-origin-when-cross-origin",
  "x-frame-options": "DENY",
} as const;

interface HttpResult {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: string;
}

function request(port: number, path: string): Promise<HttpResult> {
  return new Promise((resolveRequest, reject) => {
    const req = get({ host: "127.0.0.1", port, path }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => chunks.push(chunk));
      res.on("end", () =>
        resolveRequest({
          status: res.statusCode ?? 0,
          headers: res.headers,
          body: Buffer.concat(chunks).toString("utf8"),
        }),
      );
    });
    req.on("error", reject);
    req.setTimeout(10_000, () => req.destroy(new Error("request timed out")));
  });
}

function findFreePort(): Promise<number> {
  return new Promise((resolvePort, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as AddressInfo;
      server.close(() => resolvePort(port));
    });
  });
}

async function waitForServer(port: number, server: ChildProcess): Promise<void> {
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    if (server.exitCode !== null) throw new Error("next start exited before becoming ready");
    try {
      await request(port, "/");
      return;
    } catch {
      await new Promise((r) => setTimeout(r, 250));
    }
  }
  throw new Error("next start did not become ready in time");
}

let server: ChildProcess | undefined;
let port = 0;

beforeAll(async () => {
  execFileSync(process.execPath, [nextBin, "build"], {
    cwd: webDir,
    stdio: "pipe",
    env: { ...process.env, NEXT_TELEMETRY_DISABLED: "1", NODE_ENV: "production" },
  });
  port = await findFreePort();
  server = spawn(process.execPath, [nextBin, "start", "-H", "127.0.0.1", "-p", String(port)], {
    cwd: webDir,
    stdio: "ignore",
    env: { ...process.env, NEXT_TELEMETRY_DISABLED: "1", NODE_ENV: "production" },
  });
  await waitForServer(port, server);
}, 240_000);

afterAll(() => {
  server?.kill("SIGTERM");
});

describe("web application shell", () => {
  it("serves / with 200 and identifies Problem Hunter", async () => {
    const result = await request(port, "/");
    expect(result.status).toBe(200);
    expect(result.body).toContain("Problem Hunter");
  });

  it.each(["/", "/this-route-does-not-exist"])("sets security headers on %s", async (path) => {
    const result = await request(port, path);
    if (path !== "/") expect(result.status).toBe(404);
    for (const [name, value] of Object.entries(securityHeaders)) {
      expect(result.headers[name]).toBe(value);
    }
  });
});

describe("contracts import from apps/web", () => {
  it("resolves at runtime and validates a session status", () => {
    const status: SessionStatus = SessionStatusSchema.parse("pending");
    expect(status).toBe("pending");
    expect(SessionStatusSchema.safeParse("NotAStatus").success).toBe(false);
  });

  it("type-checks the web project (including this contracts import)", () => {
    expect(() =>
      execFileSync(process.execPath, [tscBin, "--noEmit", "-p", "tsconfig.json"], {
        cwd: webDir,
        stdio: "pipe",
      }),
    ).not.toThrow();
  }, 120_000);
});
