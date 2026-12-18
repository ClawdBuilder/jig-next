import type { WorkbenchQuestion } from "@clawdbuilder/jig-protocol";
import { describe, expect, test } from "vitest";
import type { UiApprovals, UiStatus, UiTicket, UiTickets } from "../../src/types.ts";
import {
  activityPresetOf,
  announcementOf,
  approvalsPlace,
  boardOf,
  changedKeys,
  checksOf,
  closesIn,
  commandIn,
  fingerprint,
  inboxOf,
  mismatchOf,
  newQuestions,
  orderFiles,
  pageTitle,
  pastEvents,
  pathInside,
  questionLine,
  questionsInside,
  jiraLink,
  repoStateOf,
  rowStatus,
  scenarioCells,
  stagesOf,
  statusBoxOf,
  tickParts,
  upcomingStages,
  waitingQuestions,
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
    expect(checksOf({ pass: 3, fail: 0, pending: 0, skipped: 2, total: 5 })).toEqual({
      text: "3 of 5 pass, 2 skipped",
      tone: "quiet",
    });
    expect(checksOf({ pass: 0, fail: 0, pending: 0, skipped: 2, total: 2 })).toEqual({
      text: "no check ran: 2 skipped",
      tone: "ask",
    });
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

describe("the tracker's status on a card", () => {
  const NOW = Date.parse("2026-03-04T15:00:00Z");
  const status = (name: string, category: string, extra: object = {}) => ({ name, category, at: "2026-03-04T14:55:00Z", ...extra });
  const withPr = (state: string): UiTicket["repos"] => [{ root: "/work/orders-api", name: "orders-api", pullRequest: { number: 12, state } }];
  const lastStage = (patch: Partial<UiTicket> = {}): UiTicket => {
    const base = ticket();
    if (base.workflow === undefined) throw new Error("the fixture has a workflow");
    return ticket({ workflow: { ...base.workflow, stage: "qa" }, ...patch });
  };

  test("shows the status name with its age in the title, and nothing before a read has worked", () => {
    expect(statusBoxOf(ticket(), NOW)).toBeUndefined();
    expect(statusBoxOf(ticket({ ticketStatus: status("In Progress", "indeterminate") }), NOW)).toEqual({
      text: "In Progress",
      title: "Status in the issue tracker, read 5 min ago",
    });
    expect(statusBoxOf(ticket({ ticketStatus: status("Closed", "done", { error: "Jira said 503" }) }), NOW)?.title).toBe(
      "Status in the issue tracker, read 5 min ago. The latest read failed: Jira said 503",
    );
  });

  test("marks a merged pull request or the last stage while the ticket is not closed", () => {
    const open = status("In Progress", "indeterminate");
    expect(mismatchOf(ticket({ ticketStatus: open, repos: withPr("MERGED") }))).toBe("PR merged, ticket not closed");
    expect(mismatchOf(ticket({ ticketStatus: open, repos: withPr("merged") }))).toBe("PR merged, ticket not closed");
    expect(mismatchOf(lastStage({ ticketStatus: open }))).toBe("Last stage reached, ticket not closed");
    expect(mismatchOf(lastStage({ ticketStatus: open, repos: withPr("MERGED") }))).toBe(
      "PR merged and last stage reached, ticket not closed",
    );
    // Any status of a category other than done counts as not closed.
    expect(mismatchOf(ticket({ ticketStatus: status("To Do", "new"), repos: withPr("MERGED") }))).toBe("PR merged, ticket not closed");
  });

  test("marks a closed ticket whose workflow has not reached its last stage", () => {
    expect(mismatchOf(ticket({ ticketStatus: status("Closed", "done") }))).toBe("Ticket closed, work not at its last stage");
    // The category decides, not the name.
    expect(mismatchOf(ticket({ ticketStatus: status("Resolved", "DONE") }))).toBe("Ticket closed, work not at its last stage");
  });

  test("says nothing when they agree, when the tracker was not read, or when the last stage is not known", () => {
    expect(mismatchOf(ticket({ repos: withPr("MERGED") }))).toBeUndefined();
    expect(mismatchOf(lastStage())).toBeUndefined();
    expect(mismatchOf(ticket({ ticketStatus: status("In Progress", "indeterminate"), repos: withPr("OPEN") }))).toBeUndefined();
    expect(mismatchOf(lastStage({ ticketStatus: status("Closed", "done"), repos: withPr("MERGED") }))).toBeUndefined();
    expect(mismatchOf(ticket({ workflow: undefined, ticketStatus: status("Closed", "done") }))).toBeUndefined();
    const base = ticket();
    if (base.workflow === undefined) throw new Error("the fixture has a workflow");
    const unknown = ticket({ workflow: { ...base.workflow, stages: [] }, repos: withPr("MERGED") });
    expect(mismatchOf({ ...unknown, ticketStatus: status("Closed", "done") })).toBeUndefined();
    expect(mismatchOf({ ...unknown, ticketStatus: status("In Progress", "indeterminate") })).toBe("PR merged, ticket not closed");
  });

  test("a changed status is a change a person would notice, an older reading of the same one is not", () => {
    const before = ticket({ ticketStatus: status("In Progress", "indeterminate") });
    expect(fingerprint(ticket({ ticketStatus: status("In Progress", "indeterminate", { at: "2026-03-04T14:59:00Z" }) }))).toBe(fingerprint(before));
    expect(fingerprint(ticket({ ticketStatus: status("Closed", "done") }))).not.toBe(fingerprint(before));
    expect(fingerprint(ticket())).not.toBe(fingerprint(before));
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
    const withChecks = (skipped: number): UiTicket =>
      ticket({
        repos: [
          {
            root: "/work/orders-api",
            name: "orders-api",
            pullRequest: {
              number: 12,
              state: "OPEN",
              checks: { pass: 2, fail: 0, pending: 0, skipped, total: 2 + skipped },
            },
          },
        ],
      });
    expect(fingerprint(withChecks(1))).not.toBe(fingerprint(withChecks(2)));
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
// ---- approval questions ------------------------------------------------------------------------------------------

const NOW = Date.parse("2026-03-04T05:10:00.000Z");

const asked = (patch: Partial<WorkbenchQuestion> = {}): WorkbenchQuestion => ({
  version: 1,
  id: "6f1c1c8e-2a4d-4a39-9d62-5f4f7b1d9a10",
  gatewayPid: 4242,
  agent: "claude-code",
  cwd: "/work/orders-api/packages/client",
  tool: "git-forge",
  action: "pr create",
  environment: "staging",
  header: "Open a pull request in orders-api",
  summary: "Opens acme/orders-api#12 from feat/retry into main.",
  askedAt: "2026-03-04T05:08:00.000Z",
  expiresAt: "2026-03-04T05:18:00.000Z",
  choices: ["allow", "allow-session", "decline"],
  passkey: { rpId: "localhost", origin: "http://localhost:4321", credentialIds: ["BwgJ"], challenges: { allow: "BAUG", "allow-session": "AQID" } },
  ...patch,
});

describe("the questions that wait", () => {
  test("leave out one whose time has run out, whether or not the server has said so", () => {
    const approvals: UiApprovals = {
      passkeys: 1,
      questions: [asked({ id: "a" }), asked({ id: "b", expiresAt: "2026-03-04T05:09:59.000Z" }), asked({ id: "c", expiresAt: new Date(NOW).toISOString() })],
    };
    expect(waitingQuestions(approvals, NOW).map((one) => one.id)).toEqual(["a"]);
    expect(waitingQuestions(undefined, NOW)).toEqual([]);
  });

  test("belong to a ticket when their folder is inside one of its repositories", () => {
    const here = asked({ id: "here", cwd: "/work/orders-api/packages/client" });
    const root = asked({ id: "root", cwd: "/work/orders-api" });
    const sibling = asked({ id: "sibling", cwd: "/work/orders-api-old" });
    const elsewhere = asked({ id: "elsewhere", cwd: "/work/billing" });
    expect(questionsInside([here, root, sibling, elsewhere], ["/work/orders-api"]).map((one) => one.id)).toEqual(["here", "root"]);
    expect(questionsInside([here, elsewhere], ["/work/billing", "/work/orders-api/"]).map((one) => one.id)).toEqual(["here", "elsewhere"]);
    expect(questionsInside([here], [])).toEqual([]);
  });

  test("compare folders as written: no prefix of a name, a trailing slash or a Windows separator changes the answer", () => {
    expect(pathInside("/a/b", "/a")).toBe(true);
    expect(pathInside("/a", "/a")).toBe(true);
    expect(pathInside("/a/", "/a")).toBe(true);
    expect(pathInside("/ab", "/a")).toBe(false);
    expect(pathInside("/a", "/a/b")).toBe(false);
    expect(pathInside("/anything", "/")).toBe(true);
    expect(pathInside("C:\\work\\orders-api\\src", "C:/work/orders-api")).toBe(true);
    expect(pathInside("/a/b", "")).toBe(false);
  });
});

describe("a question's words", () => {
  test("say when it closes, in the units a person reads", () => {
    const at = (ms: number) => new Date(NOW + ms).toISOString();
    expect(closesIn(at(8 * 60_000), NOW)).toBe("closes in 8 min");
    expect(closesIn(at(8 * 60_000 + 1), NOW)).toBe("closes in 9 min");
    expect(closesIn(at(30_000), NOW)).toBe("closes in under a minute");
    expect(closesIn(at(0), NOW)).toBe("closed");
    expect(closesIn(at(-5000), NOW)).toBe("closed");
    expect(closesIn(at(3 * 3_600_000), NOW)).toBe("closes in 3 h");
    expect(closesIn("soon", NOW)).toBe("");
  });

  test("put who, what, where and when on one line", () => {
    expect(questionLine(asked(), NOW)).toEqual({
      who: "claude-code",
      what: ["git-forge", "pr create"],
      rest: ["staging", "asked 2 min ago", "closes in 8 min"],
    });
    expect(questionLine(asked({ agent: undefined, action: undefined, environment: undefined, askedAt: new Date(NOW - 5000).toISOString() }), NOW)).toEqual({
      who: undefined,
      what: ["git-forge"],
      rest: ["asked just now", "closes in 8 min"],
    });
  });

  test("count in the window title only while something waits", () => {
    expect(pageTitle(0)).toBe("Jig workbench");
    expect(pageTitle(3)).toBe("(3) Jig workbench");
  });

  test("are announced once, the first time the page has them", () => {
    const first = asked({ id: "a", header: "Open a pull request" });
    const second = asked({ id: "b" });
    const seen = new Set<string>();
    const fresh = newQuestions(seen, [first]);
    expect(announcementOf(fresh)).toBe("A question is waiting for you: Open a pull request");
    for (const one of fresh) seen.add(one.id);
    expect(newQuestions(seen, [first])).toEqual([]);
    expect(announcementOf(newQuestions(seen, [first, second]))).toMatch(/^A question is waiting for you:/);
    expect(announcementOf([first, second])).toBe("2 questions are waiting for you.");
    expect(announcementOf([])).toBeUndefined();
  });
});

describe("a row's answer, in words", () => {
  const q = asked();

  test("says nothing when nothing has happened, and shows a problem the gateway wrote", () => {
    expect(rowStatus(undefined, q, 3)).toEqual({ text: undefined, tone: "quiet", busy: false });
    expect(rowStatus(undefined, asked({ problem: "The passkey could not be verified." }), 3)).toEqual({
      text: "The passkey could not be verified.",
      tone: "deny",
      busy: false,
    });
  });

  test("tells where a yes or a no stands", () => {
    expect(rowStatus({ kind: "signing" }, q, 3)).toEqual({ text: "Waiting for your passkey…", tone: "ask", busy: true });
    expect(rowStatus({ kind: "sending" }, q, 3).busy).toBe(true);
    expect(rowStatus({ kind: "sent", revision: 3 }, q, 3)).toEqual({ text: "Sent. Waiting for the agent's gateway…", tone: "quiet", busy: true });
    expect(rowStatus({ kind: "cancelled" }, q, 3)).toEqual({ text: "Passkey cancelled. Nothing was sent.", tone: "ask", busy: false });
    expect(rowStatus({ kind: "failed", message: "That question is not waiting any more." }, q, 3)).toEqual({
      text: "That question is not waiting any more.",
      tone: "deny",
      busy: false,
    });
  });

  test("shows the gateway's problem after a sent answer only once the page has read the question again", () => {
    const refused = asked({ problem: "The passkey could not be verified." });
    // The same words as before the answer: the fetch since is what tells that this is a new refusal.
    expect(rowStatus({ kind: "sent", revision: 3 }, refused, 3).busy).toBe(true);
    expect(rowStatus({ kind: "sent", revision: 3 }, refused, 2).busy).toBe(true);
    expect(rowStatus({ kind: "sent", revision: 3 }, refused, 4)).toEqual({ text: "The passkey could not be verified.", tone: "deny", busy: false });
    expect(rowStatus({ kind: "sent", revision: 3 }, q, 4).busy).toBe(true);
  });
});

describe("the place for approvals in the Inbox", () => {
  const approvals = (passkeys: number): UiApprovals => ({ questions: [], passkeys });

  test("says questions come once a passkey is registered, and where one is, when there is none", () => {
    const text = approvalsPlace(approvals(0), false);
    expect(text).toMatch(/once a passkey is registered/);
    expect(text).toMatch(/review page/);
    expect(text).toMatch(/agents ask in their terminal/);
  });

  test("says questions wait here, and that Go ahead needs the passkey, when one is", () => {
    expect(approvalsPlace(approvals(2), false)).toBe("While this page is open, an agent's approval questions wait here, and Go ahead needs your passkey.");
  });

  test("says so when the host has no approvals, and while it is not known yet", () => {
    expect(approvalsPlace(undefined, true)).toMatch(/without approvals/);
    expect(approvalsPlace(undefined, false)).toMatch(/Looking/);
  });
});

describe("jiraLink", () => {
  test("points at the issue on the site, and is missing without a site", () => {
    expect(jiraLink("https://jira.example.com", "ORDERS-12")).toBe("https://jira.example.com/browse/ORDERS-12");
    expect(jiraLink("https://example.com/jira", "ORDERS-12")).toBe("https://example.com/jira/browse/ORDERS-12");
    expect(jiraLink(undefined, "ORDERS-12")).toBeUndefined();
  });
});
