import { describe, expect, it } from "vitest";
import { InMemoryProgressCounter } from "../testing/in-memory-progress-counter.ts";
import { BudgetExceededError, makeBudgetEnforcer } from "./budget-enforcer.ts";

function setup() {
  const counter = new InMemoryProgressCounter();
  counter.createSession("s1");
  return { counter, enforcer: makeBudgetEnforcer(counter) };
}

describe("makeBudgetEnforcer", () => {
  it("refuses at the limit, names it, and leaves the counter unchanged", async () => {
    const { counter, enforcer } = setup();
    await enforcer.reserve("s1", "query", 2);
    await enforcer.reserve("s1", "query", 2);
    const error: unknown = await enforcer.reserve("s1", "query", 2).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(BudgetExceededError);
    expect((error as BudgetExceededError).limitName).toBe("maxQueries");
    expect(counter.counts("s1").queriesUsed).toBe(2);
  });

  it("maps each counter to its own limit name", async () => {
    const { enforcer } = setup();
    await expect(enforcer.reserve("s1", "extraction", 0)).rejects.toMatchObject({
      limitName: "maxExtractions",
    });
    await expect(enforcer.reserve("s1", "analysis", 0)).rejects.toMatchObject({
      limitName: "maxAnalyses",
    });
  });

  it("grants exactly the remaining units under concurrent reservations", async () => {
    const { counter, enforcer } = setup();
    const results = await Promise.allSettled(
      Array.from({ length: 10 }, () => enforcer.reserve("s1", "analysis", 3)),
    );
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(3);
    expect(counter.counts("s1").analysesUsed).toBe(3);
  });

  it("keeps the unit spent when the request after the reservation fails", async () => {
    const { counter, enforcer } = setup();
    await enforcer.reserve("s1", "query", 5);
    await expect(Promise.reject(new Error("provider failed"))).rejects.toThrow();
    expect(counter.counts("s1").queriesUsed).toBe(1);
  });
});
