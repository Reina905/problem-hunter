import type { IdGenerator } from "../application/ports/id-generator.ts";

/**
 * Test double: deterministic UUID-shaped ids (version 4 and variant bits set),
 * e.g. `00000000-0000-4000-8000-000000000001`.
 */
export class SequentialIdGenerator implements IdGenerator {
  private counter: number;

  constructor(start = 1) {
    this.counter = start;
  }

  nextId(): string {
    const suffix = (this.counter++).toString(16).padStart(12, "0");
    return `00000000-0000-4000-8000-${suffix}`;
  }
}
