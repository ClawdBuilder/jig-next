import { describe, expect, test } from "vitest";
import type { UiUsage } from "../../src/types.ts";
import { isMonth, monthChoices, monthOf, notesOf } from "./usage.ts";

const totals = { turns: 0, input: 0, cacheWrite: 0, cacheWrite1h: 0, cacheRead: 0, output: 0, tokens: 0, cacheHitPct: null, cost: 0, unpriced: 0 };
const report = (patch: Partial<UiUsage> = {}): UiUsage => ({
  schema: 1,
  month: "2026-03",
  total: totals,
  byModel: [],
  byAgent: [],
  byTicket: [],
  byDay: [],
  bySession: [],
  sessions: 0,
  unpricedModels: [],
  skippedLines: 0,
  skippedFiles: 0,
  ...patch,
});

describe("the months to choose from", () => {
  test("are this one and the eleven before it, newest first, across a year's end", () => {
    const months = monthChoices("2026-02", "2026-02");
    expect(months).toHaveLength(12);
    expect(months.slice(0, 3)).toEqual(["2026-02", "2026-01", "2025-12"]);
    expect(months.at(-1)).toBe("2025-03");
  });

  test("keep a month that was chosen earlier than that, in its place", () => {
    const months = monthChoices("2026-02", "2024-07");
    expect(months).toHaveLength(13);
    expect(months.at(-1)).toBe("2024-07");
    expect(monthChoices("2026-02", "2025-12")).toHaveLength(12);
  });

  test("are UTC months: the last second of January is January", () => {
    expect(monthOf(Date.UTC(2026, 0, 31, 23, 59, 59))).toBe("2026-01");
    expect(monthOf(Date.UTC(2026, 1, 1, 0, 0, 0))).toBe("2026-02");
    expect(isMonth("2026-12")).toBe(true);
    expect(["2026-13", "2026-00", "26-03", "2026-3", "2026-03-01", ""].map(isMonth)).toEqual([false, false, false, false, false, false]);
  });
});

describe("what a report needs said", () => {
  test("a model with no price is named, once, with how many turns it left out", () => {
    const notes = notesOf(report({ total: { ...totals, turns: 3, unpriced: 2 }, unpricedModels: ["acme-model-1"] }));
    expect(notes).toEqual({ unpriced: ["acme-model-1"], unpricedTurns: 2, skipped: undefined });
  });

  test("lines and files that were skipped are said together, in the singular or the plural", () => {
    expect(notesOf(report({ skippedLines: 1 })).skipped).toBe("Left out: 1 line that is not a record.");
    expect(notesOf(report({ skippedLines: 3, skippedFiles: 1 })).skipped).toBe("Left out: 3 lines that are not records and 1 file too large or unreadable.");
    expect(notesOf(report({ skippedFiles: 2 })).skipped).toBe("Left out: 2 files too large or unreadable.");
    expect(notesOf(report()).skipped).toBeUndefined();
  });
});
