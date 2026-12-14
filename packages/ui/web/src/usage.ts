// What the Usage page needs besides the report: which months to offer, and which of the report's rows to show.
import type { UiUsage } from "../../src/types.ts";

/** `YYYY-MM`, UTC: the month the server counts as this one. */
export const monthOf = (time: number): string => new Date(time).toISOString().slice(0, 7);

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
export const isMonth = (value: string): boolean => MONTH.test(value);

/** The months to offer: this one and the eleven before it, newest first, and `chosen` if it is not among them. */
export function monthChoices(current: string, chosen: string): string[] {
  const [year, month] = current.split("-").map(Number) as [number, number];
  const months = Array.from({ length: 12 }, (_, back) => {
    const at = new Date(Date.UTC(year, month - 1 - back, 1));
    return at.toISOString().slice(0, 7);
  });
  return months.includes(chosen) ? months : [...months, chosen].sort().reverse();
}

/** How many sessions the page lists before "Show all". */
export const SESSIONS_SHOWN = 25;

export interface Notes {
  /** The models with no price, which a person adds under `usage.prices` in jig.json. */
  unpriced: string[];
  unpricedTurns: number;
  /** Lines and files the server skipped, said once. */
  skipped: string | undefined;
}

/** What to tell the person about a report besides its numbers. */
export function notesOf(report: UiUsage): Notes {
  const parts: string[] = [];
  if (report.skippedLines > 0) {
    parts.push(report.skippedLines === 1 ? "1 line that is not a record" : `${report.skippedLines} lines that are not records`);
  }
  if (report.skippedFiles > 0) parts.push(`${report.skippedFiles} file${report.skippedFiles === 1 ? "" : "s"} too large or unreadable`);
  return {
    unpriced: report.unpricedModels,
    unpricedTurns: report.total.unpriced,
    skipped: parts.length === 0 ? undefined : `Left out: ${parts.join(" and ")}.`,
  };
}
