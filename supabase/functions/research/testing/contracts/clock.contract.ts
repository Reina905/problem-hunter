import { describe, expect, it } from "vitest";

import type { Clock } from "../../application/ports/clock.ts";

/** Contract suite for any `Clock` implementation (real or test double). */
export function runClockContractSuite(createClock: () => Clock): void {
  describe("Clock contract", () => {
    it("returns a valid Date", () => {
      const now = createClock().now();
      expect(now).toBeInstanceOf(Date);
      expect(Number.isNaN(now.getTime())).toBe(false);
    });

    it("never goes backwards across successive calls", () => {
      const clock = createClock();
      let previous = clock.now().getTime();
      for (let i = 0; i < 100; i += 1) {
        const current = clock.now().getTime();
        expect(current).toBeGreaterThanOrEqual(previous);
        previous = current;
      }
    });
  });
}
