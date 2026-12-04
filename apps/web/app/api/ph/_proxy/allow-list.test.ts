import { describe, expect, it } from "vitest";
import {
  PROXY_ALLOW_LIST,
  PROXY_ROUTE_NAMES,
  filterQueryParams,
  lookupProxyRoute,
} from "./allow-list.ts";

describe("allow-list", () => {
  it("has exactly 17 frozen entries", () => {
    expect(PROXY_ROUTE_NAMES).toHaveLength(17);
    expect(Object.keys(PROXY_ALLOW_LIST).sort()).toEqual([...PROXY_ROUTE_NAMES].sort());
    expect(Object.isFrozen(PROXY_ALLOW_LIST)).toBe(true);
    for (const spec of Object.values(PROXY_ALLOW_LIST)) {
      expect(Object.isFrozen(spec)).toBe(true);
      expect(Object.isFrozen(spec.queryParams)).toBe(true);
    }
  });

  it("uses POST for mutations and no body for GET routes", () => {
    for (const [name, spec] of Object.entries(PROXY_ALLOW_LIST)) {
      if (spec.method === "GET") {
        expect(spec.maxBodyBytes, name).toBe(0);
      } else {
        expect(spec.maxBodyBytes, name).toBeGreaterThan(0);
        expect(spec.queryParams, name).toEqual([]);
      }
    }
    expect(PROXY_ALLOW_LIST["research-create"].maxBodyBytes).toBe(8192);
    expect(PROXY_ALLOW_LIST["research-delete"]).toMatchObject({
      method: "POST",
      maxBodyBytes: 1024,
      identity: "selector",
      kind: "json",
    });
    expect(PROXY_ALLOW_LIST["research-save"].identity).toBe("both");
    expect(PROXY_ALLOW_LIST["credential-clear"].kind).toBe("local");
    expect(PROXY_ALLOW_LIST["export-kiro-spec"].kind).toBe("download");
  });

  it("looks up allow-listed names and rejects everything else", () => {
    expect(lookupProxyRoute("evidence")?.method).toBe("GET");
    for (const name of [
      "",
      "unknown",
      "Evidence",
      "cache-stats",
      "__proto__",
      "constructor",
      "toString",
      "hasOwnProperty",
    ]) {
      expect(lookupProxyRoute(name), name).toBeNull();
    }
  });

  it("forwards only allowed query parameters, keeping repeated values in order", () => {
    const spec = PROXY_ALLOW_LIST["pain-point-detail"];
    const filtered = filterQueryParams(
      spec,
      new URLSearchParams(
        "sessionId=s1&evil=1&painPointId=a&painPointId=b&x-anonymous-credential=z",
      ),
    );
    expect(filtered.toString()).toBe("sessionId=s1&painPointId=a&painPointId=b");
    expect(
      filterQueryParams(PROXY_ALLOW_LIST["credential-clear"], new URLSearchParams("a=1")).size,
    ).toBe(0);
  });
});
