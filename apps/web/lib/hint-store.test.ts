import { describe, expect, it } from "vitest";
import {
  MAX_HINTS,
  OWNERSHIP_KEY,
  PENDING_SAVE_KEY,
  makeHintStore,
  type OwnershipHint,
} from "./hint-store.ts";

class FakeStorage implements Storage {
  private readonly map = new Map<string, string>();
  throwOnSet = false;
  throwOnGet = false;
  get length(): number {
    return this.map.size;
  }
  clear(): void {
    this.map.clear();
  }
  getItem(key: string): string | null {
    if (this.throwOnGet) throw new Error("blocked");
    return this.map.get(key) ?? null;
  }
  key(index: number): string | null {
    return [...this.map.keys()][index] ?? null;
  }
  removeItem(key: string): void {
    this.map.delete(key);
  }
  setItem(key: string, value: string): void {
    if (this.throwOnSet) throw new Error("quota");
    this.map.set(key, value);
  }
}

const NOW = Date.parse("2030-01-01T00:00:00.000Z");
const FUTURE = "2030-01-02T00:00:00.000Z";
const PAST = "2029-12-31T00:00:00.000Z";

const anon = (sessionId: string, recordedAt = 1, expires = FUTURE): OwnershipHint => ({
  sessionId,
  kind: "anonymous",
  anonymousExpiresAt: expires,
  recordedAt,
});
const user = (sessionId: string, recordedAt = 1): OwnershipHint => ({
  sessionId,
  kind: "user",
  recordedAt,
});

function setup() {
  const storage = new FakeStorage();
  const store = makeHintStore(storage, () => NOW);
  return { storage, store };
}

describe("Hint_Store upsert and cap", () => {
  it("upserts one hint per session", () => {
    const { store } = setup();
    store.record(anon("a"));
    store.record(user("a", 2));
    expect(store.get("a")).toEqual(user("a", 2));
  });

  it("drops the oldest by recordedAt beyond 50 without requesting a credential clear", () => {
    const { store, storage } = setup();
    for (let i = 0; i < MAX_HINTS; i += 1) store.record(anon(`s${i}`, i + 10));
    store.record(user("new", 1000));
    const stored = JSON.parse(storage.getItem(OWNERSHIP_KEY) ?? "[]") as OwnershipHint[];
    expect(stored).toHaveLength(MAX_HINTS);
    expect(store.get("s0")).toBeNull();
    expect(store.get("new")).not.toBeNull();
    // Evicting the oldest anonymous hint leaves anonymous hints, and eviction reports nothing.
    expect(store.hasAnonymous()).toBe(true);
  });

  it("stores no field beyond the hint shape", () => {
    const { store, storage } = setup();
    store.record({ ...anon("a"), credential: "secret" } as unknown as OwnershipHint);
    expect(storage.getItem(OWNERSHIP_KEY)).not.toContain("secret");
  });
});

describe("Hint_Store expiry", () => {
  it("deletes an expired anonymous hint on get", () => {
    const { store, storage } = setup();
    storage.setItem(OWNERSHIP_KEY, JSON.stringify([anon("a", 1, PAST), user("b")]));
    expect(store.get("a")).toBeNull();
    expect(store.get("b")).not.toBeNull();
    expect(storage.getItem(OWNERSHIP_KEY)).not.toContain('"a"');
  });

  it("reports lastAnonymousRemoved only when no anonymous hint remains", () => {
    const { store, storage } = setup();
    storage.setItem(OWNERSHIP_KEY, JSON.stringify([anon("a", 1, PAST), anon("b")]));
    expect(store.pruneExpired()).toEqual({ lastAnonymousRemoved: false });
    storage.setItem(OWNERSHIP_KEY, JSON.stringify([anon("a", 1, PAST), user("u")]));
    expect(store.pruneExpired()).toEqual({ lastAnonymousRemoved: true });
    expect(store.pruneExpired()).toEqual({ lastAnonymousRemoved: false });
  });

  it("does not report a clear for absent hints", () => {
    const { store } = setup();
    expect(store.pruneExpired()).toEqual({ lastAnonymousRemoved: false });
    expect(store.hasAnonymous()).toBe(false);
  });
});

describe("Hint_Store conversion", () => {
  it("converts the last anonymous hint to user and reports the clear", () => {
    const { store } = setup();
    store.record(anon("a"));
    expect(store.convertToUser("a")).toEqual({ lastAnonymousRemoved: true });
    expect(store.get("a")?.kind).toBe("user");
  });

  it("does not report a clear while another anonymous hint remains", () => {
    const { store } = setup();
    store.record(anon("a"));
    store.record(anon("b"));
    expect(store.convertToUser("a")).toEqual({ lastAnonymousRemoved: false });
  });

  it("does not report a clear for a user hint or an unknown session", () => {
    const { store } = setup();
    store.record(user("u"));
    expect(store.convertToUser("u")).toEqual({ lastAnonymousRemoved: false });
    expect(store.convertToUser("missing")).toEqual({ lastAnonymousRemoved: false });
  });

  it("explicit delete never reports a clear", () => {
    const { store } = setup();
    store.record(anon("a"));
    expect(store.delete("a")).toEqual({ lastAnonymousRemoved: false });
    expect(store.get("a")).toBeNull();
  });
});

describe("Hint_Store memory fallback", () => {
  it("keeps hints in memory when setItem throws", () => {
    const { store, storage } = setup();
    storage.throwOnSet = true;
    store.record(anon("a"));
    expect(store.persistent).toBe(false);
    expect(store.get("a")).not.toBeNull();
    store.setPendingSave("a");
    expect(store.getPendingSave()?.sessionId).toBe("a");
  });

  it("uses memory when storage is null", () => {
    const store = makeHintStore(null, () => NOW);
    store.record(user("a"));
    expect(store.persistent).toBe(false);
    expect(store.get("a")).not.toBeNull();
  });

  it("treats unreadable storage as empty without a clear request", () => {
    const { store, storage } = setup();
    storage.throwOnGet = true;
    expect(store.get("a")).toBeNull();
    expect(store.pruneExpired()).toEqual({ lastAnonymousRemoved: false });
  });
});

describe("Hint_Store malformed data", () => {
  it.each([
    "not json",
    "{}",
    "42",
    "null",
    '[{"sessionId":"a"}]',
    '[{"sessionId":"a","kind":"anonymous","recordedAt":1}]',
  ])("treats %s as empty and overwrites it on write", (raw) => {
    const { store, storage } = setup();
    storage.setItem(OWNERSHIP_KEY, raw);
    expect(store.get("a")).toBeNull();
    store.record(user("b"));
    expect(JSON.parse(storage.getItem(OWNERSHIP_KEY) ?? "null")).toEqual([user("b")]);
  });

  it("keeps valid entries and skips invalid ones", () => {
    const { store, storage } = setup();
    storage.setItem(
      OWNERSHIP_KEY,
      JSON.stringify([user("ok"), { sessionId: 3 }, anon("bad", 1, "nope")]),
    );
    expect(store.get("ok")).not.toBeNull();
    expect(store.get("bad")).toBeNull();
  });

  it("ignores a malformed Pending_Save", () => {
    const { store, storage } = setup();
    storage.setItem(PENDING_SAVE_KEY, '{"sessionId":5}');
    expect(store.getPendingSave()).toBeNull();
  });
});

describe("Hint_Store Pending_Save", () => {
  it("sets, reads, and clears the Pending_Save", () => {
    const { store, storage } = setup();
    store.setPendingSave("a");
    expect(store.getPendingSave()).toEqual({ sessionId: "a", createdAt: NOW });
    store.clearPendingSave();
    expect(store.getPendingSave()).toBeNull();
    expect(storage.getItem(PENDING_SAVE_KEY)).toBeNull();
  });

  it("deletes it when the hint of its session has expired", () => {
    const { store, storage } = setup();
    storage.setItem(OWNERSHIP_KEY, JSON.stringify([anon("a", 1, PAST)]));
    storage.setItem(PENDING_SAVE_KEY, JSON.stringify({ sessionId: "a", createdAt: 1 }));
    expect(store.getPendingSave()).toBeNull();
    expect(storage.getItem(PENDING_SAVE_KEY)).toBeNull();
  });

  it("deletes it with the hint on explicit delete, and keeps others", () => {
    const { store } = setup();
    store.record(anon("a"));
    store.setPendingSave("a");
    store.delete("b");
    expect(store.getPendingSave()?.sessionId).toBe("a");
    store.delete("a");
    expect(store.getPendingSave()).toBeNull();
  });

  it("stores no credential", () => {
    const { store, storage } = setup();
    store.setPendingSave("a");
    expect(Object.keys(JSON.parse(storage.getItem(PENDING_SAVE_KEY) ?? "{}"))).toEqual([
      "sessionId",
      "createdAt",
    ]);
  });
});
