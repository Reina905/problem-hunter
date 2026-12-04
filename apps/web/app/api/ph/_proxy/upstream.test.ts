import { describe, expect, it, vi } from "vitest";
import {
  DOWNLOAD_UPSTREAM_TIMEOUT_MS,
  JSON_UPSTREAM_TIMEOUT_MS,
  UPSTREAM_MAX_RESPONSE_BYTES,
  forwardUpstream,
  upstreamTimeoutMs,
  type UpstreamRequest,
} from "./upstream.ts";

const baseRequest: UpstreamRequest = {
  url: "https://upstream.example/functions/v1/research-status",
  method: "GET",
  headers: { "x-test": "1" },
  body: null,
  kind: "json",
};
const asFetch = (fn: (...args: unknown[]) => Promise<Response>): typeof fetch =>
  fn as unknown as typeof fetch;

describe("upstream timeouts", () => {
  it("uses 14 s for JSON, 29 s for downloads, and a 2 MiB cap", () => {
    expect(JSON_UPSTREAM_TIMEOUT_MS).toBe(14_000);
    expect(DOWNLOAD_UPSTREAM_TIMEOUT_MS).toBe(29_000);
    expect(upstreamTimeoutMs("json")).toBe(14_000);
    expect(upstreamTimeoutMs("download")).toBe(29_000);
    expect(UPSTREAM_MAX_RESPONSE_BYTES).toBe(2_097_152);
  });
});

describe("forwardUpstream", () => {
  it("returns status, headers, and body and passes bounded fetch options", async () => {
    const fetchMock = vi.fn(
      async () => new Response("hello", { status: 201, headers: { a: "b" } }),
    );
    const result = await forwardUpstream(asFetch(fetchMock), baseRequest);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.status).toBe(201);
    expect(new TextDecoder().decode(result.body)).toBe("hello");
    expect(result.headers.get("a")).toBe("b");
    const init = (fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1];
    expect(init.redirect).toBe("manual");
    expect(init.cache).toBe("no-store");
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it("maps a timeout abort to timeout", async () => {
    const timeoutError = new DOMException("timed out", "TimeoutError");
    const result = await forwardUpstream(
      asFetch(async () => {
        throw timeoutError;
      }),
      baseRequest,
    );
    expect(result).toEqual({ ok: false, failure: "timeout" });
    const abort = await forwardUpstream(
      asFetch(async () => {
        throw new DOMException("aborted", "AbortError");
      }),
      baseRequest,
    );
    expect(abort).toEqual({ ok: false, failure: "timeout" });
  });

  it("maps a transport failure to transport", async () => {
    const result = await forwardUpstream(
      asFetch(async () => {
        throw new TypeError("fetch failed");
      }),
      baseRequest,
    );
    expect(result).toEqual({ ok: false, failure: "transport" });
  });

  it("maps a declared oversize body to transport", async () => {
    const result = await forwardUpstream(
      asFetch(async () => new Response("x", { headers: { "content-length": "100" } })),
      baseRequest,
      10,
    );
    expect(result).toEqual({ ok: false, failure: "transport" });
  });

  it("maps an undeclared oversize streamed body to transport and accepts exactly the cap", async () => {
    const tooBig = await forwardUpstream(
      asFetch(async () => new Response(new Uint8Array(11))),
      baseRequest,
      10,
    );
    expect(tooBig).toEqual({ ok: false, failure: "transport" });
    const exact = await forwardUpstream(
      asFetch(async () => new Response(new Uint8Array(10))),
      baseRequest,
      10,
    );
    expect(exact.ok).toBe(true);
  });

  it("maps a body read error to transport and handles an empty body", async () => {
    const failing = new ReadableStream<Uint8Array>({
      pull() {
        throw new Error("boom");
      },
    });
    expect(
      await forwardUpstream(
        asFetch(async () => new Response(failing)),
        baseRequest,
      ),
    ).toEqual({ ok: false, failure: "transport" });
    const empty = await forwardUpstream(
      asFetch(async () => new Response(null, { status: 204 })),
      baseRequest,
    );
    expect(empty.ok && empty.body.byteLength).toBe(0);
  });
});
