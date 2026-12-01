import { describe, expect, test } from "vitest";
import { baseName, formatAgo, formatBytes, formatDuration } from "./format.ts";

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
});
