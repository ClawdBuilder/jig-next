import { describe, expect, test } from "vitest";
import type { WorkbenchQuestion } from "@clawdbuilder/jig-protocol";
import type { UiRun, UiRuns, UiTicket, UiTickets } from "../../src/types.ts";
import type { Loaded } from "./hooks.ts";
import {
  EMPTY_OPERATIONS_FILTERS,
  buildOperations,
  filterOperations,
  opsMetaOf,
  runNeedsAttention,
  runOutcomeText,
  runSublineOf,
  sourceStatusOf,
  ticketMetaOf,
} from "./operations.ts";

const NOW = Date.parse("2026-03-04T12:00:00.000Z");
const ID_A = "0b3f2a52-2b5e-4a55-9a43-4a9f0b7d6c11";
const ID_B = "1c4e6a70-9c2d-4e11-8b30-5a6c7d8e9f00";
const ID_C = "2d5f7b81-0d3e-4f22-9c41-6b7d8e9f0a11";
const ID_D = "3e608c92-1e4f-4a33-8d52-7c8e9f0a1b22";

const run = (patch: Partial<UiRun> = {}): UiRun => ({
  id: ID_A,
  agent: "claude-code",
  ticket: "ORDERS-12",
  state: "finished",
  checkout: "/work/orders-api",
  createdAt: "2026-03-04T11:00:00.000Z",
  startedAt: "2026-03-04T11:00:00.000Z",
  endedAt: "2026-03-04T11:50:00.000Z",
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
  repos: [{ root: "/work/orders-api", name: "orders-api" }],
  scenarios: [],
  files: [],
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

describe("how a source stands", () => {
  test("moves from loading to unavailable, ready, refreshing and stale without losing previous data", () => {
    expect(sourceStatusOf(loaded(undefined, { loading: true }))).toBe("loading");
    expect(sourceStatusOf(loaded(undefined, { error: "The workbench answered 500." }))).toBe("unavailable");
    expect(sourceStatusOf(loaded(undefined))).toBe("unavailable");
    const data = runs([run()]);
    expect(sourceStatusOf(loaded(data))).toBe("ready");
    expect(sourceStatusOf(loaded(data, { loading: true }))).toBe("refreshing");
    expect(sourceStatusOf(loaded(data, { error: "The workbench answered 500.", updatedAt: "2026-03-04T11:59:00.000Z" }))).toBe(
      "stale",
    );
    expect(sourceStatusOf(loaded(data, { error: undefined }))).toBe("ready");
  });
});

describe("what a run needs", () => {
  test("says which ended runs need attention, and keeps a person's stop quiet", () => {
    expect(runNeedsAttention(run({ state: "running" }))).toBe(false);
    expect(runNeedsAttention(run({ state: "finished" }))).toBe(false);
    expect(runNeedsAttention(run({ state: "failed" }))).toBe(true);
    expect(runNeedsAttention(run({ state: "stopped", reason: "stopped" }))).toBe(false);
    expect(runNeedsAttention(run({ state: "stopped", reason: "no-init" }))).toBe(true);
    // A stop with no recorded reason might not have been a person's stop, so it asks.
    expect(runNeedsAttention(run({ state: "stopped" }))).toBe(true);
  });

  test("keeps a finished run, a failure and a missing value distinct in words", () => {
    expect(runOutcomeText(run({ state: "running" }))).toBeUndefined();
    expect(runOutcomeText(run({ state: "finished" }))).toBe("It ended on its own, with a result.");
    expect(runOutcomeText(run({ state: "failed", reason: "error_max_turns" }))).toBe(
      "It used all the turns it was allowed. (error_max_turns)",
    );
    const sparse = runSublineOf(
      run({
        agent: "",
        checkout: "",
        branch: undefined,
        createdAt: "",
        startedAt: undefined,
        endedAt: undefined,
        costUsd: undefined,
        resumedFrom: ID_B,
      }),
      NOW,
    );
    expect(sparse).toContain("agent not recorded");
    expect(sparse).toContain("checkout not recorded");
    expect(sparse).toContain("started time not recorded");
    expect(sparse).toContain(`continues ${ID_B.slice(0, 8)}`);
    expect(sparse).not.toContain("branch");
    expect(sparse).not.toContain("ended");
    expect(sparse).not.toMatch(/manager|worker/i);
  });

  test("describes a ticket's workflow in the group heading", () => {
    expect(ticketMetaOf(ticket(), NOW)).toBe("orders · build stage, for 1 h");
    expect(ticketMetaOf(ticket({ workflow: undefined }), NOW)).toBe("no workflow");
  });
});

describe("grouping operations by ticket", () => {
  test("puts actionable tickets first, keeps runs of one ticket together, and gives unlinked runs one home at the end", () => {
    const waiting = [question({ id: "q1", cwd: "/work/orders-api/src" })];
    const model = buildOperations({
      runs: runs([
        run({ id: ID_A, ticket: "ORDERS-12", state: "finished" }),
        run({ id: ID_B, ticket: "ORDERS-12", state: "failed", reason: "error_max_turns" }),
        run({ id: ID_C, ticket: "ORDERS-13", state: "running", startedAt: "2026-03-04T11:30:00.000Z" }),
        run({ id: ID_D, ticket: "ORDERS-99", state: "finished" }),
      ]),
      tickets: tickets([ticket(), ticket({ key: "ORDERS-13", repos: [{ root: "/work/other", name: "other" }] })]),
      waiting,
      now: NOW,
    });
    expect(model.groups.map((group) => group.title)).toEqual(["ORDERS-12", "ORDERS-13", "Unlinked runs"]);
    expect(model.groups.map((group) => group.kind)).toEqual(["ticket", "ticket", "unlinked"]);
    expect(model.groups[0]?.needsAttention).toBe(true);
    expect(model.groups[0]?.runs.map((item) => item.id)).toEqual([ID_B, ID_A]);
    expect(model.groups[0]?.facts.map((fact) => fact.label)).toContain("Approvals");
    expect(model.groups[0]?.facts.find((fact) => fact.id === "approvals")?.text).toBe("1 question waiting for an answer");
    expect(model.groups[1]?.needsAttention).toBe(false);
    expect(model.groups[1]?.runs.map((item) => item.id)).toEqual([ID_C]);
    expect(model.groups[2]?.runs.map((item) => item.id)).toEqual([ID_D]);
    expect(model.unmatchedApprovals).toBe(0);
  });

  test("counts waiting approvals that match no active ticket folder, without attaching them to one", () => {
    const model = buildOperations({
      runs: runs([run()]),
      tickets: tickets([ticket()]),
      waiting: [question({ id: "q1", cwd: "/somewhere/else" })],
      now: NOW,
    });
    expect(model.unmatchedApprovals).toBe(1);
    expect(model.groups[0]?.facts.map((fact) => fact.label)).not.toContain("Approvals");
  });

  test("shows runs without ticket state as one group and never invents ticket facts", () => {
    const model = buildOperations({
      runs: runs([
        run({ id: ID_A, state: "finished" }),
        run({ id: ID_B, state: "failed", ticket: "ORDERS-13" }),
      ]),
      tickets: undefined,
      waiting: [question()],
      now: NOW,
    });
    expect(model.groups).toHaveLength(1);
    expect(model.groups[0]).toMatchObject({
      id: "without-ticket-state",
      kind: "without-ticket-state",
      title: "Runs",
      facts: [],
      needsAttention: true,
    });
    expect(model.groups[0]?.runs.map((item) => item.id)).toEqual([ID_B, ID_A]);
    expect(model.unmatchedApprovals).toBe(1);
  });

  test("shows no group when there are no runs or no run data", () => {
    expect(buildOperations({ runs: runs([]), tickets: tickets([ticket()]), waiting: [], now: NOW }).groups).toEqual([]);
    expect(buildOperations({ runs: undefined, tickets: tickets([ticket()]), waiting: [], now: NOW }).groups).toEqual([]);
  });
});

describe("the facts a ticket carries", () => {
  const factsOf = (value: UiTicket, waiting: WorkbenchQuestion[] = [], now = NOW) => {
    const model = buildOperations({ runs: runs([run({ ticket: value.key })]), tickets: tickets([value]), waiting, now });
    return model.groups[0]?.facts ?? [];
  };

  test("keeps a finished run, an approval, recorded review evidence and a merged change separate", () => {
    const merged = ticket({
      workflow: {
        name: "orders",
        stage: "review",
        stageSince: "2026-03-04T11:00:00.000Z",
        startedAt: "2026-03-04T10:00:00.000Z",
        stages: ["plan", "build", "review"],
        planApproved: { at: "2026-03-04T10:30:00.000Z", scenarios: 2 },
        history: [],
      },
      repos: [
        {
          root: "/work/orders-api",
          name: "orders-api",
          tests: { passed: true, head: "601ebeb0000000", ranAt: "2026-03-04T11:40:00.000Z", summary: "3 passed" },
          review: { head: "601ebeb0000000", at: "2026-03-04T11:45:00.000Z" },
          pullRequest: {
            number: 12,
            state: "MERGED",
            checks: { pass: 2, fail: 0, pending: 0, skipped: 0, total: 2 },
          },
        },
      ],
      scenarios: [{ id: "1", status: "pass", at: "2026-03-04T11:50:00.000Z" }],
      ticketStatus: { name: "In Progress", category: "indeterminate", at: "2026-03-04T11:55:00.000Z" },
    });
    const facts = factsOf(merged, [question()]);
    const labels = facts.map((fact) => fact.label);
    expect(labels).toContain("Approvals");
    expect(labels).toContain("Review");
    expect(labels).toContain("Tests");
    expect(labels).toContain("Merged change");
    expect(labels).toContain("Checks");
    expect(labels).toContain("Scenarios");
    expect(labels).toContain("Plan");
    expect(labels).toContain("Tracker");
    const review = facts.find((fact) => fact.label === "Review");
    expect(review?.text).toContain("review recorded at `601ebeb`");
    expect(review?.text).not.toMatch(/approved|merged|passed/i);
    const mergedFact = facts.find((fact) => fact.label === "Merged change");
    expect(mergedFact?.text).toBe("`orders-api` pull request #12 merged");
    const checks = facts.find((fact) => fact.label === "Checks");
    expect(checks?.text).toBe("`orders-api` checks: 2 of 2 pass (last recorded)");
    expect(checks?.attention).toBe(false);
    const scenarios = facts.find((fact) => fact.label === "Scenarios");
    expect(scenarios?.text).toBe("1 of 2 passed, 1 not recorded");
    const done = run({ state: "finished" });
    expect(runOutcomeText(done)).toBe("It ended on its own, with a result.");
    expect(facts.some((fact) => /manager|worker/i.test(`${fact.label} ${fact.text}`))).toBe(false);
  });

  test("keeps missing metadata missing and never shows a missing check or test as passed", () => {
    const sparse = ticket({
      repos: [{ root: "/work/orders-api", name: "" }],
      scenarios: [],
      workflow: undefined,
    });
    const facts = factsOf(sparse);
    const text = facts.map((fact) => `${fact.label}: ${fact.text}`).join("\n");
    expect(text).toContain("Tests: `repository not named` tests not run");
    expect(text).toContain("Review: `repository not named` review not recorded");
    expect(text).toContain("Pull request: `repository not named` pull request not recorded");
    expect(text).toContain("Checks: `repository not named` checks not recorded");
    expect(text).toContain("Scenarios: none recorded");
    expect(text).not.toContain("passed");
    expect(facts.some((fact) => fact.attention)).toBe(false);
  });

  test("marks a failed test, a failing check, a pending check and an unreadable pull request as needing a look", () => {
    const failing = ticket({
      repos: [
        {
          root: "/work/orders-api",
          name: "orders-api",
          tests: { passed: false, head: "abc1234", ranAt: "2026-03-04T11:40:00.000Z", summary: "1 failed" },
          pullRequest: {
            number: 12,
            state: "OPEN",
            checks: { pass: 1, fail: 1, pending: 0, total: 2 },
          },
        },
      ],
      scenarios: [{ id: "1", status: "fail", at: "2026-03-04T11:50:00.000Z", reason: "timeout" }],
    });
    const facts = factsOf(failing);
    expect(facts.find((fact) => fact.label === "Tests")?.tone).toBe("deny");
    expect(facts.find((fact) => fact.label === "Tests")?.attention).toBe(true);
    expect(facts.find((fact) => fact.label === "Checks")?.tone).toBe("deny");
    expect(facts.find((fact) => fact.label === "Checks")?.attention).toBe(true);
    expect(facts.find((fact) => fact.label === "Scenarios")?.tone).toBe("deny");
    expect(facts.find((fact) => fact.label === "Scenarios")?.attention).toBe(true);

    const unreadable = ticket({
      repos: [{ root: "/work/orders-api", name: "orders-api", pullRequest: { error: "Forge answered 503." } }],
    });
    const pr = factsOf(unreadable).find((fact) => fact.label === "Pull request");
    expect(pr?.text).toBe("`orders-api` pull request unreadable");
    expect(pr?.tone).toBe("deny");
    expect(pr?.attention).toBe(true);

    const pending = ticket({
      repos: [
        {
          root: "/work/orders-api",
          name: "orders-api",
          pullRequest: { number: 12, state: "OPEN", checks: { pass: 1, fail: 0, pending: 1, total: 2 } },
        },
      ],
    });
    expect(factsOf(pending).find((fact) => fact.label === "Checks")?.tone).toBe("ask");
    expect(factsOf(pending).find((fact) => fact.label === "Checks")?.attention).toBe(true);
  });

  test("shows holds, workflow problems and a plan's recorded scenario count", () => {
    const held = ticket({
      holds: [
        {
          ticket: "ORDERS-12",
          workflow: "orders",
          stage: "build",
          until: "tests-pass-at-head",
          calls: ["git push"],
          repos: ["orders-api"],
        },
      ],
      problem: "the workflow file cannot be read",
      workflow: {
        name: "orders",
        stage: "build",
        stageSince: "2026-03-04T11:00:00.000Z",
        startedAt: "2026-03-04T10:00:00.000Z",
        stages: ["plan", "build"],
        planApproved: { at: "2026-03-04T10:30:00.000Z", scenarios: 3 },
        history: [],
      },
    });
    const facts = factsOf(held);
    expect(facts.find((fact) => fact.label === "Hold")?.text).toBe("git push waits for tests-pass-at-head");
    expect(facts.find((fact) => fact.label === "Workflow")?.text).toBe("unreadable: the workflow file cannot be read");
    expect(facts.find((fact) => fact.label === "Plan")?.text).toBe("approved with 3 scenarios planned");
  });
});

describe("filtering operations", () => {
  const model = buildOperations({
    runs: runs([
      run({ id: ID_A, ticket: "ORDERS-12", state: "finished", agent: "claude-code" }),
      run({ id: ID_B, ticket: "ORDERS-12", state: "failed", agent: "opencode", reason: "error_max_turns" }),
      run({ id: ID_C, ticket: "ORDERS-13", state: "running", agent: "claude-code", checkout: "/work/tools" }),
      run({ id: ID_D, ticket: "ORDERS-99", state: "stopped", agent: "pi", reason: "stopped" }),
    ]),
    tickets: tickets([
      ticket(),
      ticket({ key: "ORDERS-13", repos: [{ root: "/work/tools", name: "tools" }] }),
    ]),
    waiting: [],
    now: NOW,
  });

  test("filters by needing attention, and by run state", () => {
    const attention = filterOperations(model.groups, { ...EMPTY_OPERATIONS_FILTERS, filter: "attention" });
    expect(attention.map((group) => group.title)).toEqual(["ORDERS-12"]);
    expect(attention[0]?.runs.map((item) => item.id)).toEqual([ID_B]);

    expect(
      filterOperations(model.groups, { ...EMPTY_OPERATIONS_FILTERS, filter: "running" }).map((group) => ({
        title: group.title,
        runs: group.runs.map((item) => item.id),
      })),
    ).toEqual([{ title: "ORDERS-13", runs: [ID_C] }]);
    expect(
      filterOperations(model.groups, { ...EMPTY_OPERATIONS_FILTERS, filter: "finished" }).flatMap((group) =>
        group.runs.map((item) => item.id),
      ),
    ).toEqual([ID_A]);
    expect(
      filterOperations(model.groups, { ...EMPTY_OPERATIONS_FILTERS, filter: "failed" }).flatMap((group) =>
        group.runs.map((item) => item.id),
      ),
    ).toEqual([ID_B]);
    expect(
      filterOperations(model.groups, { ...EMPTY_OPERATIONS_FILTERS, filter: "stopped" }).flatMap((group) =>
        group.runs.map((item) => item.id),
      ),
    ).toEqual([ID_D]);
  });

  test("keeps a ticket with only ticket-level attention under Needs attention", () => {
    const withApproval = buildOperations({
      runs: runs([run({ state: "finished" })]),
      tickets: tickets([ticket()]),
      waiting: [question()],
      now: NOW,
    });
    const shown = filterOperations(withApproval.groups, { ...EMPTY_OPERATIONS_FILTERS, filter: "attention" });
    expect(shown.map((group) => group.title)).toEqual(["ORDERS-12"]);
    expect(shown[0]?.runs).toHaveLength(1);
  });

  test("searches ticket text, facts, agents, run ids and checkouts, trimming spaces", () => {
    expect(
      filterOperations(model.groups, { ...EMPTY_OPERATIONS_FILTERS, query: "  ORDERS-13 " }).map((group) => group.title),
    ).toEqual(["ORDERS-13"]);
    expect(
      filterOperations(model.groups, { ...EMPTY_OPERATIONS_FILTERS, query: "opencode" }).flatMap((group) =>
        group.runs.map((item) => item.id),
      ),
    ).toEqual([ID_B]);
    expect(
      filterOperations(model.groups, { ...EMPTY_OPERATIONS_FILTERS, query: ID_C.slice(0, 8) }).flatMap((group) =>
        group.runs.map((item) => item.id),
      ),
    ).toEqual([ID_C]);
    // A ticket text match keeps its runs as context; a fact text match also finds the ticket.
    expect(
      filterOperations(model.groups, { ...EMPTY_OPERATIONS_FILTERS, query: "ORDERS-12" })[0]?.runs,
    ).toHaveLength(2);
    expect(
      filterOperations(model.groups, { ...EMPTY_OPERATIONS_FILTERS, query: "pull request not recorded" }).map(
        (group) => group.title,
      ),
    ).toEqual(["ORDERS-12", "ORDERS-13"]);
    expect(filterOperations(model.groups, { ...EMPTY_OPERATIONS_FILTERS, query: "no such thing" })).toEqual([]);
  });

  test("combines search with a state filter and returns every group for an empty query", () => {
    expect(
      filterOperations(model.groups, { filter: "all", query: "   " }).map((group) => group.title),
    ).toEqual(["ORDERS-12", "ORDERS-13", "Unlinked runs"]);
    expect(
      filterOperations(model.groups, { filter: "failed", query: "claude-code" }),
    ).toEqual([]);
    expect(
      filterOperations(model.groups, { filter: "failed", query: "opencode" }).flatMap((group) =>
        group.runs.map((item) => item.id),
      ),
    ).toEqual([ID_B]);
  });
});

describe("the Operations summary line", () => {
  test("counts runs, attention, running, finished and stopped, and waiting approvals", () => {
    const data = runs(
      [
        run({ id: ID_A, state: "finished" }),
        run({ id: ID_B, state: "running" }),
        run({ id: ID_C, state: "failed" }),
        run({ id: ID_D, state: "stopped", reason: "stopped" }),
      ],
      { more: true },
    );
    expect(opsMetaOf(data, 1, false)).toBe(
      "4+ runs · 1 run needs attention · 1 running · 1 finished · 1 stopped · 1 approval waiting",
    );
    expect(opsMetaOf(runs([]), 0, false)).toBe("No agent runs recorded");
    expect(opsMetaOf(undefined, 0, false)).toBe("Agent runs and ticket evidence");
    expect(opsMetaOf(runs([run({ state: "running" })]), 2, true)).toBe(
      "1 run · no run needs attention · 1 running · 2 approvals waiting · approvals unavailable",
    );
  });
});
