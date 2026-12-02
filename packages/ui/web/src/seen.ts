// Which tickets changed since the person last had them open. What was seen lives in this tab's sessionStorage, like the
// session itself; a new tab starts from what is there when it opens, so nothing is marked until something moves.
import { useEffect, useMemo, useState } from "react";
import type { UiTicket } from "../../src/types.ts";
import { changedKeys, fingerprint } from "./model.ts";

const SEEN_KEY = "jig-ui-seen";

function readSeen(): Record<string, string> | undefined {
  try {
    const raw = sessionStorage.getItem(SEEN_KEY);
    const value: unknown = raw === null ? undefined : JSON.parse(raw);
    return typeof value === "object" && value !== null ? (value as Record<string, string>) : undefined;
  } catch {
    return undefined;
  }
}

function writeSeen(seen: Record<string, string>): void {
  try {
    sessionStorage.setItem(SEEN_KEY, JSON.stringify(seen));
  } catch {
    // Without storage, what was seen lasts until the page is reloaded.
  }
}

/** The keys of the tickets that changed since they were last open. Opening a ticket marks it seen. */
export function useChanged(tickets: readonly UiTicket[] | undefined, open: string | undefined): ReadonlySet<string> {
  const [seen, setSeen] = useState<Record<string, string> | undefined>(readSeen);
  useEffect(() => {
    if (tickets === undefined) return;
    setSeen((before) => {
      let next = before ?? Object.fromEntries(tickets.map((ticket) => [ticket.key, fingerprint(ticket)]));
      const ticket = open === undefined ? undefined : tickets.find((one) => one.key === open);
      if (ticket !== undefined && next[ticket.key] !== fingerprint(ticket)) next = { ...next, [ticket.key]: fingerprint(ticket) };
      if (next !== before) writeSeen(next);
      return next;
    });
  }, [tickets, open]);
  return useMemo(() => (tickets === undefined || seen === undefined ? new Set<string>() : changedKeys(tickets, seen, open)), [tickets, seen, open]);
}
