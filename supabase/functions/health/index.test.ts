import { ApiErrorSchema, HealthResponseSchema } from "@problem-hunter/contracts";
import { handleHealthRequest, parseAllowedOrigins } from "./index.ts";

function assert(condition: boolean, message: string): void {
  if (!condition) throw new Error(message);
}

function assertEquals<T>(actual: T, expected: T): void {
  if (actual !== expected) {
    throw new Error(`Expected ${String(expected)}, got ${String(actual)}`);
  }
}

const ORIGIN = "https://app.example.com";

Deno.test("GET returns a body conforming to HealthResponseSchema", async () => {
  const res = handleHealthRequest(new Request("http://localhost/health"), [ORIGIN]);
  assertEquals(res.status, 200);
  assertEquals(res.headers.get("Content-Type"), "application/json");
  assertEquals(res.headers.get("Cache-Control"), "no-store");
  const parsed = HealthResponseSchema.safeParse(await res.json());
  assert(parsed.success, "body must conform to HealthResponseSchema");
});

Deno.test("non-GET methods return 405 conforming to ApiErrorSchema", async () => {
  for (const method of ["POST", "PUT", "DELETE", "PATCH"]) {
    const res = handleHealthRequest(
      new Request("http://localhost/health", { method, body: method === "DELETE" ? null : "{}" }),
      [ORIGIN],
    );
    assertEquals(res.status, 405);
    assertEquals(res.headers.get("Allow"), "GET, OPTIONS");
    const parsed = ApiErrorSchema.safeParse(await res.json());
    assert(parsed.success, `${method} body must conform to ApiErrorSchema`);
  }
});

Deno.test("OPTIONS preflight returns 204 and echoes only allowed origins", async () => {
  const allowed = handleHealthRequest(
    new Request("http://localhost/health", { method: "OPTIONS", headers: { Origin: ORIGIN } }),
    [ORIGIN],
  );
  assertEquals(allowed.status, 204);
  assertEquals(allowed.headers.get("Access-Control-Allow-Origin"), ORIGIN);
  assertEquals(allowed.headers.get("Access-Control-Allow-Methods"), "GET, OPTIONS");
  assert(allowed.headers.get("Access-Control-Allow-Headers") !== null, "allow-headers missing");
  await allowed.body?.cancel();

  const denied = handleHealthRequest(
    new Request("http://localhost/health", {
      method: "OPTIONS",
      headers: { Origin: "https://evil.example.net" },
    }),
    [ORIGIN],
  );
  assertEquals(denied.status, 204);
  assertEquals(denied.headers.get("Access-Control-Allow-Origin"), null);
  await denied.body?.cancel();
});

Deno.test("wildcard origins are never honored", () => {
  assertEquals(parseAllowedOrigins("*, https://a.example.com").join(","), "https://a.example.com");
  assertEquals(parseAllowedOrigins(undefined).length, 0);
});

Deno.test("response bodies never contain environment secret values", async () => {
  const secret = "fake-secret-value-9f3b2c71";
  Deno.env.set("LLM_API_KEY", secret);
  Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", secret);
  try {
    const responses = [
      handleHealthRequest(new Request("http://localhost/health"), [ORIGIN]),
      handleHealthRequest(new Request("http://localhost/health", { method: "POST", body: "{}" }), [
        ORIGIN,
      ]),
      handleHealthRequest(new Request("http://localhost/health", { method: "OPTIONS" }), [ORIGIN]),
    ];
    for (const res of responses) {
      const text = await res.text();
      assert(!text.includes(secret), "secret leaked in response body");
      for (const [, value] of res.headers) {
        assert(!value.includes(secret), "secret leaked in response header");
      }
    }
  } finally {
    Deno.env.delete("LLM_API_KEY");
    Deno.env.delete("SUPABASE_SERVICE_ROLE_KEY");
  }
});
