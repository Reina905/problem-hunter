import { afterEach, describe, expect, it, vi } from "vitest";
import { consoleProxyLog, makeProxyLogEntry } from "./proxy-log.ts";

afterEach(() => vi.restoreAllMocks());

describe("makeProxyLogEntry", () => {
  it("builds the entry with rounded, non-negative duration", () => {
    expect(
      makeProxyLogEntry({
        requestId: "r1",
        route: "research-status",
        status: 200,
        startedAtMs: 1000,
        nowMs: 1012.6,
      }),
    ).toEqual({
      event: "proxy_request",
      requestId: "r1",
      route: "research-status",
      status: 200,
      durationMs: 13,
    });
    expect(
      makeProxyLogEntry({ requestId: "r", route: null, status: 404, startedAtMs: 10, nowMs: 5 }),
    ).toMatchObject({ route: "unknown", durationMs: 0 });
  });

  it("contains only the five fixed keys and no secrets", () => {
    const entry = makeProxyLogEntry({
      requestId: "r1",
      route: "research-save",
      status: 502,
      startedAtMs: 0,
      nowMs: 5,
    });
    expect(Object.keys(entry).sort()).toEqual(
      ["durationMs", "event", "requestId", "route", "status"].sort(),
    );
    const serialized = JSON.stringify(entry).toLowerCase();
    for (const word of ["cookie", "credential", "token", "authorization", "query", "body"]) {
      expect(serialized).not.toContain(word);
    }
  });

  it("writes one JSON line to stderr", () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const entry = makeProxyLogEntry({
      requestId: "r1",
      route: null,
      status: 404,
      startedAtMs: 0,
      nowMs: 1,
    });
    consoleProxyLog(entry);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(spy.mock.calls[0]?.[0]))).toEqual(entry);
  });
});
