import type { StageConcurrencyLimiter } from "./ports/stage-handler.ts";

export type ConcurrencyLimiter = StageConcurrencyLimiter;

/**
 * FIFO limiter: at most `maxConcurrency` operations run at once; the rest wait
 * in arrival order. A slot is released when the operation settles, including
 * after a failure, so a rejected operation never starves the queue (12.6).
 */
export function makeConcurrencyLimiter(maxConcurrency: number): ConcurrencyLimiter {
  if (!Number.isInteger(maxConcurrency) || maxConcurrency < 1) {
    throw new RangeError("maxConcurrency must be a positive integer");
  }
  let active = 0;
  const waiting: Array<() => void> = [];

  const release = (): void => {
    const next = waiting.shift();
    if (next) {
      // Hand the slot directly to the oldest waiter; `active` stays unchanged.
      next();
    } else {
      active -= 1;
    }
  };

  return {
    async run<T>(fn: () => Promise<T>): Promise<T> {
      if (active < maxConcurrency) {
        active += 1;
      } else {
        await new Promise<void>((resolve) => waiting.push(resolve));
      }
      try {
        return await fn();
      } finally {
        release();
      }
    },
  };
}
