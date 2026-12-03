import type { Clock } from "../application/ports/clock.ts";

/** Test double: a clock whose time is set and advanced explicitly. */
export class FixedClock implements Clock {
  private current: Date;

  constructor(initial: Date = new Date("2025-01-01T00:00:00.000Z")) {
    this.current = new Date(initial.getTime());
  }

  now(): Date {
    return new Date(this.current.getTime());
  }

  set(time: Date): void {
    this.current = new Date(time.getTime());
  }

  advanceMs(milliseconds: number): void {
    this.current = new Date(this.current.getTime() + milliseconds);
  }

  advanceSeconds(seconds: number): void {
    this.advanceMs(seconds * 1000);
  }
}
