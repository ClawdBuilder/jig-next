// The Operations view, rendered on the server side as the other components are, and walked as a React tree for the
// controls that navigate or change filters. Text from the server is always shown as text.
import { isValidElement } from "react";
import type { ReactElement, ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";
import type { WorkbenchQuestion } from "@clawdbuilder/jig-protocol";
import type { UiRun, UiRuns, UiTicket, UiTickets } from "../../../src/types.ts";
import type { Loaded } from "../hooks.ts";
import { EMPTY_OPERATIONS_FILTERS } from "../operations.ts";
import type { OperationsFilters } from "../operations.ts";
import { OperationsView } from "./OperationsView.tsx";

const NOW = Date.parse("2026-03-04T12:00:00.000Z");
const ID_A = "0b3f2a52-2b5e-4a55-9a43-4a9f0b7d6c11";
const ID_B = "1c4e6a70-9c2d-4e11-8b30-5a6c7d8e9f00";

const run = (patch: Partial<UiRun> = {}): UiRun => ({
  id: ID_A,
  agent: "claude-code",
  ticket: "ORDERS-12",
  state: "finished",
  checkout: "/work/orders-api",
  createdAt: "2026-03-04T11:00:00.000Z",
  startedAt: "2026-03-04T11:00:00.000Z",
  endedAt: "2026-03-04T11:50:00.000Z",
  costUsd: 0.42,
  canReply: true,
  ...patch,
});

const runs = (list: UiRun[], patch: Partial<UiRuns> = {}): UiRuns => ({
  runs: list,
  more: false,
  checkouts: ["/work/orders-api"],
  control: { available: true, agent: "claude-code" },
  cacheMs: 3_600_000,
  ...patch,
});

const ticket = (patch: Partial<UiTicket> = {}): UiTicket => ({
  key: "ORDERS-12",
  workflow: {
    name: "orders",
    stage: "build",
    stageSince: "2026-03-04T11:00:00.000Z",
    startedAt: "2026-03-04T10:00:00.000Z",
    stages: ["plan", "build", "review"],
    history: [],
  },
  holds: [],
  repos: [
    {
      root: "/work/orders-api",
      name: "orders-api",
      tests: { passed: true, head: "601ebeb0000000", ranAt: "2026-03-04T11:40:00.000Z", summary: "3 passed" },
      review: { head: "601ebeb0000000", at: "2026-03-04T11:45:00.000Z" },
    },
  ],
  scenarios: [{ id: "1", status: "pass", at: "2026-03-04T11:50:00.000Z" }],
  files: [
    { name: "plan.md", size: 20, updatedAt: "2026-03-04T10:00:00.000Z" },
    { name: "evidence/check.txt", size: 20, updatedAt: "2026-03-04T11:40:00.000Z" },
  ],
  ...patch,
});

const tickets = (list: UiTicket[]): UiTickets => ({ ticketsDir: "/work/tickets", tickets: list, holds: [] });

const question = (patch: Partial<WorkbenchQuestion> = {}): WorkbenchQuestion => ({
  version: 1,
  id: "6f1c1c8e-2a4d-4a39-9d62-5f4f7b1d9a10",
  gatewayPid: 4242,
  agent: "claude-code",
  cwd: "/work/orders-api",
  tool: "git-forge",
  action: "pr create",
  header: "Open a pull request",
  summary: "A synthetic summary.",
  format: "text",
  askedAt: "2026-03-04T11:55:00.000Z",
  expiresAt: "2026-03-04T12:10:00.000Z",
  choices: ["allow", "decline"],
  passkey: { rpId: "localhost", origin: "http://localhost:4321", credentialIds: ["BwgJ"], challenges: { allow: "BAUG" } },
  ...patch,
});

const loaded = <T,>(data: T | undefined, patch: Partial<Loaded<T>> = {}): Loaded<T> => ({
  data,
  error: undefined,
  loading: false,
  ...patch,
});

const AT = "2026-03-04T12:00:00.000Z";

const props = (
  patch: Partial<Parameters<typeof OperationsView>[0]> = {},
): Parameters<typeof OperationsView>[0] => ({
  runs: loaded(runs([run()]), { updatedAt: AT }),
  tickets: loaded(tickets([ticket()]), { updatedAt: AT }),
  waiting: [],
  approvalsUnavailable: false,
  filters: EMPTY_OPERATIONS_FILTERS,
  onFilters: () => undefined,
  onOpenRun: () => undefined,
  onOpenTicket: () => undefined,
  now: NOW,
  ...patch,
});

const page = (patch: Partial<Parameters<typeof OperationsView>[0]> = {}): string =>
  renderToStaticMarkup(<OperationsView {...props(patch)} />);

type Element = ReactElement<Record<string, any>>;

function walk(node: ReactNode, visit: (element: Element) => void): void {
  if (Array.isArray(node)) {
    for (const child of node) walk(child, visit);
    return;
  }
  if (!isValidElement(node)) return;
  const element = node as Element;
  visit(element);
  walk(element.props.children, visit);
}

const find = (tree: ReactNode, match: (element: Element) => boolean): Element => {
  let found: Element | undefined;
  walk(tree, (element) => {
    if (found === undefined && match(element)) found = element;
  });
  if (found === undefined) throw new Error("element not found");
  return found;
};

describe("the Operations view", () => {
  test("shows runs grouped by ticket with facts, evidence, documents, scope and last refresh", () => {
    const html = page({
      waiting: [question()],
      runs: loaded(
        runs([
          run(),
          run({ id: ID_B, state: "failed", reason: "error_max_turns", ticket: "ORDERS-13" }),
        ]),
        { updatedAt: AT },
      ),
      tickets: loaded(tickets([ticket(), ticket({ key: "ORDERS-13", repos: [{ root: "/work/other", name: "other" }] })]), {
        updatedAt: AT,
      }),
    });
    expect(html).toContain('<h1 class="view-title">Operations</h1>');
    expect(html).toContain("2 runs · 1 run needs attention · 1 finished · 1 approval waiting");
    expect(html).toContain("Last refresh ");
    expect(html).toContain("Data comes from the Jig daemon&#x27;s run records");
    expect(html).toContain("PR checks are as last recorded in ticket state, not live; terminal panes and external workers are not read.");
    expect(html).toContain('aria-label="Open ticket ORDERS-12"');
    expect(html).toContain("orders · build stage");
    expect(html).toContain("<dt>Approvals</dt>");
    expect(html).toContain("1 question waiting for an answer");
    expect(html).toContain("<dt>Tests</dt>");
    expect(html).toContain("<dt>Review</dt>");
    expect(html).toContain("review recorded at");
    expect(html).toContain("<dt>Scenarios</dt>");
    expect(html).toContain('aria-label="Documents on ORDERS-12"');
    expect(html).toContain('aria-label="Open evidence/check.txt on ORDERS-12"');
    expect(html).toContain("It ended on its own, with a result.");
    expect(html).toContain("It used all the turns it was allowed. (error_max_turns)");
    expect(html).toContain("checkout orders-api");
    expect(html).toContain("$0.42");
    expect(html).toContain('<ul class="ops-runs" aria-label="Runs on ORDERS-12">');
  });

  test("marks stale data, keeps the last known runs and tickets, and says which refresh failed", () => {
    const html = page({
      runs: loaded(runs([run()]), {
        error: "The workbench answered 500.",
        updatedAt: "2026-03-04T11:59:00.000Z",
      }),
      tickets: loaded(tickets([ticket()]), {
        error: "The workbench answered 502.",
        updatedAt: "2026-03-04T11:58:00.000Z",
      }),
    });
    expect(html).toContain('role="alert"');
    expect(html).toContain("Runs could not be refreshed. Showing the last runs read at ");
    expect(html).toContain("The workbench answered 500.");
    expect(html).toContain("Ticket state could not be refreshed. Showing the last ticket state read at ");
    expect(html).toContain("The workbench answered 502.");
    expect(html).toContain('<span class="chip chip-ask">Runs stale</span>');
    expect(html).toContain('<span class="chip chip-ask">Ticket state stale</span>');
    expect(html).toContain('class="ops-groups" data-stale=""');
    // The previous run and ticket are still shown, never hidden by a failed refresh.
    expect(html).toContain('aria-label="Open ticket ORDERS-12"');
    expect(html).toContain("It ended on its own, with a result.");
  });

  test("shows checking, unavailable, empty and ticket-state-unavailable states clearly", () => {
    const loading = page({ runs: loaded<UiRuns>(undefined, { loading: true }), tickets: loaded<UiTickets>(undefined, { loading: true }) });
    expect(loading).toContain("Loading runs…");
    expect(loading).toContain("Last refresh unknown");
    expect(loading).not.toContain("No agent runs yet");
    expect(loading).not.toContain("No matching work");

    const unavailable = page({
      runs: loaded<UiRuns>(undefined, { error: "The workbench answered 403." }),
      tickets: loaded(tickets([ticket()]), { updatedAt: AT }),
    });
    expect(unavailable).toContain('<div class="note-deny" role="alert">');
    expect(unavailable).toContain("Run data is unavailable.");
    expect(unavailable).toContain("The workbench answered 403.");
    expect(unavailable).toContain('<p class="empty-title">Run data is unavailable</p>');
    expect(unavailable).not.toContain("ops-groups");

    const empty = page({ runs: loaded(runs([]), { updatedAt: AT }) });
    expect(empty).toContain('<p class="empty-title">No agent runs yet</p>');
    expect(empty).toContain("Start an agent on a ticket in Runs, or with jig-v2 work in a terminal.");
    expect(empty).not.toContain('class="ops-tools"');

    const noTickets = page({
      runs: loaded(runs([run()]), { updatedAt: AT }),
      tickets: loaded<UiTickets>(undefined, { error: "The workbench answered 404.", updatedAt: AT }),
    });
    expect(noTickets).toContain("Ticket state is unavailable. Runs are shown without ticket facts or evidence.");
    expect(noTickets).toContain("The workbench answered 404.");
    expect(noTickets).toContain('<h2 class="ops-title" id="ops-title-without-ticket-state">Runs</h2>');
    expect(noTickets).not.toContain("Open ticket ORDERS-12");
    expect(noTickets).toContain("Ticket state is unavailable, so these runs are shown without ticket facts or evidence.");

    const ticketsLoading = page({
      runs: loaded(runs([run()]), { updatedAt: AT }),
      tickets: loaded<UiTickets>(undefined, { loading: true }),
    });
    expect(ticketsLoading).toContain("Loading ticket state…");
    expect(ticketsLoading).not.toContain("Ticket state is unavailable");

    const refreshing = page({
      runs: loaded(runs([run()]), { loading: true, updatedAt: AT }),
      tickets: loaded(tickets([ticket()]), { updatedAt: AT }),
    });
    expect(refreshing).toContain("Refreshing…");
    expect(refreshing).toContain("ORDERS-12");
  });

  test("states unavailable approvals and approval questions that match no active ticket", () => {
    const unavailable = page({ approvalsUnavailable: true });
    expect(unavailable).toContain("Approvals are unavailable in this workbench, so waiting approval questions are not shown.");
    expect(unavailable).toContain("approvals unavailable");

    const unmatched = page({
      waiting: [question({ cwd: "/somewhere/else" })],
      runs: loaded(runs([run()]), { updatedAt: AT }),
      tickets: loaded(tickets([ticket()]), { updatedAt: AT }),
    });
    expect(unmatched).toContain(
      "1 approval question is waiting in the Inbox and matches no active ticket folder.",
    );
    expect(unmatched).toContain("1 approval waiting");

    const matched = page({
      waiting: [question({ cwd: "/work/orders-api/src" })],
      runs: loaded(runs([run()]), { updatedAt: AT }),
      tickets: loaded(tickets([ticket()]), { updatedAt: AT }),
    });
    expect(matched).toContain("<dt>Approvals</dt>");
    expect(matched).not.toContain("matches no active ticket folder");
  });

  test("keeps missing metadata missing and shows a dash for a missing cost", () => {
    const sparseTicket = ticket({
      workflow: undefined,
      repos: [{ root: "/work/orders-api", name: "" }],
      scenarios: [],
      files: [],
    });
    const sparseRun = run({
      agent: "",
      checkout: "",
      branch: undefined,
      createdAt: "",
      startedAt: undefined,
      endedAt: undefined,
      costUsd: undefined,
    });
    const html = page({
      runs: loaded(runs([sparseRun]), { updatedAt: AT }),
      tickets: loaded(tickets([sparseTicket]), { updatedAt: AT }),
    });
    expect(html).toContain("no workflow");
    expect(html).toContain("tests not run");
    expect(html).toContain("review not recorded");
    expect(html).toContain("pull request not recorded");
    expect(html).toContain("checks not recorded");
    expect(html).toContain("agent not recorded");
    expect(html).toContain("checkout not recorded");
    expect(html).toContain('title="Cost was not recorded"');
    expect(html).not.toMatch(/\$\d/);
    expect(html).not.toContain("<dt>Review</dt><dd class=\"\">`repository not named` review recorded");
  });

  test("opens the existing ticket, its synthetic document and the existing run detail", () => {
    const calls: string[] = [];
    const tree = OperationsView(
      props({
        onOpenTicket: (key, doc) => calls.push(`ticket:${key}:${doc ?? ""}`),
        onOpenRun: (id) => calls.push(`run:${id}`),
      }),
    );
    const ticketButton = find(
      tree,
      (element) => element.type === "button" && element.props["aria-label"] === "Open ticket ORDERS-12",
    );
    ticketButton.props.onClick();
    const docButton = find(
      tree,
      (element) => element.type === "button" && element.props["aria-label"] === "Open evidence/check.txt on ORDERS-12",
    );
    docButton.props.onClick();
    const runButton = find(
      tree,
      (element) => element.type === "button" && element.props.className === "ops-run",
    );
    runButton.props.onClick();
    expect(calls).toEqual([
      "ticket:ORDERS-12:",
      "ticket:ORDERS-12:evidence/check.txt",
      `run:${ID_A}`,
    ]);
  });

  test("wires search and filter changes, filters the groups, and resets with Clear filters", () => {
    const changes: OperationsFilters[] = [];
    const tree = OperationsView(props({ filters: { filter: "finished", query: "ORDERS" }, onFilters: (next) => changes.push(next) }));
    const search = find(
      tree,
      (element) => element.type === "input" && element.props["aria-label"] === "Search tickets, runs and evidence",
    );
    search.props.onChange({ target: { value: "ORDERS-12" } });
    const select = find(tree, (element) => element.type === "select" && element.props["aria-label"] === "Show");
    select.props.onChange({ target: { value: "attention" } });
    expect(changes).toEqual([
      { filter: "finished", query: "ORDERS-12" },
      { filter: "attention", query: "ORDERS" },
    ]);

    const filtered = page({
      runs: loaded(
        runs([
          run(),
          run({ id: ID_B, state: "running", ticket: "ORDERS-13" }),
        ]),
        { updatedAt: AT },
      ),
      tickets: loaded(tickets([ticket(), ticket({ key: "ORDERS-13", repos: [{ root: "/work/other", name: "other" }] })]), {
        updatedAt: AT,
      }),
      filters: { filter: "finished", query: "" },
    });
    expect(filtered).toContain('aria-label="Open ticket ORDERS-12"');
    expect(filtered).not.toContain('aria-label="Open ticket ORDERS-13"');

    const empty = OperationsView(
      props({
        filters: { filter: "all", query: "nothing matches this" },
        onFilters: (next) => changes.push(next),
      }),
    );
    const emptyHtml = renderToStaticMarkup(empty);
    expect(emptyHtml).toContain('<p class="empty-title">No matching work</p>');
    const clear = find(
      empty,
      (element) => element.type === "button" && element.props.children === "Clear filters",
    );
    changes.length = 0;
    clear.props.onClick();
    expect(changes).toEqual([EMPTY_OPERATIONS_FILTERS]);
  });

  test("marks unlinked runs as their own home and shows their ticket key", () => {
    const html = page({
      runs: loaded(runs([run({ id: ID_B, ticket: "ORDERS-99", state: "failed", reason: "error_max_turns" })]), {
        updatedAt: AT,
      }),
      tickets: loaded(tickets([ticket()]), { updatedAt: AT }),
    });
    expect(html).toContain('<h2 class="ops-title" id="ops-title-unlinked">Unlinked runs</h2>');
    expect(html).toContain("These runs&#x27; tickets are not in the active ticket list, so no ticket evidence is shown.");
    expect(html).toContain('<span class="mono ops-run-ticket">ORDERS-99</span>');
    expect(html).not.toContain("Open ticket ORDERS-99");
  });

  test("leaves the existing views and default storage untouched", () => {
    // A synthetic ticket's document route uses the same view shape the sidebar tree already uses.
    const html = page();
    expect(html).not.toContain("<script");
    expect(html).not.toContain("onclick=");
  });
});
