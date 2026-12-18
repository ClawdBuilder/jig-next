// Which view is open, remembered for this tab so a reload comes back to it.
export type View =
  | { kind: "ticket"; key?: string; doc?: string; from?: "operations" }
  | { kind: "inbox" }
  | { kind: "board" }
  | { kind: "activity"; blockedOnly?: boolean; days?: number }
  | { kind: "usage" }
  | { kind: "connections" }
  | { kind: "connection"; id: string }
  | { kind: "runs"; starting?: boolean; ticket?: string }
  | { kind: "run"; id: string; from?: "operations" }
  | { kind: "operations" }
  | { kind: "plugins" };

const VIEW_KEY = "jig-ui-view";
const MAX_ID = 120;

/** A stored view, or the tickets when there is none or it is not one. */
export function viewOf(value: unknown): View {
  if (typeof value !== "object" || value === null) return { kind: "ticket" };
  const view = value as Record<string, unknown>;
  if (view.kind === "inbox" || view.kind === "board" || view.kind === "usage" || view.kind === "connections" || view.kind === "plugins" || view.kind === "operations") {
    return { kind: view.kind };
  }
  if (view.kind === "runs") {
    // The ticket a Start form begins with: a key, so short and plain; anything else is dropped.
    const ticket = typeof view.ticket === "string" && view.ticket.length > 0 && view.ticket.length <= MAX_ID ? view.ticket : undefined;
    return { kind: "runs", ...(view.starting === true ? { starting: true } : {}), ...(ticket === undefined ? {} : { ticket }) };
  }
  if (view.kind === "run") {
    // A run's id is a uuid; the page only ever compares it with the ids the server gave.
    if (typeof view.id === "string" && view.id.length > 0 && view.id.length <= MAX_ID) {
      return { kind: "run", id: view.id, ...(view.from === "operations" ? { from: "operations" } : {}) };
    }
    return { kind: "runs" };
  }
  if (view.kind === "connection") {
    // A connection's id is a section's name, or "section:entry": short, and only ever compared with the ids of the cards.
    return typeof view.id === "string" && view.id.length > 0 && view.id.length <= MAX_ID ? { kind: "connection", id: view.id } : { kind: "connections" };
  }
  if (view.kind === "activity") {
    const days = typeof view.days === "number" && Number.isInteger(view.days) && view.days >= 1 && view.days <= 365 ? view.days : undefined;
    return { kind: "activity", ...(view.blockedOnly === true ? { blockedOnly: true } : {}), ...(days === undefined ? {} : { days }) };
  }
  const key = typeof view.key === "string" ? view.key : undefined;
  const doc = typeof view.doc === "string" ? view.doc : undefined;
  return {
    kind: "ticket",
    ...(key === undefined ? {} : { key }),
    ...(doc === undefined ? {} : { doc }),
    ...(view.from === "operations" ? { from: "operations" } : {}),
  };
}

export function storedView(): View {
  try {
    const raw = sessionStorage.getItem(VIEW_KEY);
    return viewOf(raw === null ? undefined : JSON.parse(raw));
  } catch {
    return { kind: "ticket" };
  }
}

export function storeView(view: View): void {
  try {
    sessionStorage.setItem(VIEW_KEY, JSON.stringify(view));
  } catch {
    // The view is remembered for this page only.
  }
}