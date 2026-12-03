import { describe, expect, it } from "vitest";

import { sameOwner, type Owner } from "./owner.ts";

const user = (userId: string): Owner => ({ kind: "user", userId });
const anon = (anonymousSessionId: string): Owner => ({ kind: "anonymous", anonymousSessionId });

describe("sameOwner", () => {
  it("is true for equal users", () => {
    expect(sameOwner(user("u1"), user("u1"))).toBe(true);
  });

  it("is false for unequal users", () => {
    expect(sameOwner(user("u1"), user("u2"))).toBe(false);
  });

  it("is true for equal anonymous sessions", () => {
    expect(sameOwner(anon("a1"), anon("a1"))).toBe(true);
  });

  it("is false for unequal anonymous sessions", () => {
    expect(sameOwner(anon("a1"), anon("a2"))).toBe(false);
  });

  it("is false for mixed kinds, even with the same identifier", () => {
    expect(sameOwner(user("x"), anon("x"))).toBe(false);
    expect(sameOwner(anon("x"), user("x"))).toBe(false);
  });
});
