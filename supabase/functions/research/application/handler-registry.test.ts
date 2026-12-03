import { describe, expect, it } from "vitest";
import { RESEARCH_STAGES } from "../domain/lifecycle.ts";
import { makeNoopHandler } from "../testing/test-stage-handlers.ts";
import { makeConcurrencyLimiter } from "./concurrency-limiter.ts";
import { makeHandlerRegistry } from "./handler-registry.ts";
import type { ResearchStage } from "./ports/stage-scheduler.ts";

const stages = RESEARCH_STAGES as readonly ResearchStage[];

describe("makeHandlerRegistry", () => {
  it("accepts a complete set and looks up the handler of every stage", () => {
    const handlers = stages.map((s) => makeNoopHandler(s));
    const registry = makeHandlerRegistry(handlers);
    expect(stages).toHaveLength(8);
    for (const [index, stage] of stages.entries()) {
      expect(registry.get(stage)).toBe(handlers[index]);
    }
  });

  it("rejects an omitted stage, naming it", () => {
    for (const omitted of stages) {
      const handlers = stages.filter((s) => s !== omitted).map((s) => makeNoopHandler(s));
      expect(() => makeHandlerRegistry(handlers)).toThrow(new RegExp(`Missing.*${omitted}`));
    }
  });

  it("rejects an empty set", () => {
    expect(() => makeHandlerRegistry([])).toThrow(/Missing/);
  });

  it("rejects two handlers for one stage, naming it", () => {
    const all = stages.map((s) => makeNoopHandler(s));
    expect(() => makeHandlerRegistry([...all, makeNoopHandler(stages[0]!)])).toThrow(
      new RegExp(`Duplicate.*${stages[0]}`),
    );
  });
});

/** An operation the test settles by hand, so no timers are involved. */
function controlledOperation(id: number, log: { started: number[]; active: number; peak: number }) {
  let settle!: (fail: boolean) => void;
  const fn = (): Promise<number> => {
    log.started.push(id);
    log.active += 1;
    log.peak = Math.max(log.peak, log.active);
    return new Promise<number>((resolve, reject) => {
      settle = (fail) => {
        log.active -= 1;
        if (fail) reject(new Error("boom"));
        else resolve(id);
      };
    });
  };
  return { fn, settle: (fail = false) => settle(fail) };
}

const flush = async (): Promise<void> => {
  for (let i = 0; i < 5; i += 1) await Promise.resolve();
};

describe("makeConcurrencyLimiter", () => {
  it("rejects a non-positive or non-integer maxConcurrency", () => {
    expect(() => makeConcurrencyLimiter(0)).toThrow(RangeError);
    expect(() => makeConcurrencyLimiter(1.5)).toThrow(RangeError);
  });

  it("never exceeds maxConcurrency and starts waiting operations in arrival order", async () => {
    const limiter = makeConcurrencyLimiter(2);
    const log = { started: [] as number[], active: 0, peak: 0 };
    const ops = [0, 1, 2, 3, 4].map((id) => controlledOperation(id, log));
    const runs = ops.map((op) => limiter.run(op.fn));
    await flush();
    expect(log.started).toEqual([0, 1]);

    ops[1]!.settle();
    await flush();
    expect(log.started).toEqual([0, 1, 2]);
    ops[0]!.settle();
    await flush();
    expect(log.started).toEqual([0, 1, 2, 3]);
    ops[3]!.settle();
    await flush();
    expect(log.started).toEqual([0, 1, 2, 3, 4]);
    ops[2]!.settle();
    ops[4]!.settle();

    await expect(Promise.all(runs)).resolves.toEqual([0, 1, 2, 3, 4]);
    expect(log.peak).toBe(2);
  });

  it("releases the slot after a failure so queued operations still run", async () => {
    const limiter = makeConcurrencyLimiter(1);
    const log = { started: [] as number[], active: 0, peak: 0 };
    const first = controlledOperation(0, log);
    const second = controlledOperation(1, log);
    const failing = limiter.run(first.fn);
    const queued = limiter.run(second.fn);
    await flush();
    expect(log.started).toEqual([0]);

    first.settle(true);
    await expect(failing).rejects.toThrow("boom");
    await flush();
    expect(log.started).toEqual([0, 1]);
    second.settle();
    await expect(queued).resolves.toBe(1);
    expect(log.peak).toBe(1);
  });

  it("releases the slot when the operation throws synchronously", async () => {
    const limiter = makeConcurrencyLimiter(1);
    await expect(
      limiter.run(() => {
        throw new Error("sync");
      }),
    ).rejects.toThrow("sync");
    await expect(limiter.run(() => Promise.resolve("ok"))).resolves.toBe("ok");
  });
});
