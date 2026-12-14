// How times, sizes and durations read on the page.

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MiB`;
}

export function formatDuration(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return "–";
  if (ms < 1000) return `${Math.round(ms)} ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(ms < 10_000 ? 2 : 1)} s`;
  return `${Math.floor(ms / 60_000)} m ${Math.round((ms % 60_000) / 1000)} s`;
}

/** "just now", "5 min ago", "3 h ago", "2 d ago", or the date. */
export function formatAgo(iso: string | undefined, now: number = Date.now()): string {
  if (iso === undefined) return "–";
  const then = Date.parse(iso);
  if (Number.isNaN(then)) return "–";
  const seconds = Math.round((now - then) / 1000);
  if (seconds < 45) return "just now";
  if (seconds < 3600) return `${Math.round(seconds / 60)} min ago`;
  if (seconds < 86_400) return `${Math.round(seconds / 3600)} h ago`;
  if (seconds < 30 * 86_400) return `${Math.round(seconds / 86_400)} d ago`;
  return iso.slice(0, 10);
}

/** `2026-03-04 05:06:07` in the person's own time zone. */
export function formatTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

/** How long since a moment, without "ago": "under a minute", "12 min", "3 h", "2 d". */
export function formatSince(iso: string | undefined, now: number = Date.now()): string {
  if (iso === undefined) return "–";
  const then = Date.parse(iso);
  if (Number.isNaN(then)) return "–";
  const minutes = Math.max(0, Math.round((now - then) / 60_000));
  if (minutes < 1) return "under a minute";
  if (minutes < 60) return `${minutes} min`;
  if (minutes < 24 * 60) return `${Math.round(minutes / 60)} h`;
  return `${Math.round(minutes / (24 * 60))} d`;
}

/** A moment on a timeline, in the person's own time zone: "14:02" today, "yesterday 14:02", else "03-04 14:02". */
export function formatClock(iso: string, now: number = Date.now()): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "–";
  const pad = (n: number) => String(n).padStart(2, "0");
  const clock = `${pad(date.getHours())}:${pad(date.getMinutes())}`;
  const day = (d: Date) => `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
  const today = new Date(now);
  if (day(date) === day(today)) return clock;
  const yesterday = new Date(now - 86_400_000);
  if (day(date) === day(yesterday)) return `yesterday ${clock}`;
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${clock}`;
}

/** The day of a moment, for a timeline's day rows: "today", "yesterday", else "03-04". */
export function formatDay(iso: string, now: number = Date.now()): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "–";
  if (date.toDateString() === new Date(now).toDateString()) return "today";
  if (date.toDateString() === new Date(now - 86_400_000).toDateString()) return "yesterday";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** "14:02", in the person's own time zone. */
export function formatHourMinute(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "–";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** A record's time in a table: "14:02:11" today, else "03-04 14:02". */
export function formatStamp(iso: string, now: number = Date.now()): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const pad = (n: number) => String(n).padStart(2, "0");
  const sameDay = new Date(now).toDateString() === date.toDateString();
  return sameDay
    ? `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
    : `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** A whole number with thousands separators: 1,234,567. */
export const formatCount = (n: number): string => Math.round(n).toLocaleString("en-US");

/** A share of 0 to 100 with one decimal, or a dash when there is nothing to divide. */
export const formatPercent = (pct: number | null): string => (pct === null ? "–" : `${pct.toFixed(1)}%`);

/** Dollars: two decimals, four when the amount is below a cent but not nothing. */
export const formatMoney = (dollars: number): string => (dollars === 0 || dollars >= 0.01 ? `$${dollars.toFixed(2)}` : `$${dollars.toFixed(4)}`);

export const shortCommit = (commit: string | undefined): string => (commit === undefined ? "–" : commit.slice(0, 7));

/** The last part of a path. */
export function baseName(path: string): string {
  const parts = path.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? path;
}