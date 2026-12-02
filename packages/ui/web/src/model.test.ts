import { describe, expect, test } from "vitest";
import type { UiStatus, UiTicket, UiTickets } from "../../src/types.ts";
import {
  activityPresetOf,
  boardOf,
  changedKeys,
  checksOf,
  commandIn,
  fingerprint,
  inboxOf,
  orderFiles,
  pastEvents,
  repoStateOf,
  scenarioCells,
  stagesOf,
  tickParts,
  upcomingStages,
} from "./model.ts";

const ticket = (patch: Partial<UiTicket> = {}): UiTicket => ({
  key: "ORD-1482",
  workflow: {
    name: "acme-delivery",
    stage: "deliver",
    stageSince: "2026-03-04T14:02:00Z",
    startedAt: "2026-03-03T09:00:00Z",
    stages: ["research", "plan", "build", "review", "deliver", "qa"],
    planApproved: { at: "2026-03-03T10:00:00Z", scenarios: 3 },
    history: [
      { at: "2026-03-03T09:00:00Z", via: "start", from: null, to: "research" },
      { at: "2026-03-04T12:15:00Z", via: "advance", from: "build", to: "review" },
      { at: "2026-03-04T14:02:00Z", via: "advance", from: "review", to: "deliver" },
    ],
  },
  holds: [],
  repos: [
    {
      root: "/work/orders-api",
      name: "orders-api",
      tests: { passed: true, head: "601ebeb0000000", ranAt: "2026-03-04T13:58:00Z", summary: "954 pass" },
      review: { head: "601ebeb0000000", at: "2026-03-04T12:14:00Z" },
    },
  ],
  scenarios: [
    { id: "1", status: "pass", at: "2026-03-04T14:01:00Z" },
    { id: "2", status: "fail", at: "2026-03-04T14:01:00Z" },
  ],
  files: [
    { name: "notes.md", size: 1, updatedAt: "2026-03-04T10:00:00Z" },
    { name: "evidence/a.md", size: 1, updatedAt: "2026-03-04T10:00:00Z" },
    { name: "plan.md", size: 1, updatedAt: "2026-03-04T10:00:00Z" },
  ],
  ...patch,
});

describe("a ticket", () => {
  test("lists plan.md, then notes.md, then the rest", () => {
    expect(orderFiles(ticket().files).map((file) => file.name)).toEqual(["plan.md", "notes.md", "evidence/a.md"]);
  });

  test("knows its stages, the current one and what comes next", () => {
    expect(stagesOf(ticket()).current).toBe(4);
    expect(upcomingStages(ticket())).toEqual(["qa"]);
    expect(stagesOf(ticket({ workflow: undefined }))).toEqual({ stages: [], current: -1 });
  });

  test("tells its past newest first, without the move into the current stage", () => {
    const events = pastEvents(ticket());
    expect(events.map((event) => event.kind)).toEqual(["tests", "stage", "review", "plan", "stage"]);
    expect(events.some((event) => event.kind === "stage" && event.stage === "deliver")).toBe(false);
    expect(events.at(-1)).toMatchObject({ kind: "stage", stage: "research", first: true });
    expect(events[0]).toMatchObject({ kind: "tests", head: "601ebeb" });
  });

  test("counts its scenarios against the plan", () => {
    expect(scenarioCells(ticket())).toEqual({ cells: ["pass", "fail", "open"], planned: 3, pass: 1, fail: 1, waived: 0 });
  });

  test("words its checks, with a tone only when they need attention", () => {
    expect(checksOf({ pass: 9, fail: 0, pending: 0, total: 9 })).toEqual({ text: "9 of 9 pass", tone: "quiet" });
    expect(checksOf({ pass: 3, fail: 0, pending: 6, total: 9 }).tone).toBe("ask");
    expect(checksOf({ pass: 3, fail: 1, pending: 5, total: 9 })).toEqual({ text: "1 of 9 failing", tone: "deny" });
  });
});

describe("text with backticks", () => {
  test("finds the quoted jig command and marks the quoted parts", () => {
    expect(commandIn("Run `jig setup pi` or `pi install x`")).toBe("jig setup pi");
    expect(commandIn("Run `pi install x`")).toBeUndefined();
    expect(tickParts("Run `jig setup pi` now")).toEqual([
      { text: "Run ", code: false },
      { text: "jig setup pi", code: true },
      { text: " now", code: false },
    ]);
    expect(tickParts("a ` b")).toEqual([{ text: "a ` b", code: false }]);
  });
});

describe("the board", () => {
  const at = (key: string, stage: string, since: string, patch: Partial<UiTicket> = {}): UiTicket => {
    const base = ticket();
    if (base.workflow === undefined) throw new Error("the fixture has a workflow");
    return ticket({ key, workflow: { ...base.workflow, stage, stageSince: since }, ...patch });
  };
  const keys = (lane: ReturnType<typeof boardOf>[number]) => lane.columns.map((column) => [column.stage, column.tickets.map((one) => one.key)]);

  test("has a column per stage of the workflow, in its order, empty ones too", () => {
    const [lane] = boardOf([at("ORD-2", "build", "2026-03-04T10:00:00Z"), at("ORD-1", "deliver", "2026-03-04T10:00:00Z")]);
    expect(lane?.workflow).toBe("acme-delivery");
    expect(lane === undefined ? [] : keys(lane)).toEqual([
      ["research", []],
      ["plan", []],
      ["build", ["ORD-2"]],
      ["review", []],
      ["deliver", ["ORD-1"]],
      ["qa", []],
    ]);
  });

  test("follows the workflow when its stages change", () => {
    const changed = at("ORD-1", "build", "2026-03-04T10:00:00Z");
    if (changed.workflow !== undefined) changed.workflow.stages = ["plan", "build", "ship"];
    expect(boardOf([changed])[0]?.columns.map((column) => column.stage)).toEqual(["plan", "build", "ship"]);
  });

  test("keeps a ticket whose stage the workflow no longer has, in a column at the end", () => {
    const [lane] = boardOf([at("ORD-1", "triage", "2026-03-04T10:00:00Z")]);
    expect(lane?.columns.at(-1)).toMatchObject({ stage: "triage", gone: true, tickets: [{ key: "ORD-1" }] });
  });

  test("puts unreadable, then held, then the longest in the stage first", () => {
    const hold = { ticket: "ORD-3", workflow: "acme-delivery", stage: "build", until: "tests-pass-at-head", calls: [], repos: [] };
    const column = boardOf([
      at("ORD-1", "build", "2026-03-01T10:00:00Z"),
      at("ORD-2", "build", "2026-02-01T10:00:00Z"),
      at("ORD-3", "build", "2026-03-02T10:00:00Z", { holds: [hold] }),
      at("ORD-4", "build", "2026-03-03T10:00:00Z", { problem: "state.json is not JSON" }),
    ])[0]?.columns.find((one) => one.stage === "build");
    expect(column?.tickets.map((one) => one.key)).toEqual(["ORD-4", "ORD-3", "ORD-2", "ORD-1"]);
  });

  test("gives each workflow its own row, and the tickets with none the last", () => {
    const other = at("OPS-7", "triage", "2026-03-04T10:00:00Z");
    if (other.workflow !== undefined) Object.assign(other.workflow, { name: "acme-ops", stages: ["triage", "fix"] });
    const { workflow: _none, ...bare } = ticket({ key: "ORD-9" });
    const lanes = boardOf([bare, other, at("ORD-1", "build", "2026-03-04T10:00:00Z")]);
    expect(lanes.map((lane) => lane.workflow)).toEqual(["acme-delivery", "acme-ops", null]);
    expect(lanes[2]?.columns).toMatchObject([{ stage: "no workflow", tickets: [{ key: "ORD-9" }] }]);
  });

  test("says a repository's state in a word or two", () => {
    const repo = ticket().repos[0];
    if (repo === undefined) throw new Error("the fixture has a repository");
    expect(repoStateOf(repo)).toEqual({ text: "tests pass", tone: "quiet" });
    expect(repoStateOf({ ...repo, pullRequest: { number: 12, state: "OPEN", checks: { pass: 2, fail: 1, pending: 0, total: 3 } } })).toEqual({
      text: "#12 open",
      tone: "deny",
    });
    expect(repoStateOf({ ...repo, pullRequest: { number: 12, isDraft: true } })).toEqual({ text: "#12 draft", tone: "quiet" });
    expect(repoStateOf({ root: "/work/web", name: "web" })).toEqual({ text: "no tests yet", tone: "quiet" });
  });
});

describe("a lens command", () => {
  test("opens Activity with its filters instead of being copied", () => {
    expect(activityPresetOf("jig lens --days 7 --only-blocked")).toEqual({ days: 7, blockedOnly: true });
    expect(activityPresetOf("jig lens")).toEqual({ days: 1, blockedOnly: false });
    expect(activityPresetOf("jig lens --days 900")).toEqual({ days: 1, blockedOnly: false });
    expect(activityPresetOf("jig lensing")).toBeUndefined();
    expect(activityPresetOf("jig doctor")).toBeUndefined();
  });
});

describe("what changed", () => {
  test("is a ticket whose fingerprint moved, or a new one, but never the open one", () => {
    const one = ticket();
    const two = ticket({ key: "PAY-311" });
    const seen = { [one.key]: fingerprint(one), [two.key]: fingerprint(two) };
    expect(changedKeys([one, two], seen, undefined).size).toBe(0);
    const moved = ticket({ key: "PAY-311", holds: [{ ticket: "PAY-311", workflow: "w", stage: "s", until: "review-done", calls: ["pr create"], repos: [] }] });
    expect([...changedKeys([one, moved], seen, undefined)]).toEqual(["PAY-311"]);
    expect(changedKeys([one, moved], seen, "PAY-311").size).toBe(0);
    expect([...changedKeys([one, ticket({ key: "NEW-1" })], seen, undefined)]).toEqual(["NEW-1"]);
  });
});

describe("the inbox", () => {
  const status = (patch: Partial<UiStatus> = {}): UiStatus => ({
    generatedAt: "2026-03-04T12:00:00Z",
    configFile: { path: "/c/jig.json", exists: true, source: "file" },
    extendsFiles: [],
    problems: [],
    stateDir: "/s",
    ticketsDir: "/t",
    secretBackends: [],
    agents: [],
    doctor: [],
    connectors: [],
    connectorProblems: [],
    upstreams: [],
    upstreamProblems: [],
    skills: { sources: [], overlays: [], problems: [] },
    commands: [],
    ...patch,
  });

  test("puts problems first, then holds, then today's blocked calls", () => {
    const hold = { ticket: "ORD-1482", workflow: "acme-delivery", stage: "deliver", until: "tests-pass-at-head", calls: ["git push"], repos: [] };
    const tickets: UiTickets = { ticketsDir: "/t", tickets: [ticket({ holds: [hold] })], holds: [] };
    const items = inboxOf(
      tickets,
      status({
        doctor: [
          { status: "warn", label: "hooks", fix: "jig setup claude-code" },
          { status: "warn", label: "pi settings", fix: "Run `jig setup pi` or `pi install x`" },
          { status: "ok", label: "fine" },
          { status: "error", label: "config" },
        ],
        upstreams: [
          {
            name: "github",
            pinMode: "strict",
            pin: { state: "drifted" },
            commands: [
              { label: "Accept", command: "jig pin github --accept" },
              { label: "Check", command: "jig pin github --check" },
            ],
          },
        ],
      }),
      {
        generatedAt: "",
        configFile: "",
        configProblems: 0,
        stateDir: "",
        ticketsDir: null,
        tickets: { active: 1, withWorkflow: 1 },
        holds: 1,
        agents: { detected: 0, names: [] },
        today: { date: "2026-03-04", calls: 9, decisions: 0, blocked: 2, errors: 0, turns: 0 },
      },
    );
    expect(items.map((item) => [item.group, item.tone])).toEqual([
      ["problems", "deny"],
      ["problems", "deny"],
      ["problems", "ask"],
      ["problems", "ask"],
      ["held", "ask"],
      ["blocked", "ask"],
    ]);
    expect(items.find((item) => item.id === "pin-github")?.command).toBe("jig pin github --check");
    expect(items.find((item) => item.title === "hooks")?.command).toBe("jig setup claude-code");
    expect(items.find((item) => item.title === "pi settings")?.command).toBe("jig setup pi");
    expect(items.find((item) => item.group === "held")?.ticket).toBe("ORD-1482");
    expect(items.at(-1)?.title).toBe("2 calls were blocked today");
  });

  test("is empty when nothing needs the person", () => {
    expect(inboxOf({ ticketsDir: "/t", tickets: [ticket()], holds: [] }, status(), undefined)).toEqual([]);
  });
});