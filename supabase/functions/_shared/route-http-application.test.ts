import { describe, expect, it } from "vitest";
import {
  binaryResponse,
  EXPOSED_HEADERS,
  statusForApplicationErrorCode,
  statusForErrorCode,
} from "./route-http.ts";

const ORIGIN = "https://app.example.test";
const requestFrom = (origin?: string): Request =>
  new Request("https://example.test/x", origin ? { headers: { origin } } : {});

describe("statusForApplicationErrorCode", () => {
  it("maps the five application codes", () => {
    expect(statusForApplicationErrorCode("RESEARCH_NOT_COMPLETE")).toBe(409);
    expect(statusForApplicationErrorCode("PAYLOAD_TOO_LARGE")).toBe(413);
    expect(statusForApplicationErrorCode("UNSUPPORTED_MEDIA_TYPE")).toBe(415);
    expect(statusForApplicationErrorCode("METHOD_NOT_ALLOWED")).toBe(405);
    expect(statusForApplicationErrorCode("ANONYMOUS_ACCESS_EXPIRED")).toBe(401);
    expect(statusForApplicationErrorCode("ALREADY_SAVED")).toBe(409);
  });

  it("falls back to statusForErrorCode for every other code", () => {
    for (const code of ["VALIDATION_FAILED", "FORBIDDEN", "NOT_FOUND", "LIMIT_EXCEEDED", "X"]) {
      expect(statusForApplicationErrorCode(code)).toBe(statusForErrorCode(code));
    }
    expect(statusForApplicationErrorCode("UNKNOWN_CODE")).toBe(500);
    // Prototype keys are not codes of the application table.
    expect(statusForApplicationErrorCode("constructor")).toBe(statusForErrorCode("constructor"));
  });
});

describe("binaryResponse", () => {
  const body = new Uint8Array([1, 2, 3, 4, 5]);

  it("sets the download, caching, and exposure headers", async () => {
    const response = binaryResponse(body, "application/zip", "my-slug.zip", requestFrom(ORIGIN), [
      ORIGIN,
    ]);
    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toBe("application/zip");
    expect(response.headers.get("Content-Disposition")).toBe('attachment; filename="my-slug.zip"');
    expect(response.headers.get("Content-Length")).toBe("5");
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(response.headers.get("Vary")).toBe("Origin");
    expect(response.headers.get("Access-Control-Expose-Headers")).toBe(EXPOSED_HEADERS);
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(body);
  });

  it("echoes only an allow-listed origin and never a wildcard", () => {
    const allowed = binaryResponse(body, "text/markdown", "a.md", requestFrom(ORIGIN), [ORIGIN]);
    expect(allowed.headers.get("Access-Control-Allow-Origin")).toBe(ORIGIN);
    const foreign = binaryResponse(
      body,
      "text/markdown",
      "a.md",
      requestFrom("https://evil.test"),
      [ORIGIN],
    );
    expect(foreign.headers.get("Access-Control-Allow-Origin")).toBeNull();
    const none = binaryResponse(body, "text/markdown", "a.md", requestFrom(), [ORIGIN]);
    expect(none.headers.get("Access-Control-Allow-Origin")).toBeNull();
    const wildcard = binaryResponse(body, "text/markdown", "a.md", requestFrom("*"), []);
    expect(wildcard.headers.get("Access-Control-Allow-Origin")).toBeNull();
  });
});
