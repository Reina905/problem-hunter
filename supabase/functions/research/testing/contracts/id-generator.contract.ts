import { describe, expect, it } from "vitest";

import type { IdGenerator } from "../../application/ports/id-generator.ts";

const UUID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Contract suite for any `IdGenerator` implementation. */
export function runIdGeneratorContractSuite(createGenerator: () => IdGenerator): void {
  describe("IdGenerator contract", () => {
    it("returns UUID-shaped strings", () => {
      const generator = createGenerator();
      for (let i = 0; i < 20; i += 1) {
        expect(generator.nextId()).toMatch(UUID_SHAPE);
      }
    });

    it("returns unique ids across many calls", () => {
      const generator = createGenerator();
      const ids = new Set<string>();
      const calls = 1000;
      for (let i = 0; i < calls; i += 1) {
        ids.add(generator.nextId());
      }
      expect(ids.size).toBe(calls);
    });
  });
}
