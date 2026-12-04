import { describe, expect, it } from "vitest";
import { checkSameOrigin } from "./same-origin.ts";

const URL_ = "https://app.example/api/ph/research-status";
const make = (headers: Record<string, string>, url = URL_): Request =>
  new Request(url, { headers });

describe("checkSameOrigin", () => {
  it.each([
    ["same-origin", true],
    ["same-site", false],
    ["cross-site", false],
    ["none", false],
    ["", false],
  ])("Sec-Fetch-Site %j -> %s", (value, expected) => {
    expect(checkSameOrigin(make({ "sec-fetch-site": value }))).toBe(expected);
  });

  it("gives Sec-Fetch-Site precedence over Origin", () => {
    expect(
      checkSameOrigin(make({ "sec-fetch-site": "cross-site", origin: "https://app.example" })),
    ).toBe(false);
    expect(
      checkSameOrigin(make({ "sec-fetch-site": "same-origin", origin: "https://evil.example" })),
    ).toBe(true);
  });

  it("falls back to an exact Origin comparison", () => {
    expect(checkSameOrigin(make({ origin: "https://app.example" }))).toBe(true);
    expect(checkSameOrigin(make({ origin: "https://evil.example" }))).toBe(false);
    expect(checkSameOrigin(make({ origin: "null" }))).toBe(false);
  });

  it("rejects port and scheme mismatches", () => {
    expect(checkSameOrigin(make({ origin: "https://app.example:8443" }))).toBe(false);
    expect(checkSameOrigin(make({ origin: "http://app.example" }))).toBe(false);
    expect(checkSameOrigin(make({ origin: "https://app.example.evil.example" }))).toBe(false);
    expect(
      checkSameOrigin(make({ origin: "https://app.example:3000" }, "https://app.example:3000/x")),
    ).toBe(true);
    expect(
      checkSameOrigin(make({ origin: "https://app.example" }, "https://app.example:3000/x")),
    ).toBe(false);
  });

  it("rejects a request with neither header", () => {
    expect(checkSameOrigin(make({}))).toBe(false);
  });
});
