import { describe, expect, it } from "vitest";

import { exportPeriod } from "./export-period.ts";

const DAY = 86_400;
const t = (iso: string): number => Date.parse(iso);

interface Case {
  readonly name: string;
  readonly nowMs: number;
  readonly periodSeconds: number;
  readonly start: string;
  readonly secondsRemaining: number;
}

// Feature: application, Property 5: The Export_Period is the epoch-aligned window containing the instant
// Validates: Requirements 27.4
const cases: readonly Case[] = [
  {
    name: "first second of a day window",
    nowMs: t("2025-03-10T00:00:00.000Z"),
    periodSeconds: DAY,
    start: "2025-03-10T00:00:00.000Z",
    secondsRemaining: DAY,
  },
  {
    name: "last second of a day window",
    nowMs: t("2025-03-10T23:59:59.000Z"),
    periodSeconds: DAY,
    start: "2025-03-10T00:00:00.000Z",
    secondsRemaining: 1,
  },
  {
    name: "last millisecond of a window still has 1 second remaining",
    nowMs: t("2025-03-10T23:59:59.999Z"),
    periodSeconds: DAY,
    start: "2025-03-10T00:00:00.000Z",
    secondsRemaining: 1,
  },
  {
    name: "exact boundary belongs to the next window",
    nowMs: t("2025-03-11T00:00:00.000Z"),
    periodSeconds: DAY,
    start: "2025-03-11T00:00:00.000Z",
    secondsRemaining: DAY,
  },
  {
    name: "leap day",
    nowMs: t("2024-02-29T12:00:00.000Z"),
    periodSeconds: DAY,
    start: "2024-02-29T00:00:00.000Z",
    secondsRemaining: DAY / 2,
  },
  {
    name: "last second of leap day rolls into March 1",
    nowMs: t("2024-03-01T00:00:00.000Z"),
    periodSeconds: DAY,
    start: "2024-03-01T00:00:00.000Z",
    secondsRemaining: DAY,
  },
  {
    name: "one-hour window mid-way",
    nowMs: t("2025-03-10T10:15:30.000Z"),
    periodSeconds: 3600,
    start: "2025-03-10T10:00:00.000Z",
    secondsRemaining: 2670,
  },
  {
    name: "epoch instant",
    nowMs: 0,
    periodSeconds: 60,
    start: "1970-01-01T00:00:00.000Z",
    secondsRemaining: 60,
  },
];

describe("exportPeriod", () => {
  it.each(cases)("$name", ({ nowMs, periodSeconds, start, secondsRemaining }) => {
    const period = exportPeriod(nowMs, periodSeconds);

    expect(period.start.toISOString()).toBe(start);
    expect((period.start.getTime() / 1000) % periodSeconds).toBe(0);
    expect(period.end.getTime() - period.start.getTime()).toBe(periodSeconds * 1000);
    expect(period.start.getTime()).toBeLessThanOrEqual(nowMs);
    expect(nowMs).toBeLessThan(period.end.getTime());
    expect(period.secondsRemaining).toBe(secondsRemaining);
    expect(period.secondsRemaining).toBeGreaterThanOrEqual(1);
    expect(period.secondsRemaining).toBeLessThanOrEqual(periodSeconds);
  });

  it.each([0, -1, 1.5, Number.NaN])("rejects periodSeconds %s", (periodSeconds) => {
    expect(() => exportPeriod(1_000, periodSeconds)).toThrow(RangeError);
  });

  it("rejects a non-finite instant", () => {
    expect(() => exportPeriod(Number.NaN, 60)).toThrow(RangeError);
  });
});
