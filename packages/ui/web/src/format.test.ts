import { describe, expect, test } from "vitest";
import {
  baseName,
  formatAgo,
  formatBytes,
  formatClock,
  formatCount,
  formatDay,
  formatDuration,
  formatHourMinute,
  formatMoney,
  formatPercent,
  formatSince,
  formatStamp,
} from "./format.ts";

describe("formatting", () => {
  test("sizes, durations, ages and names", () => {
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(2048)).toBe("2.0 KiB");
    expect(formatDuration(null)).toBe("–");
    expect(formatDuration(42)).toBe("42 ms");
    expect(formatDuration(1500)).toBe("1.50 s");
    expect(formatDuration(125_000)).toBe("2 m 5 s");
    const now = Date.parse("2026-03-04T12:00:00Z");
    expect(formatAgo("2026-03-04T11:59:50Z", now)).toBe("just now");
    expect(formatAgo("2026-03-04T11:00:00Z", now)).toBe("1 h ago");
    expect(formatAgo("not a date", now)).toBe("–");
    expect(baseName("/home/dev/work/orders-api")).toBe("orders-api");
  });

  test("counts, shares and dollars", () => {
    expect(formatCount(1234567)).toBe("1,234,567");
    expect(formatCount(0)).toBe("0");
    expect(formatCount(12.6)).toBe("13");
    expect(formatPercent(null)).toBe("–");
    expect(formatPercent(66.666)).toBe("66.7%");
    expect(formatPercent(0)).toBe("0.0%");
    expect(formatMoney(0)).toBe("$0.00");
    expect(formatMoney(7.4123)).toBe("$7.41");
    expect(formatMoney(0.0085)).toBe("$0.0085");
    expect(formatMoney(0.01)).toBe("$0.01");
  });

  test("times on a timeline and in a table", () => {
    const now = new Date(2026, 2, 4, 16, 0, 0).getTime();
    expect(formatSince(new Date(2026, 2, 4, 14, 0, 0).toISOString(), now)).toBe("2 h");
    expect(formatSince(new Date(2026, 2, 4, 15, 59, 50).toISOString(), now)).toBe("under a minute");
    expect(formatSince("nope", now)).toBe("–");
    expect(formatClock(new Date(2026, 2, 4, 14, 2).toISOString(), now)).toBe("14:02");
    expect(formatClock(new Date(2026, 2, 3, 9, 30).toISOString(), now)).toBe("yesterday 09:30");
    expect(formatClock(new Date(2026, 1, 20, 9, 30).toISOString(), now)).toBe("02-20 09:30");
    expect(formatStamp(new Date(2026, 2, 4, 14, 2, 11).toISOString(), now)).toBe("14:02:11");
    expect(formatStamp(new Date(2026, 2, 1, 14, 2, 11).toISOString(), now)).toBe("03-01 14:02");
    expect(formatDay(new Date(2026, 2, 4, 1, 0).toISOString(), now)).toBe("today");
    expect(formatDay(new Date(2026, 2, 3, 23, 0).toISOString(), now)).toBe("yesterday");
    expect(formatDay(new Date(2026, 1, 28, 23, 0).toISOString(), now)).toBe("02-28");
    expect(formatHourMinute(new Date(2026, 2, 4, 9, 5).toISOString())).toBe("09:05");
  });
});